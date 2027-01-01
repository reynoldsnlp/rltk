'use strict';
// Vocabulary sub-tab: frequency data, G² keyness, stars, the table, quiz, and export. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    async loadFreqDict() {
        if (this.freqDict) {
            if (this.freqDictTotal === null) this.indexFreqDict();
            return;
        }
        try {
            const url = chrome.runtime.getURL('rltk/resources/models/Sharoff_frqc_lempos_freq.json');
            const response = await fetch(url);
            this.freqDict = await response.json();
            this.indexFreqDict();
        } catch (e) {
            console.error('Failed to load frequency dictionary:', e);
            this.freqDict = {};
            this.freqDictTotal = 0;
            this.freqLemmaTotals = {};
        }
    },

    /**
     * Index the POS-keyed frequency dict: derive the reference total (ipm) and, per lemma,
     * the summed frequency across all its POS. Keyness uses the lemma total rather than the
     * POS-specific value because the frqc corpora and the gt-desc analyzer often disagree on
     * a lemma's POS category (e.g. `почему`/`куда` are Pron in frqc but Adv in gt-desc, `также`
     * is Pcle vs CC). A strict lemma+POS lookup would then miss and wrongly treat a common
     * word as out-of-vocabulary, inflating its significance.
     * Also finds the list's lowest frequency, which words missing from the list get:
     * they are rarer than anything in it, but a frequency of 0 would rank them first.
     */
    indexFreqDict() {
        const lemmaTotals = {};
        let total = 0;
        let floor = Infinity;
        for (const [key, value] of Object.entries(this.freqDict)) {
            const v = Number(value) || 0;
            total += v;
            if (v > 0) floor = Math.min(floor, v);
            const plus = key.lastIndexOf('+');
            const lemma = plus === -1 ? key : key.slice(0, plus);
            lemmaTotals[lemma] = (lemmaTotals[lemma] || 0) + v;
        }
        this.freqDictTotal = total;
        this.freqLemmaTotals = lemmaTotals;
        this.freqFloor = Number.isFinite(floor) ? floor : 0;
    },

    async loadTranslations() {
        if (this.translations) return;
        try {
            const url = chrome.runtime.getURL('rltk/resources/models/openrussian-translations-eng.json');
            const response = await fetch(url);
            this.translations = await response.json();
        } catch (e) {
            console.error('Failed to load translations:', e);
            this.translations = {};
        }
    },

    setupVocabularySortButtons() {
        const buttons = document.querySelectorAll('.vocab-sort-button');
        buttons.forEach(button => {
            button.addEventListener('click', () => {
                const key = button.dataset.sort;
                if (!key) return;

                if (this.vocabularyState.sortKey === key) {
                    this.vocabularyState.sortDir = this.vocabularyState.sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    this.vocabularyState.sortKey = key;
                    this.vocabularyState.sortDir = (key === 'lemma' || key === 'pos') ? 'asc' : 'desc';
                }

                this.renderVocabularyTable();
            });
        });
    },

    /**
     * The table-header help icons (?) carry their text in title/aria-label,
     * which only appears on hover. Wire them up so a click toggles a tooltip,
     * matching the other help icons in the panel. A single fixed-position
     * tooltip is reused so the table wrapper's overflow/sticky header can't clip it.
     */
    setupVocabHelpTooltips() {
        const tooltip = document.createElement('div');
        tooltip.className = 'vocab-help-tooltip';
        tooltip.setAttribute('role', 'tooltip');
        tooltip.style.display = 'none';
        document.body.appendChild(tooltip);

        let activeButton = null;

        const hide = () => {
            tooltip.style.display = 'none';
            if (activeButton) activeButton.setAttribute('aria-expanded', 'false');
            activeButton = null;
        };

        const show = (button) => {
            tooltip.textContent = button.getAttribute('aria-label') || button.getAttribute('title') || '';
            tooltip.style.display = 'block';
            const rect = button.getBoundingClientRect();
            const margin = 6;
            const maxLeft = window.innerWidth - tooltip.offsetWidth - margin;
            tooltip.style.left = `${Math.max(margin, Math.min(rect.left, maxLeft))}px`;
            tooltip.style.top = `${rect.bottom + 4}px`;
            button.setAttribute('aria-expanded', 'true');
            activeButton = button;
        };

        document.addEventListener('click', (e) => {
            const button = e.target.closest('.vocab-help');
            if (button) {
                e.stopPropagation();
                if (activeButton === button) hide();
                else show(button);
                return;
            }
            if (activeButton && !tooltip.contains(e.target)) hide();
        });

        window.addEventListener('resize', hide);
        document.querySelector('.vocabulary-table-wrapper')?.addEventListener('scroll', hide);
    },

    setupVocabularyQuizToggle() {
        const button = document.getElementById('vocab-quiz-toggle');
        if (!button) return;
        button.addEventListener('click', () => {
            this.vocabularyState.quizMode = !this.vocabularyState.quizMode;
            const active = this.vocabularyState.quizMode;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', active ? 'true' : 'false');
            button.textContent = active ? 'Show' : 'Quiz';
            this.renderVocabularyTable();
        });
    },

    setupVocabularyFunctionWordFilter() {
        const button = document.getElementById('vocab-function-filter');
        if (!button) return;
        button.addEventListener('click', () => {
            this.vocabularyState.hideFunctionWords = !this.vocabularyState.hideFunctionWords;
            const on = this.vocabularyState.hideFunctionWords;
            button.classList.toggle('active', on);
            button.setAttribute('aria-pressed', on ? 'true' : 'false');
            button.textContent = on ? 'Show function words' : 'Hide function words';
            this.renderVocabularyTable();
            this.updateVocabularyExportCount();
        });
    },

    /** Plus/checkmark toggle that adds a word to (or removes it from) the export list. */
    createVocabularyAddButton(row) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'vocab-add-button';
        button.dataset.key = row.key;
        button.dataset.lemma = row.lemma;
        button.addEventListener('click', () => {
            const exportRows = this.vocabularyState.exportRows;
            if (exportRows.has(row.key)) exportRows.delete(row.key);
            else exportRows.set(row.key, { ...row }); // a copy, so export edits don't touch the table
            this.updateVocabularyAddButtons();
        });
        this.setVocabularyAddButtonState(button);
        return button;
    },

    setVocabularyAddButtonState(button) {
        const added = this.vocabularyState.exportRows.has(button.dataset.key);
        const lemma = button.dataset.lemma;
        const label = added ? `Remove "${lemma}" from the export list` : `Add "${lemma}" to the export list`;
        button.setAttribute('aria-pressed', added ? 'true' : 'false');
        button.setAttribute('aria-label', label);
        button.title = label;
    },

    /** Syncs every add button (vocabulary table and word analysis), the header toggle, and the count. */
    updateVocabularyAddButtons() {
        document.querySelectorAll('.vocab-add-button[data-key]').forEach(button => this.setVocabularyAddButtonState(button));
        this.updateVocabularyAddAllButton();
        this.updateVocabularyExportCount();
    },

    /**
     * The export-list row for a word in the word analysis: its vocabulary-table row
     * when it has one (same key as loadVocabulary), otherwise a row built from the lemma.
     */
    getVocabularyExportRowForLemma(lemma, posTag) {
        const normalized = RLTK_FREQ.normalizeLemma(lemma);
        const canonPos = RLTK_FREQ.canonicalPos(posTag);
        const key = canonPos ? `${normalized}+${canonPos}` : normalized;
        const existing = this.vocabularyState.exportRows.get(key)
            || this.vocabularyState.rows.find(row => row.key === key);
        if (existing) return existing;
        const translationInfo = this.getVocabularyTranslation(lemma, canonPos);
        return {
            key,
            lemma: normalized,
            count: 0,
            ll: 0,
            canonPos,
            translation: translationInfo ? translationInfo.gloss : '',
            pos: canonPos ? RLTK_FREQ.posLabel(canonPos) : (translationInfo ? translationInfo.pos : '')
        };
    },

    /** Header toggle: adds every visible word, or removes them all if all are already added. */
    toggleAllVocabularyExportRows() {
        const { exportRows, visibleRows } = this.vocabularyState;
        if (visibleRows.length === 0) return;
        const allAdded = visibleRows.every(row => exportRows.has(row.key));
        visibleRows.forEach(row => {
            if (allAdded) exportRows.delete(row.key);
            else if (!exportRows.has(row.key)) exportRows.set(row.key, { ...row });
        });
        this.updateVocabularyAddButtons();
    },

    updateVocabularyAddAllButton() {
        const { exportRows, visibleRows } = this.vocabularyState;
        const allAdded = visibleRows.length > 0 && visibleRows.every(row => exportRows.has(row.key));
        const label = allAdded ? 'Remove all words from the export list' : 'Add all words to the export list';
        const button = document.getElementById('vocab-add-all');
        button.setAttribute('aria-pressed', allAdded ? 'true' : 'false');
        button.setAttribute('aria-label', label);
        button.title = label;
    },

    /** Added words, minus function words while they are hidden (they stay selected). */
    getVocabularyExportRows() {
        const rows = Array.from(this.vocabularyState.exportRows.values());
        return this.vocabularyState.hideFunctionWords
            ? rows.filter(row => this.isVocabularyContentWord(row))
            : rows;
    },

    updateVocabularyExportCount() {
        const n = this.getVocabularyExportRows().length;
        const unit = n === 1 ? 'word' : 'words';
        document.getElementById('vocab-export-button').hidden = !n;
        document.getElementById('vocab-export-unit').textContent = unit;
        document.getElementById('vocab-export-title').textContent = `Export ${n} ${unit}`;
        const count = document.getElementById('vocab-export-count');
        if (count.textContent === String(n)) return;
        count.textContent = String(n);
        count.classList.remove('pulse');
        void count.offsetWidth; // restart the animation
        count.classList.add('pulse');
    },

    setupVocabularyExport() {
        const status = document.getElementById('vocab-export-status');
        const modal = this.setupModal('vocab-export-modal', 'vocab-export-button', 'vocab-export-close', () => {
            status.textContent = '';
            this.renderVocabularyExportTable();
        });

        document.getElementById('vocab-add-all').addEventListener('click', () => this.toggleAllVocabularyExportRows());
        modal.querySelectorAll('[data-format]').forEach(button => {
            button.addEventListener('click', async () => {
                status.textContent = await this.exportVocabulary(button.dataset.format);
            });
        });
    },

    /** The export modal's table: one row per word to export, with editable word, POS, and translation. */
    renderVocabularyExportTable() {
        const tbody = document.getElementById('vocab-export-table-body');
        tbody.innerHTML = '';
        const labels = { lemma: 'Word', pos: 'Part of speech', translation: 'Translation' };
        this.getVocabularyExportRows().forEach(row => {
            const tr = tbody.insertRow();
            Object.entries(labels).forEach(([field, label]) => {
                const input = document.createElement('input');
                input.value = row[field] || '';
                input.setAttribute('aria-label', label);
                input.addEventListener('input', () => { row[field] = input.value; });
                tr.insertCell().appendChild(input);
            });
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'vocab-export-remove';
            remove.title = `Remove "${row.lemma}" from the export list`;
            remove.setAttribute('aria-label', remove.title);
            remove.addEventListener('click', () => {
                this.vocabularyState.exportRows.delete(row.key);
                tr.remove();
                this.updateVocabularyAddButtons();
            });
            tr.insertCell().appendChild(remove);
        });
    },

    /** Downloads (or, for Quizlet, copies) the export list; returns a status message. */
    async exportVocabulary(format) {
        const X = RLTK_VOCAB_EXPORT;
        const rows = this.getVocabularyExportRows();
        if (format === 'quizlet') {
            try {
                await navigator.clipboard.writeText(X.toQuizlet(rows));
                return 'Copied! In Quizlet, create a set, click "Import", and paste.';
            } catch (e) {
                return 'Could not copy to the clipboard.';
            }
        }
        const files = {
            // The BOM lets Excel detect UTF-8 so Cyrillic isn't garbled.
            csv: () => [new Blob(['\uFEFF' + X.toCsv(rows)], { type: 'text/csv' }), 'csv'],
            excel: () => [X.toXlsx(rows), 'xlsx'],
            anki: () => [new Blob([X.toAnki(rows)], { type: 'text/plain' }), 'txt']
        };
        const [blob, ext] = files[format]();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `rltk-vocabulary.${ext}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        return `Downloaded rltk-vocabulary.${ext}`;
    },

    setupVocabularyCopyHandler() {
        document.addEventListener('copy', (event) => {
            const table = document.getElementById('vocabulary-table');
            const selection = window.getSelection();
            if (!table || !selection || selection.isCollapsed) return;
            if (!this.selectionIntersectsElement(selection, table)) return;

            const text = this.getVocabularySelectionCopyText(selection, table);
            if (!text || !event.clipboardData) return;

            event.clipboardData.setData('text/plain', text);
            event.preventDefault();
        });
    },

    selectionIntersectsElement(selection, element) {
        for (let i = 0; i < selection.rangeCount; i++) {
            try {
                if (selection.getRangeAt(i).intersectsNode(element)) return true;
            } catch (e) {
                // Some nodes cannot be tested with intersectsNode in older browsers.
            }
        }
        return false;
    },

    getVocabularySelectionCopyText(selection, table) {
        const lines = Array.from(table.rows)
            .filter(row => this.selectionIntersectsElement(selection, row))
            .map(row => Array.from(row.cells)
                .filter(cell => !cell.classList.contains('vocab-add-cell'))
                .filter(cell => this.selectionIntersectsElement(selection, cell))
                .map(cell => this.getVocabularyCellCopyText(cell))
                .join('\t'))
            .filter(line => line.length > 0);
        return lines.join('\n');
    },

    getVocabularyCellCopyText(cell) {
        if (cell.dataset.ll !== undefined) return cell.dataset.ll;
        const text = cell.innerText || cell.textContent || '';
        return text.replace(/\s+/g, ' ').trim();
    },

    /**
     * Finds the OpenRussian translation of a lemma, trying the POS keys in
     * `firstKeys`, then a fixed preference order, then any entry.
     * Returns { pos, entries } (entries: [[audio MD5 or "", gloss], ...]), or null.
     * Also used by word-analysis.js.
     */
    lookupTranslation(lemma, firstKeys = []) {
        if (!this.translations || !lemma) return null;
        const data = this.translations[lemma.replace(/\d+/g, '').replace(/\u0301/g, '').toLowerCase()];
        if (!data) return null;
        const order = [...firstKeys, 'noun', 'verb', 'adjective', 'adverb', 'expression', 'other'];
        const pos = order.find(key => data[key]) || Object.keys(data)[0];
        return Array.isArray(data[pos]) ? { pos, entries: data[pos] } : null;
    },

    /** A translation from lookupTranslation as elements: per entry, the POS, an audio button, and the gloss. */
    renderTranslation({ pos, entries }) {
        const fragment = document.createDocumentFragment();
        const span = (className, text) => {
            const el = document.createElement('span');
            if (className) el.className = className;
            el.textContent = text;
            return el;
        };
        entries.forEach(([audio, gloss], i) => {
            if (i > 0) fragment.appendChild(span('rltk-entry-separator', '|'));
            if (pos) fragment.appendChild(span('rltk-pos', pos));
            if (audio) {
                const button = document.createElement('button');
                button.className = 'rltk-audio-btn';
                button.dataset.audioUrl = `https://s3.eu-central-1.amazonaws.com/openrussian/audio/yandex-cache/md5_${audio}.mp3`;
                button.title = 'Play audio';
                button.textContent = '🔊';
                fragment.appendChild(button);
            }
            fragment.appendChild(span('', gloss));
        });
        return fragment;
    },

    /**
     * Looks up an English gloss and part of speech for a lemma using the
     * OpenRussian translation data. Returns null when nothing is available.
     */
    getVocabularyTranslation(lemma, canonPos) {
        // Prefer the row's POS, like the word analysis (мочь is a verb, not the noun "power").
        const targetPos = { N: 'noun', V: 'verb', A: 'adjective', Adv: 'adverb' }[canonPos];
        const translation = this.lookupTranslation(lemma, targetPos ? [targetPos, 'other'] : ['other']);
        const gloss = translation ? translation.entries.map(([, text]) => text.trim()).filter(Boolean).join('; ') : '';
        return gloss ? { gloss, pos: translation.pos } : null;
    },

    /**
     * Builds a multiple-choice <select> for a vocabulary row: the correct gloss
     * plus up to 4 distractors drawn from other rows that share the same POS
     * (falling back to any POS when there aren't enough same-POS candidates).
     */
    buildVocabularyQuizSelect(row, allRows) {
        const select = document.createElement('select');
        select.className = 'vocab-quiz-select';

        const distractorPool = allRows.filter(r =>
            r !== row && r.translation && r.translation !== row.translation);
        const samePos = distractorPool.filter(r => r.pos && r.pos === row.pos);
        const otherPos = distractorPool.filter(r => !r.pos || r.pos !== row.pos);

        const shuffle = (arr) => {
            const copy = arr.slice();
            for (let i = copy.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [copy[i], copy[j]] = [copy[j], copy[i]];
            }
            return copy;
        };

        const distractors = [];
        const seen = new Set([row.translation]);
        for (const candidate of shuffle(samePos).concat(shuffle(otherPos))) {
            if (distractors.length >= 4) break;
            if (seen.has(candidate.translation)) continue;
            seen.add(candidate.translation);
            distractors.push(candidate.translation);
        }

        const options = shuffle([row.translation, ...distractors]);

        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = `Define "${row.lemma}"`;
        placeholder.selected = true;
        select.appendChild(placeholder);

        options.forEach(text => {
            const option = document.createElement('option');
            option.value = text;
            option.textContent = text;
            select.appendChild(option);
        });

        select.addEventListener('change', () => {
            const correct = select.value === row.translation;
            select.classList.toggle('correct', !!select.value && correct);
            select.classList.toggle('incorrect', !!select.value && !correct);
        });

        return select;
    },

    /**
     * Standard four-cell Dunning log-likelihood (G²) for a 2×2 contingency table
     * (this lemma vs. everything else) × (document vs. reference corpus). This drives
     * the Significance column and default ranking.
     * `observedRef` is the reference frequency in ipm and `totalRef` its 1e6 base.
     */
    computeLogLikelihood(observedDoc, observedRef, totalDoc, totalRef) {
        const N = totalDoc + totalRef;
        if (!N || !totalDoc || !totalRef) return 0;
        const a = observedDoc;
        const b = observedRef;
        const c = totalDoc - a;
        const d = totalRef - b;
        const term = (o, e) => (o > 0 && e > 0) ? o * Math.log(o / e) : 0;
        const E1 = totalDoc * (a + b) / N;
        const E2 = totalRef * (a + b) / N;
        const E3 = totalDoc * (c + d) / N;
        const E4 = totalRef * (c + d) / N;
        return 2 * (term(a, E1) + term(b, E2) + term(c, E3) + term(d, E4));
    },

    /**
     * "Elbow" of a numeric column: the value at the knee of the sorted-descending value
     * curve. This uses normalized x/y coordinates and chooses the point farthest below
     * the chord from high-to-low values, which identifies the start of the long tail.
     * Returns null when there are too few values to define a knee.
     */
    computeColumnElbow(values) {
        const vals = values.filter(v => Number.isFinite(v)).sort((x, y) => y - x);
        const n = vals.length;
        if (n < 3) return null;
        const y0 = vals[0];
        const y1 = vals[n - 1];
        const yRange = y0 - y1;
        if (yRange <= 0) return null;
        let bestI = 0;
        let bestDist = -1;
        for (let i = 0; i < n; i++) {
            const x = i / (n - 1);
            const y = (vals[i] - y1) / yRange;
            const dist = (1 - x) - y;
            if (dist > bestDist) {
                bestDist = dist;
                bestI = i;
            }
        }
        return vals[bestI];
    },

    computeGrowingBucketCounts(total, bucketCount) {
        if (total <= 0 || bucketCount <= 0) return [];
        const weightTotal = bucketCount * (bucketCount + 1) / 2;
        const counts = Array.from({ length: bucketCount }, (_, i) =>
            Math.floor(total * (i + 1) / weightTotal));
        let assigned = counts.reduce((sum, count) => sum + count, 0);
        while (assigned < total) {
            counts[bucketCount - 1] += 1;
            assigned += 1;
        }
        return counts;
    },

    assignVocabularyStars(rows) {
        // Names and abbreviations get no stars (0), so they don't take the top ones.
        rows.forEach(row => {
            row.keywordStars = row.kind ? 0 : 1;
        });

        const ranked = rows
            .filter(row => !row.kind)
            .map(row => ({ row, value: Number(row.ll) || 0 }))
            .filter(item => Number.isFinite(item.value))
            .sort((a, b) => (b.value - a.value) || a.row.lemma.localeCompare(b.row.lemma, 'ru'));
        if (ranked.length === 0) return null;

        const elbow = this.computeColumnElbow(ranked.map(item => item.value));
        const aboveElbow = elbow == null ? [] : ranked.filter(item => item.value > elbow);
        // Keep the high-significance side small enough that bucket sizes can grow
        // toward lower significance: 5 < 4 < 3 < 2 < 1 when the row count allows it.
        const aboveCount = Math.min(
            aboveElbow.length,
            this.computeMaxHighStarCount(ranked.length)
        );
        const highStarRows = ranked.slice(0, aboveCount);
        const lowStarRows = ranked.slice(aboveCount);

        const fiveStarCount = highStarRows.length <= 2
            ? 0
            : Math.floor((highStarRows.length - 1) / 2);
        const fourStarCount = highStarRows.length - fiveStarCount;
        this.applyVocabularyStarCounts(highStarRows, [5, 4], [fiveStarCount, fourStarCount]);

        const lowCounts = this.computeBelowElbowStarCounts(lowStarRows.length, fourStarCount);
        this.applyVocabularyStarCounts(lowStarRows, [3, 2, 1], lowCounts);
        return elbow;
    },

    computeMaxHighStarCount(total) {
        for (let highCount = total; highCount > 0; highCount--) {
            const fiveStarCount = highCount <= 2 ? 0 : Math.floor((highCount - 1) / 2);
            const fourStarCount = highCount - fiveStarCount;
            const lowCount = total - highCount;
            const minLowCount = (fourStarCount + 1) + (fourStarCount + 2) + (fourStarCount + 3);
            if (lowCount >= minLowCount) return highCount;
        }
        return 0;
    },

    computeBelowElbowStarCounts(total, fourStarCount) {
        if (total <= 0) return [0, 0, 0];

        const minThree = fourStarCount + 1;
        const minTwo = fourStarCount + 2;
        const minOne = fourStarCount + 3;
        if (total >= minThree + minTwo + minOne) {
            return [minThree, minTwo, total - minThree - minTwo];
        }

        return this.computeGrowingBucketCounts(total, 3);
    },

    applyVocabularyStarCounts(items, stars, counts) {
        let offset = 0;
        stars.forEach((star, i) => {
            const count = i === stars.length - 1 ? items.length - offset : counts[i];
            items.slice(offset, offset + count).forEach(item => {
                item.row.keywordStars = star;
            });
            offset += count;
        });
    },

    renderVocabularyStars(stars) {
        const count = Math.max(1, Math.min(5, Number(stars) || 1));
        return '★'.repeat(count) + '☆'.repeat(5 - count);
    },

    isVocabularyContentWord(row) {
        if (!row) return false;
        if (row.canonPos) return ['N', 'V', 'A', 'Adv'].includes(row.canonPos);
        return ['noun', 'verb', 'adjective', 'adverb'].includes(String(row.pos || '').toLowerCase());
    },

    vocabularyLogLikelihood(value) {
        const ll = Number(value);
        return Number.isFinite(ll) ? ll : 0;
    },

    formatVocabularyLogLikelihood(value) {
        return String(this.vocabularyLogLikelihood(value));
    },

    sortVocabularyRows(rows) {
        const { sortKey, sortDir } = this.vocabularyState;
        const direction = sortDir === 'asc' ? 1 : -1;
        return rows.sort((a, b) => {
            let comparison = 0;
            if (sortKey === 'lemma') {
                comparison = a.lemma.localeCompare(b.lemma, 'ru');
            } else if (sortKey === 'pos') {
                comparison = (a.pos || '').localeCompare(b.pos || '');
            } else if (sortKey === 'll') {
                comparison = this.vocabularyLogLikelihood(a.ll) - this.vocabularyLogLikelihood(b.ll);
            } else {
                comparison = (a[sortKey] || 0) - (b[sortKey] || 0);
            }
            if (comparison === 0) {
                comparison = a.lemma.localeCompare(b.lemma, 'ru');
            }
            return comparison * direction;
        });
    },

    renderVocabularyTable() {
        const tbody = document.getElementById('vocabulary-table-body');
        const empty = document.getElementById('vocabulary-empty');
        if (!tbody) return;

        tbody.innerHTML = '';
        const allRows = this.vocabularyState.rows;
        this.assignVocabularyStars(allRows);

        const visibleRows = this.vocabularyState.hideFunctionWords
            ? allRows.filter(row => this.isVocabularyContentWord(row))
            : allRows;

        if (empty) {
            if (allRows.length === 0) {
                empty.textContent = 'No vocabulary data yet.';
                empty.style.display = 'block';
            } else if (visibleRows.length === 0) {
                empty.textContent = 'No content words to show.';
                empty.style.display = 'block';
            } else {
                empty.style.display = 'none';
            }
        }

        const sortedRows = this.sortVocabularyRows([...visibleRows]);
        this.vocabularyState.visibleRows = sortedRows;
        sortedRows.forEach(row => {
            const tr = document.createElement('tr');

            const addCell = document.createElement('td');
            addCell.className = 'vocab-add-cell';
            addCell.appendChild(this.createVocabularyAddButton(row));
            tr.appendChild(addCell);

            const wordCell = document.createElement('td');
            wordCell.textContent = row.lemma;
            tr.appendChild(wordCell);

            const posCell = document.createElement('td');
            posCell.className = 'vocab-pos-cell';
            posCell.textContent = row.pos || '';
            tr.appendChild(posCell);

            const translationCell = document.createElement('td');
            translationCell.className = 'vocab-translation-cell';
            if (this.vocabularyState.quizMode && row.translation) {
                translationCell.appendChild(this.buildVocabularyQuizSelect(row, sortedRows));
            } else {
                translationCell.textContent = row.translation || '';
            }
            tr.appendChild(translationCell);

            const freqCell = document.createElement('td');
            freqCell.textContent = String(row.count);
            tr.appendChild(freqCell);

            const llCell = document.createElement('td');
            llCell.className = 'vocab-significance-cell';
            llCell.dataset.ll = this.formatVocabularyLogLikelihood(row.ll);
            if (row.kind) {
                const label = `Not rated: ${row.kind}s are not ranked for significance`;
                llCell.textContent = '–';
                llCell.setAttribute('aria-label', label);
                llCell.title = label;
            } else {
                const stars = Math.max(1, Math.min(5, Number(row.keywordStars) || 1));
                llCell.textContent = this.renderVocabularyStars(stars);
                llCell.setAttribute('aria-label', `${stars} of 5 significance stars`);
                llCell.title = `${stars} of 5 significance stars`;
            }
            tr.appendChild(llCell);

            tbody.appendChild(tr);
        });
        this.updateVocabularyAddAllButton();

        document.querySelectorAll('.vocabulary-table th[data-sort-key]').forEach(th => {
            const key = th.dataset.sortKey;
            if (key === this.vocabularyState.sortKey) {
                th.setAttribute('aria-sort', this.vocabularyState.sortDir === 'asc' ? 'ascending' : 'descending');
            } else {
                th.setAttribute('aria-sort', 'none');
            }
        });
    },

    async updateVocabularyTable({ resetSort = false } = {}) {
        if (resetSort) {
            this.vocabularyState.sortKey = 'll';
            this.vocabularyState.sortDir = 'desc';
        }
        const summary = document.getElementById('vocabulary-summary');
        const empty = document.getElementById('vocabulary-empty');
        if (summary) summary.textContent = '';

        const tabId = await this.getTargetTabId();
        if (!tabId) {
            this.vocabularyState.rows = [];
            this.renderVocabularyTable();
            if (empty) empty.textContent = 'No vocabulary data yet.';
            return;
        }

        let response = await this.quietSend(tabId, { action: 'get_reading_tutor_vocabulary' });
        if (!response || !response.success) {
            await new Promise(resolve => setTimeout(resolve, 200));
            response = await this.quietSend(tabId, { action: 'get_reading_tutor_vocabulary' });
        }

        if (!response || !response.success) {
            this.vocabularyState.rows = [];
            this.renderVocabularyTable();
            if (empty) empty.textContent = 'Activate Reading tutor to see vocabulary.';
            return;
        }

        // Each token is { surface, readings: [{lemma, pos}, ...] } (CG3-disambiguated).
        const tokens = Array.isArray(response.tokens) ? response.tokens : [];
        const totalTokens = Number(response.totalTokens) || tokens.length;

        await this.loadFreqDict();
        const freqDict = this.freqDict || {};
        const refTotal = Number(this.freqDictTotal) || 0;
        const F = (typeof RLTK_FREQ !== 'undefined') ? RLTK_FREQ : null;

        await this.loadTranslations();

        // Resolve each token to a single reading when CG3 leaves more than one: the more
        // common lemma wins (its total across POS, since the reference and the analyzer
        // often disagree on POS: "именно" is Adv here but a particle there, so a strict
        // lemma+POS lookup would pick the rare "именной"), then the more common POS of it.
        // Aggregate counts by lemma+canonical-POS. Track the surface capitalization so a
        // lemma whose every occurrence shares one shape (e.g. a proper noun always
        // Title-cased) can be displayed in that shape.
        const lemmaTotals = this.freqLemmaTotals || {};
        const normalize = l => F ? F.normalizeLemma(l) : String(l || '').toLowerCase();
        const score = c => {
            const key = F ? F.freqKey(c.lemma, c.pos) : null;
            return [Number(lemmaTotals[normalize(c.lemma)]) || 0, key ? (Number(freqDict[key]) || 0) : 0];
        };
        const agg = new Map();
        tokens.forEach(token => {
            const readings = token && Array.isArray(token.readings) ? token.readings : null;
            if (!readings || readings.length === 0) return;
            let best = readings[0];
            let bestScore = score(best);
            for (const c of readings.slice(1)) {
                const s = score(c);
                if (s[0] > bestScore[0] || (s[0] === bestScore[0] && s[1] > bestScore[1])) {
                    bestScore = s;
                    best = c;
                }
            }
            const lemma = normalize(best.lemma);
            const canonPos = F ? F.canonicalPos(best.pos) : null;
            const key = canonPos ? `${lemma}+${canonPos}` : lemma;
            const shape = F ? F.capitalizationShape(token.surface) : 'lower';
            // Names and abbreviations are listed but not rated (see assignVocabularyStars).
            const kind = best.prop ? 'name' : best.pos === 'Abbr' ? 'abbreviation' : null;
            const existing = agg.get(key);
            if (existing) {
                existing.count += 1;
                if (existing.shape !== shape) existing.shape = 'lower';
                if (existing.kind !== kind) existing.kind = null;
            } else {
                agg.set(key, { lemma, canonPos, count: 1, shape, kind });
            }
        });

        this.vocabularyState.totalTokens = totalTokens;
        const rows = Array.from(agg.entries()).map(([key, { lemma, canonPos, count, shape, kind }]) => {
            // Reference frequency = lemma total across POS (robust to analyzer/corpus POS
            // disagreements; see indexFreqDict), or the list's lowest for a word it lacks.
            // POS is still used for the reading choice and display, not for keyness.
            const refFreq = Number(lemmaTotals[lemma]) || this.freqFloor || 0;
            const ll = kind ? 0 : this.computeLogLikelihood(count, refFreq, totalTokens, refTotal);
            const translationInfo = this.getVocabularyTranslation(lemma, canonPos);
            return {
                key,
                lemma: F ? F.applyCapitalization(lemma, shape) : lemma,
                count,
                ll,
                canonPos,
                kind,
                translation: translationInfo ? translationInfo.gloss : '',
                pos: kind || (canonPos ? (F ? F.posLabel(canonPos) : canonPos)
                    : (translationInfo ? translationInfo.pos : ''))
            };
        });

        // Star ratings are computed per-render from the significance distribution
        // (see renderVocabularyTable), so no fixed rating is stored here.
        this.vocabularyState.rows = rows;

        if (summary) {
            summary.textContent = `Document length: ${totalTokens} words · ${rows.length} lemmas`;
        }

        this.renderVocabularyTable();
    },
});

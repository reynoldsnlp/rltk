'use strict';
// Writing tutor. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    applyWritingState(value) {
        const next = value || {};
        this.lastWritingInput = next.input || '';
        this.lastWritingTokens = Array.isArray(next.tokens) ? next.tokens : null;
        this.lastWritingSelectedErrorIndex = next.selectedErrorIndex ?? null;

        const textarea = document.getElementById('writing-input');
        if (textarea) textarea.value = this.lastWritingInput;

        const resultsContainer = document.getElementById('writing-results');
        const detailsContainer = document.getElementById('writing-details');
        const writingContainer = document.getElementById('writing-container');

        if (this.lastWritingTokens && this.lastWritingTokens.length > 0) {
            this.displayWritingResults(this.lastWritingTokens, {
                selectedIndex: this.lastWritingSelectedErrorIndex,
                skipSave: true
            });
            if (writingContainer) writingContainer.style.display = 'flex';
        } else {
            if (resultsContainer) resultsContainer.innerHTML = '';
            if (detailsContainer) detailsContainer.innerHTML = '';
            if (writingContainer) writingContainer.style.display = 'none';
        }
    },

    initializeWritingTab() {
        const analyzeButton = document.getElementById('writing-analyze-button');
        if (analyzeButton) {
            analyzeButton.addEventListener('click', () => this.analyzeWriting());
        }

        const textarea = document.getElementById('writing-input');
        if (textarea) {
            textarea.addEventListener('input', () => {
                this.lastWritingInput = textarea.value;
                this.scheduleTabStateSave();
            });
        }
    },

    async analyzeWriting() {
        const textarea = document.getElementById('writing-input');
        const rawText = textarea.value;
        const text = rawText.trim();
        this.lastWritingInput = rawText;
        if (!text) {
            this.lastWritingTokens = null;
            this.lastWritingSelectedErrorIndex = null;
            this.applyWritingState({ input: rawText, tokens: null, selectedErrorIndex: null });
            this.saveTabState();
            return;
        }

        const analyzeButton = document.getElementById('writing-analyze-button');
        analyzeButton.disabled = true;
        analyzeButton.textContent = 'Analyzing...';

        const resultsContainer = document.getElementById('writing-results');
        const detailsContainer = document.getElementById('writing-details');
        const writingContainer = document.getElementById('writing-container');

        resultsContainer.innerHTML = '';
        detailsContainer.innerHTML = '';
        writingContainer.style.display = 'none';

        try {
            const response = await chrome.runtime.sendMessage({
                action: 'analyze_l2',
                text: text
            });

            if (response && response.success) {
                this.displayWritingResults(response.data, { skipSave: true });
                this.lastWritingTokens = response.data || null;
                this.lastWritingSelectedErrorIndex = null;
                writingContainer.style.display = 'flex';
            } else {
                resultsContainer.innerHTML = '<p class="error">Analysis failed. Please try again.</p>';
                writingContainer.style.display = 'flex';
                this.lastWritingTokens = null;
                this.lastWritingSelectedErrorIndex = null;
            }
        } catch (error) {
            console.error('Analysis error:', error);
            resultsContainer.innerHTML = '<p class="error">An error occurred.</p>';
            writingContainer.style.display = 'flex';
            this.lastWritingTokens = null;
            this.lastWritingSelectedErrorIndex = null;
        } finally {
            analyzeButton.disabled = false;
            analyzeButton.textContent = 'Analyze';
            this.saveTabState();
        }
    },

    displayWritingResults(tokens, { selectedIndex = null, skipSave = false } = {}) {
        const resultsContainer = document.getElementById('writing-results');
        let html = '';

        this.lastWritingTokens = tokens;
        this.lastWritingSelectedErrorIndex = selectedIndex ?? null;

        tokens.forEach((token, index) => {
            let tokenHtml = '';
            if (token.isError) {
                // Store error data in a data attribute (JSON stringified)
                const errData = escapeHtml(JSON.stringify(token.errorData));
                tokenHtml = `<a class="err" data-err="${errData}" data-index="${index}">${escapeHtml(token.text)}</a>`;
            } else {
                tokenHtml = escapeHtml(token.text);
            }

            // Add space if not the first token and not a punctuation mark that attaches to left
            // Simple heuristic for Russian punctuation
            const isPunctuation = /^[.,!?;:)]/.test(token.text);
            if (index > 0 && !isPunctuation) {
                html += ' ';
            }
            html += tokenHtml;
        });

        resultsContainer.innerHTML = html;

        // Add event listeners to error spans
        resultsContainer.querySelectorAll('.err').forEach(el => {
            el.addEventListener('click', (e) => {
                // Remove selected class from others
                resultsContainer.querySelectorAll('.err').forEach(err => err.classList.remove('selected'));
                e.target.classList.add('selected');

                const errData = JSON.parse(e.target.dataset.err);
                const index = Number(e.target.dataset.index);
                this.showErrorDetails(errData, e.target.innerText, index);
            });
        });

        if (selectedIndex !== null && selectedIndex !== undefined) {
            const selectedToken = tokens[selectedIndex];
            const selectedEl = resultsContainer.querySelector(`.err[data-index="${selectedIndex}"]`);
            if (selectedEl && selectedToken && selectedToken.isError) {
                selectedEl.classList.add('selected');
                this.showErrorDetails(selectedToken.errorData, selectedToken.text, selectedIndex, { skipSave: true });
            }
        }

        if (!skipSave) {
            this.saveTabState();
        }
    },

    showErrorDetails(errorData, word, index = null, { skipSave = false } = {}) {
        const detailsContainer = document.getElementById('writing-details');

        const l10n = {
            "errors": {
                "a2o": "o→a", "e2je": "e→э", "FV": "no fill vowel", "H2S": "ъ→ь", "i2j": "й→и", "i2y": "ы→и",
                "ii": "ие→ии", "Ikn": "и→е/я/а", "j2i": "и→й", "je2e": "э→е", "NoFV": "add fill vowel",
                "NoGem": "add double letter", "NoSS": "add ь", "o2a": "a→o", "Pal": "keep consonant soft",
                "sh2shch": "щ→ш", "shch2sh": "ш→щ", "ski": "ский→ски", "SRo": "о→е", "SRy": "ы→и",
                "y2i": "и→ы", "prijti": "прийти", "revIkn": "е/я/а→и", "Gem": "no double letter",
            },
            "does_not_exist": "does not exist in Russian. Did you mean one of these?",
            "tbl_headers": ["Dictionary<br>form", "Error(s)", "Corrected to...<br>(hover/tap to see)"]
        };

        let html = `<div class="error-header">
            <span class="tag is-medium is-primary">${escapeHtml(word)}</span>
            <span class="does-not-exist">${l10n.does_not_exist}</span>
        </div>`;

        html += `<table class="table error-table">
            <thead>
                <tr>
                    <th>${l10n.tbl_headers[0]}</th>
                    <th>${l10n.tbl_headers[1]}</th>
                    <th>${l10n.tbl_headers[2]}</th>
                </tr>
            </thead>
            <tbody>`;

        if (errorData && errorData.length > 0) {
            errorData.forEach(item => {
                html += `<tr>
                    <td><span class="lemma">${escapeHtml(item.lemma)}</span></td>
                    <td>`;

                item.L2_error_tags.forEach(tag => {
                    const label = l10n.errors[tag] || tag;
                    html += `<span class="tag is-clickable is-link is-medium is-rounded L2_err_tag" data-err-id="${escapeHtml(tag)}">${escapeHtml(label)}</span> `;
                });

                html += `</td>
                    <td>
                        <button class="button is-info is-light spoiler-button">
                            <span class="icon"><i class="fas fa-eye-slash"></i></span>
                            <span class="spoiler-content">${escapeHtml(item.corrected)}</span>
                        </button>
                    </td>
                </tr>`;
            });
        }

        html += `</tbody></table>`;
        html += `<div id="explanation-content" class="explanation-box"></div>`;

        detailsContainer.innerHTML = html;
        detailsContainer.style.display = 'block';

        if (index !== null && index !== undefined) {
            this.lastWritingSelectedErrorIndex = index;
        }

        if (!skipSave) {
            this.saveTabState();
        }

        // Add event listeners for error tags
        detailsContainer.querySelectorAll('.L2_err_tag').forEach(tagEl => {
            tagEl.addEventListener('click', (e) => {
                // Toggle active state
                detailsContainer.querySelectorAll('.L2_err_tag').forEach(t => {
                    t.classList.remove('is-primary');
                    t.classList.add('is-link');
                });
                e.target.classList.remove('is-link');
                e.target.classList.add('is-primary');

                const errId = e.target.dataset.errId;
                this.fetchAndLoadExplanation(errId);
            });
        });

        // Auto-select first error if only one reading and one error
        if (errorData?.length === 1 && errorData[0].L2_error_tags.length === 1) {
            const firstTag = detailsContainer.querySelector('.L2_err_tag');
            if (firstTag) firstTag.click();
        }
    },

    async fetchAndLoadExplanation(errId) {
        const explanationContainer = document.getElementById('explanation-content');
        explanationContainer.innerHTML = '<p>Loading explanation...</p>';

        try {
            // Bundled by scripts/sync-explanations.sh (remote content is not allowed in MV3).
            const response = await fetch(chrome.runtime.getURL(`rltk/resources/explanations/eng/${errId}.html`));
            if (response.ok) {
                const text = await response.text();
                // Parse HTML to extract body content
                const parser = new DOMParser();
                const doc = parser.parseFromString(text, 'text/html');
                const bodyContent = doc.body.innerHTML;
                explanationContainer.innerHTML = bodyContent;
                explanationContainer.scrollIntoView({ behavior: 'smooth' });
            } else {
                explanationContainer.innerHTML = '<p>Explanation not available.</p>';
            }
        } catch (error) {
            console.error('Error fetching explanation:', error);
            explanationContainer.innerHTML = '<p>Error loading explanation.</p>';
        }
    },
});

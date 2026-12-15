'use strict';
// Reading tutor word analysis: selection rendering, case tooltips, and match hints. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    clearReadingTutorSelectionState({ tabId, showInstructions = true } = {}) {
        this.lastReadingTutorSelectionIndex = null;
        this.lastReadingTutorSelectionData = null;
        this.lastReadingTutorSelectionHash = null;
        this.readingTutorSelectionToken++; // drop in-flight word lookups

        const container = document.getElementById('reading-tutor-results');
        if (container) container.innerHTML = '';
        this.clearMatchHints();

        const instructions = document.getElementById('reading-tutor-instructions');
        if (instructions && showInstructions && !this.readingTutorInstructionsDismissed) {
            instructions.style.display = 'block';
        }

        if (tabId) {
            this.quietSend(tabId, { action: 'clear_reading_tutor_selection' });
        }

        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    },

    bindCaseTooltips(root) {
        const scope = root || document;
        const caseTooltipSpans = scope.querySelectorAll('.case-tooltip');
        caseTooltipSpans.forEach(span => {
            if (span.dataset.tooltipBound) return;
            span.dataset.tooltipBound = 'true';
            span.tabIndex = 0;

            const loadTooltip = async () => {
                if (span.dataset.tooltipLoaded) return;
                const url = span.dataset.caseSnippet;
                if (!url) return;
                try {
                    const response = await fetch(url);
                    const html = await response.text();
                    span.dataset.tooltipLoaded = 'true';
                    span.setAttribute('data-tooltip', html);
                } catch (e) {
                    // ignore
                }
            };

            const showTooltip = () => {
                const html = span.getAttribute('data-tooltip');
                if (!html) return;
                const existing = span.querySelector('.case-tooltip-content');
                if (existing) return;
                const tooltip = document.createElement('div');
                tooltip.className = 'case-tooltip-content';
                tooltip.innerHTML = html;
                span.appendChild(tooltip);

                const wordAnalysis = span.closest('.word-analysis');
                if (!wordAnalysis) return;

                const containerRect = wordAnalysis.getBoundingClientRect();
                const targetWidth = Math.round(containerRect.width * 0.9);
                tooltip.style.width = `${targetWidth}px`;
                tooltip.style.maxWidth = `${targetWidth}px`;

                const tooltipRect = tooltip.getBoundingClientRect();
                const minLeft = containerRect.left + 4;
                const maxLeft = containerRect.right - tooltipRect.width - 4;
                let shift = 0;
                if (tooltipRect.left < minLeft) {
                    shift = minLeft - tooltipRect.left;
                } else if (tooltipRect.left > maxLeft) {
                    shift = maxLeft - tooltipRect.left;
                }

                if (shift !== 0) {
                    tooltip.style.transform = `translateX(${shift}px)`;
                }
            };

            const hideTooltip = () => {
                const tooltip = span.querySelector('.case-tooltip-content');
                if (tooltip) tooltip.remove();
            };

            span.addEventListener('mouseenter', async () => {
                await loadTooltip();
                showTooltip();
            });
            span.addEventListener('focus', async () => {
                await loadTooltip();
                showTooltip();
            });
            span.addEventListener('mouseleave', hideTooltip);
            span.addEventListener('blur', hideTooltip);
        });
    },

    // A token is out-of-vocabulary when the analyzer had no dictionary entry for
    // it. Such words come back either with no readings at all or with a single
    // "unknown" reading the analyzer marks with a lone "?" tag.
    isOutOfVocabulary(cohort) {
        const readings = Array.isArray(cohort && cohort.rs) ? cohort.rs : [];
        if (readings.length === 0) return true;
        return readings.every(r => {
            const tags = (r.ts || []).filter(t => !t.startsWith('<W:'));
            return tags.length === 1 && tags[0] === '?';
        });
    },

    // Render the explanatory placeholder shown when an out-of-vocabulary token
    // is selected (a word the analyzer had no dictionary entry for).
    renderReadingTutorNotFound(container, token) {
        container.innerHTML = '';

        const wordDiv = document.createElement('div');
        wordDiv.className = 'word-analysis';

        const lemmaDiv = document.createElement('div');
        lemmaDiv.className = 'lemma-group';
        lemmaDiv.textContent = `${token} not found in dictionary. Most likely a name, an acronym, a new word, or specialized terminology`;

        wordDiv.appendChild(lemmaDiv);
        container.appendChild(wordDiv);
    },

    /**
     * A word clicked on the page. While the Reading Tutor is open, jump to the
     * Translations sub-tab to show it (deselecting a word doesn't switch).
     */
    async handleReadingTutorTokenClick(message) {
        if (message.cohort && this.currentTab === 'reading-tutor' &&
            this.lastReadingTutorSubTab !== 'translations-and-tables') {
            // Forget the previous word first, or the switch would restore it (on the
            // page and in the panel) over the one just clicked.
            this.lastReadingTutorSelectionData = null;
            this.lastReadingTutorSelectionIndex = null;
            await this.switchSubTab('translations-and-tables');
        }
        await this.handleReadingTutorSelection(message);
    },

    async handleReadingTutorSelection(data) {
        // A newer selection supersedes this one: bail after each await once stale.
        const token = ++this.readingTutorSelectionToken;
        const isStale = () => token !== this.readingTutorSelectionToken;
        if (data.text === null && data.cohort === null) {
            this.clearReadingTutorSelectionState({ showInstructions: true });
            return;
        }

        if (data.index !== undefined) {
            this.lastReadingTutorSelectionIndex = data.index;
        }

        let currentHash = this.readingTutorRestoreHash || await this.fetchReadingTutorHash();
        if (!currentHash) {
            await this.syncReadingTutorHash();
            currentHash = this.readingTutorRestoreHash || null;
        }
        if (isStale()) return;
        this.lastReadingTutorSelectionHash = currentHash || null;

        // Store the data for restoration
        this.lastReadingTutorSelectionData = data;
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }

        const container = document.getElementById('reading-tutor-results');
        container.innerHTML = '<div class="loading">Analyzing...</div>';

        // Hide instructions
        const instructions = document.getElementById('reading-tutor-instructions');
        if (instructions) instructions.style.display = 'none';

        try {
            let cohorts;

            // Check if we received direct cohort data or just text
            if (typeof data === 'object' && data.cohort) {
                // We have the cohort directly from the click event
                cohorts = [data.cohort];
                if (this.isOutOfVocabulary(cohorts[0])) {
                    // Out-of-vocabulary token: re-analyzing the same word would only
                    // repeat the "unknown" result, so show a short explanation
                    // instead of an empty (or "?"-tagged) analysis.
                    const word = (data.cohort && data.cohort.w) || data.text || '';
                    this.renderReadingTutorNotFound(container, word);
                    this.clearAnalysisWarning();
                    return;
                }
            }

            if (!cohorts) {
                // Fallback to analyzing text (e.g. from selection)
                const text = typeof data === 'string' ? data : data.text;
                const analysisResponse = await chrome.runtime.sendMessage({
                    action: 'morph_analysis',
                    text: text
                });
                if (isStale()) return;

                if (!analysisResponse?.success) {
                    const sourceUrl = await this.getCurrentTabUrl();
                    if (isStale()) return;
                    this.setAnalysisWarning({
                        message: analysisResponse?.error,
                        errorMessage: analysisResponse?.error,
                        sourceUrl
                    });
                    container.innerHTML = `<div class="error">Analysis failed: ${escapeHtml(analysisResponse?.error)}</div>`;
                    return;
                }
                const warnings = analysisResponse.data && Array.isArray(analysisResponse.data.warnings)
                    ? analysisResponse.data.warnings
                    : [];
                if (warnings.length > 0) {
                    this.setAnalysisWarning(warnings[0]);
                } else {
                    this.clearAnalysisWarning();
                }
                // Same fallback as getCohortArray() in content.js (a different context).
                const { disambigArray, ambigArray } = analysisResponse.data || {};
                cohorts = (disambigArray?.length ? disambigArray : ambigArray) || [];
            }

            if (Array.isArray(cohorts)) {
                cohorts = cohorts.map((cohort) => {
                    if (cohort && cohort.rs === undefined && Array.isArray(cohort.r)) {
                        cohort.rs = cohort.r;
                    }
                    return cohort;
                });
            }

            if (!cohorts || cohorts.length === 0) {
                container.innerHTML = '<div class="info">No analysis found.</div>';
                return;
            }

            // Clear container
            container.innerHTML = '';

            // Process each cohort (word)
            for (const cohort of cohorts) {
                // Skip punctuation if desired, or show it
                // For now, show everything

                const wordDiv = document.createElement('div');
                wordDiv.className = 'word-analysis';
                wordDiv.style.marginBottom = '20px';
                wordDiv.style.borderBottom = '1px solid #eee';
                wordDiv.style.paddingBottom = '10px';

                // Generate stressed lemmas for all readings
                const readingsWithStress = await Promise.all(cohort.rs.map(async (r) => {
                    const lemma = r.l;
                    const tags = (r.ts || []).filter(t => !t.startsWith('<W:'));
                    const pos = tags.length > 0 ? tags[0] : null;
                    let stressedLemma = lemma;

                    // Construct input for stress generator to get stressed lemma
                    let input = null;
                    if (pos === 'N') {
                        const gender = tags.find(t => ['Msc', 'Fem', 'Neu', 'MFN'].includes(t));
                        const animacy = tags.find(t => ['Anim', 'Inan'].includes(t));
                        let tagStr = '+N';
                        if (gender) tagStr += '+' + gender;
                        if (animacy) tagStr += '+' + animacy;
                        tagStr += '+Sg+Nom';
                        input = lemma + tagStr;
                    } else if (pos === 'V') {
                        const aspect = tags.find(t => ['Impf', 'Perf'].includes(t));
                        const transitivity = tags.find(t => ['TV', 'IV'].includes(t));
                        let tagStr = '+V';
                        if (aspect) tagStr += '+' + aspect;
                        if (transitivity) tagStr += '+' + transitivity;
                        tagStr += '+Inf';
                        input = lemma + tagStr;
                    } else if (pos === 'A' || pos === 'Adj' || pos === 'Det') {
                         input = lemma + '+' + pos + '+Msc+Sg+Nom';
                    } else if (pos === 'Pron') {
                        // Try to reconstruct minimal tags for Pronoun lemma
                        // Usually Pron + (Pers) + (Gender) + (Number) + Nom
                        // But Pronouns are irregular.
                        // Let's try just lemma + Pron + Nom?
                        // Or use the tags we have, replacing Case with Nom.
                        const tagsWithoutCase = tags.filter(t => !['Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc'].includes(t));
                        input = lemma + '+' + tagsWithoutCase.join('+') + '+Nom';
                    }

                    if (input) {
                         try {
                             const response = await chrome.runtime.sendMessage({
                                action: 'generate',
                                input: input,
                                useStress: true
                            });
                            if (response?.success && response.data && response.data.length > 0) {
                                stressedLemma = response.data[0];
                            }
                         } catch (e) {
                             console.warn('Failed to generate stress for lemma:', lemma, e);
                         }
                    }
                    return { ...r, stressedLemma, originalLemma: lemma };
                }));
                if (isStale()) return;

                // Group readings by stressed lemma
                const readingsByLemma = {};
                for (const reading of readingsWithStress) {
                    if (!readingsByLemma[reading.stressedLemma]) {
                        readingsByLemma[reading.stressedLemma] = [];
                    }
                    readingsByLemma[reading.stressedLemma].push(reading);
                }

                // Kick off background loads but don't block UI rendering.
                this.loadFreqDict();
                this.loadTranslations();

                // Sort lemmas by frequency
                const sortedLemmas = Object.keys(readingsByLemma);
                if (this.freqLemmaTotals) {
                    sortedLemmas.sort((a, b) => {
                        // Use original lemma for frequency lookup (freqDict is lemma+POS keyed)
                        const lemmaA = readingsByLemma[a][0].originalLemma;
                        const lemmaB = readingsByLemma[b][0].originalLemma;
                        const freqA = this.freqLemmaTotals[lemmaA] || 0;
                        const freqB = this.freqLemmaTotals[lemmaB] || 0;
                        return freqB - freqA;
                    });
                }

                for (const lemma of sortedLemmas) {
                    const lemmaDiv = document.createElement('div');
                    lemmaDiv.className = 'lemma-group';
                    lemmaDiv.style.marginLeft = '10px';

                    const lemmaReadings = readingsByLemma[lemma] || [];
                    const preferredReading = lemmaReadings.find(r => (r.ts || []).some(t => t === 'Num' || t.startsWith('Num'))) || lemmaReadings[0];
                    // Filter out weights from tags for processing
                    const tags = (preferredReading && preferredReading.ts ? preferredReading.ts : []).filter(t => !t.startsWith('<W:'));
                    const inflectingPOS = ['N', 'V', 'A', 'Adj', 'Pron', 'Num', 'Det'];
                    const explicitPos = tags.find(t => inflectingPOS.includes(t));
                    const hasNumeralTag = tags.some(t => t === 'Num' || t.startsWith('Num'));
                    const hasCaseTag = tags.some(t => ['Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc', 'Par', 'Loc2'].includes(t));
                    const pos = explicitPos || ((hasNumeralTag || hasCaseTag) ? 'Num' : (tags.length > 0 ? tags[0] : null));
                    const canInflect = pos && inflectingPOS.includes(pos);

                    const headerContainer = document.createElement('div');
                    headerContainer.style.display = 'flex';
                    headerContainer.style.alignItems = 'center';
                    headerContainer.style.gap = '8px';

                    let toggleButton = null;
                    let paradigmContainer = null;

                    if (canInflect) {
                        toggleButton = document.createElement('button');
                        toggleButton.className = 'toggle-button';
                        toggleButton.setAttribute('aria-expanded', 'false');
                        toggleButton.setAttribute('aria-label', 'Inflection table');
                        toggleButton.style.cursor = 'pointer';

                        headerContainer.appendChild(toggleButton);
                    } else {
                        // Add invisible spacer to maintain alignment
                        const spacer = document.createElement('span');
                        spacer.className = 'toggle-button-spacer';
                        headerContainer.appendChild(spacer);
                    }

                    const lemmaHeader = document.createElement('h4');
                    let labelText = `${lemma}`;

                    if (pos === 'V') {
                        const aspect = tags.find(t => ['Perf', 'Impf'].includes(t));
                        if (aspect) {
                            labelText += ` (${aspect})`;
                        }
                    } else if (pos === 'N') {
                        const gender = tags.find(t => ['Msc', 'Fem', 'Neu'].includes(t));
                        if (gender) {
                            labelText += ` (${gender})`;
                        }
                    }

                    // Create a span for the lemma text
                    const lemmaSpan = document.createElement('span');
                    lemmaSpan.textContent = labelText;
                    lemmaHeader.appendChild(lemmaSpan);

                    // Add translation if available. Many common words (incl. some
                    // adverbs like "уже") are stored under 'other'.
                    const targetPos = { N: 'noun', V: 'verb', A: 'adjective', Adj: 'adjective', Adv: 'adverb' }[pos] || null;
                    const translation = this.lookupTranslation(lemma, targetPos ? [targetPos, 'other'] : ['other']);
                    if (translation?.html) {
                        const transSpan = document.createElement('span');
                        transSpan.style.marginLeft = '10px';
                        transSpan.style.fontWeight = 'normal';
                        transSpan.style.fontSize = '0.9em';
                        transSpan.style.color = '#333';

                        const posMismatch = !!(targetPos && translation.pos !== targetPos);
                        if (posMismatch) {
                            const prefix = document.createElement('span');
                            prefix.textContent = 'Translation uncertain: ';
                            prefix.style.fontStyle = 'italic';
                            prefix.style.color = '#666';
                            transSpan.appendChild(prefix);
                        }

                        const translationContent = document.createElement('span');
                        translationContent.innerHTML = translation.html;
                        transSpan.appendChild(translationContent);

                        // Add event listeners for audio buttons
                        const audioBtns = transSpan.querySelectorAll('.rltk-audio-btn');
                        audioBtns.forEach(btn => {
                            btn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                const audioUrl = btn.getAttribute('data-audio-url');
                                if (audioUrl) {
                                    new Audio(audioUrl).play();
                                }
                            });
                        });

                        lemmaHeader.appendChild(transSpan);
                    }

                    lemmaHeader.style.color = '#2c5aa0';
                    lemmaHeader.style.margin = '0';
                    lemmaHeader.style.display = 'flex';
                    lemmaHeader.style.alignItems = 'center';
                    lemmaHeader.style.flexWrap = 'wrap';

                    // Tooltip for readings, then (with lemmas, since they may differ)
                    // the readings the CG removed for this token
                    const stripWeights = ts => (ts || []).filter(tag => !tag.startsWith('<W:'));
                    const readingsText = readingsByLemma[lemma].map(r => stripWeights(r.ts).join(' ')).join('\n');
                    const removedText = (cohort.removed || [])
                        .map(r => [r.l, ...stripWeights(r.ts)].join(' ')).join('\n');
                    lemmaHeader.title = removedText ? `${readingsText}\n\nREMOVED:\n${removedText}` : readingsText;

                    headerContainer.appendChild(this.createVocabularyAddButton(
                        this.getVocabularyExportRowForLemma(preferredReading.originalLemma, tags[0])));
                    headerContainer.appendChild(lemmaHeader);
                    lemmaDiv.appendChild(headerContainer);

                    const originalLemma = readingsByLemma[lemma][0].originalLemma;
                    const numeralReadings = readingsByLemma[lemma].filter(r => (r.ts || []).some(t => t === 'Num' || t.startsWith('Num')));
                    const paradigmReadings = pos === 'Num' && numeralReadings.length > 0 ? numeralReadings : readingsByLemma[lemma];

                    if (canInflect) {
                        paradigmContainer = document.createElement('div');
                        paradigmContainer.style.display = 'none';
                        paradigmContainer.style.marginTop = '10px';
                        lemmaDiv.appendChild(paradigmContainer);

                        toggleButton.onclick = async () => {
                            if (paradigmContainer.style.display === 'none') {
                                toggleButton.setAttribute('aria-expanded', 'true');
                                paradigmContainer.style.display = 'block';

                                if (!paradigmContainer.hasChildNodes()) {
                                    paradigmContainer.innerHTML = '<div class="loading">Generating...</div>';
                                    try {
                                        const result = await this.generateParadigm(originalLemma, pos, tags, paradigmReadings, cohort.form || cohort.w);
                                        const html = typeof result === 'string' ? result : result.html;
                                        const hasPassive = typeof result === 'object' ? result.hasPassive : false;
                                        const matchFound = typeof result === 'object' ? result.matchFound : false;

                                        paradigmContainer.innerHTML = html;
                                        this.bindCaseTooltips(paradigmContainer);

                                        if (!matchFound) {
                                            const warning = document.createElement('div');
                                            warning.className = 'warning';
                                            warning.style.backgroundColor = '#fff3cd';
                                            warning.style.color = '#856404';
                                            warning.style.padding = '10px';
                                            warning.style.marginBottom = '10px';
                                            warning.style.border = '1px solid #ffeeba';
                                            warning.style.borderRadius = '4px';
                                            warning.textContent = 'Oops! The clicked form was not found in the paradigm.';
                                            paradigmContainer.insertBefore(warning, paradigmContainer.firstChild);
                                        }

                                        if (hasPassive) {
                                            const showPassiveByDefault = paradigmReadings.some(r => (r.ts || []).includes('Pass'));

                                            const btn = document.createElement('button');
                                            btn.textContent = showPassiveByDefault ? 'Hide Passive Forms' : 'Show Passive Forms';
                                            btn.className = 'passive-toggle-btn';
                                            btn.style.marginBottom = '10px';
                                            btn.style.fontSize = '0.9em';
                                            btn.style.padding = '2px 8px';
                                            btn.style.cursor = 'pointer';

                                            btn.onclick = () => {
                                                const spans = paradigmContainer.querySelectorAll('.passive-variant');
                                                if (spans.length > 0) {
                                                    const isHidden = spans[0].style.display === 'none';
                                                    spans.forEach(s => s.style.display = isHidden ? 'inline' : 'none');
                                                    btn.textContent = isHidden ? 'Hide Passive Forms' : 'Show Passive Forms';
                                                }
                                            };
                                            paradigmContainer.insertBefore(btn, paradigmContainer.firstChild);

                                            if (showPassiveByDefault) {
                                                const spans = paradigmContainer.querySelectorAll('.passive-variant');
                                                spans.forEach(s => s.style.display = 'inline');
                                            }
                                        }
                                    } catch (e) {
                                        console.error(e);
                                        paradigmContainer.innerHTML = '<div class="error">Error generating paradigm</div>';
                                    }
                                }
                            } else {
                                toggleButton.setAttribute('aria-expanded', 'false');
                                paradigmContainer.style.display = 'none';
                            }
                        };

                        // Automatically expand if there is only one lemma
                        if (Object.keys(readingsByLemma).length === 1 && !this.readingTutorBatchInProgress) {
                            toggleButton.click();
                        }
                    }

                    wordDiv.appendChild(lemmaDiv);
                }

                container.appendChild(wordDiv);
            }

            this.bindCaseTooltips(container);

            // Bring the analysis to the top of the panel's own scroll area so the
            // user sees it without manual scrolling (helpful on mobile, where the
            // panel is short). A no-op when there isn't enough content to scroll.
            // The auto-expanded paradigm renders asynchronously and only then is
            // the panel tall enough to scroll, so re-apply via a ResizeObserver
            // until the content settles (it fires on content growth, not on user
            // scroll, so it won't fight manual scrolling). The target position is
            // constant (.word-analysis is the first result), so re-applying is
            // idempotent.
            const firstWord = container.querySelector('.word-analysis');
            if (firstWord) {
                if (this.readingTutorScrollObserver) {
                    this.readingTutorScrollObserver.disconnect();
                    this.readingTutorScrollObserver = null;
                }
                // Put the analysis at the top. The paradigm expands
                // asynchronously, so re-apply on resize until it settles. We do
                // NOT auto-scroll to the matching form; instead, when it's below
                // the fold we show an off-screen indicator (a colored underline at
                // its horizontal position with a down-chevron) that disappears
                // once it's scrolled into view — see updateMatchHint(). That's
                // also why the match is a queryable class, not an inline style.
                this.ensureMatchHintListeners();
                const applyScroll = () => {
                    this.scrollPanelToTop(firstWord);
                    this.updateMatchHint();
                };
                applyScroll();
                if (typeof ResizeObserver === 'function') {
                    const ro = new ResizeObserver(applyScroll);
                    ro.observe(container);
                    this.readingTutorScrollObserver = ro;
                    setTimeout(() => {
                        if (this.readingTutorScrollObserver === ro) {
                            ro.disconnect();
                            this.readingTutorScrollObserver = null;
                        }
                    }, 2000);
                }
            }

        } catch (error) {
            if (!isStale()) container.innerHTML = `<div class="error">Error: ${escapeHtml(error.message)}</div>`;
        }
    },

    /**
     * Scroll `el` to the top of the panel's own scroll container. Scrolls ONLY
     * within this document — deliberately not Element.scrollIntoView(), which
     * also scrolls ancestor frames (the website embeds the panel in an iframe and
     * must not be scrolled). A no-op when there's nothing to scroll.
     */
    scrollPanelToTop(el) {
        const doc = el.ownerDocument;
        const view = doc.defaultView;
        // Smooth scroll to an ABSOLUTE target so the ResizeObserver's repeated
        // calls during paradigm expansion converge on the same spot instead of
        // fighting each other (the target is invariant as the scroll animates).
        let node = el.parentElement;
        while (node && node !== doc.body && node !== doc.documentElement) {
            const oy = view.getComputedStyle(node).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) {
                const delta = el.getBoundingClientRect().top - node.getBoundingClientRect().top;
                node.scrollTo({ top: node.scrollTop + delta, behavior: 'smooth' });
                return;
            }
            node = node.parentElement;
        }
        view.scrollTo({ top: view.scrollY + el.getBoundingClientRect().top, behavior: 'smooth' });
    },

    /**
     * Register one-time scroll/resize listeners that keep the off-screen match
     * indicator in sync. Capture-phase 'scroll' catches both the panel's inner
     * scroll container (extension) and the document scroll (website mobile).
     */
    ensureMatchHintListeners() {
        if (this.matchHintListenersAdded) return;
        this.matchHintListenersAdded = true;
        const schedule = () => {
            if (this.matchHintRaf) return;
            this.matchHintRaf = requestAnimationFrame(() => {
                this.matchHintRaf = null;
                this.updateMatchHint();
            });
        };
        document.addEventListener('scroll', schedule, true);
        window.addEventListener('resize', schedule);
    },

    clearMatchHints() {
        if (!this.matchHints) return;
        this.matchHints.forEach((pair) => { pair.line.remove(); pair.chev.remove(); });
        this.matchHints.clear();
    },

    /**
     * Create a line+chevron indicator pair bound to one specific matched form.
     * The pair closes over `matchEl`, so clicking it scrolls THAT form into view
     * and hovering highlights only this pair — correct even when several matched
     * forms are off-screen at once (ambiguous words, syncretic cells).
     */
    createMatchHintPair(doc, matchEl) {
        const line = doc.createElement('div');
        line.className = 'rltk-match-hint-line';
        const chev = doc.createElement('div');
        chev.className = 'rltk-match-hint-chevron';
        // Base chevron points down; positionMatchHint rotates it per direction.
        chev.innerHTML =
            '<svg width="100%" height="100%" viewBox="0 0 16 16" aria-hidden="true">' +
            '<path d="M4 6 L8 10 L12 6" fill="none" stroke="currentColor" stroke-width="2.5" ' +
            'stroke-linecap="round" stroke-linejoin="round"/></svg>';
        const activate = (e) => { e.preventDefault(); this.scrollMatchIntoView(matchEl); };
        line.addEventListener('click', activate);
        chev.addEventListener('click', activate);
        // Hovering either part highlights both of THIS pair (separate elements,
        // so a plain :hover can't link them).
        const setHover = (on) => {
            line.classList.toggle('rltk-match-hint-hover', on);
            chev.classList.toggle('rltk-match-hint-hover', on);
        };
        line.addEventListener('mouseenter', () => setHover(true));
        line.addEventListener('mouseleave', () => setHover(false));
        chev.addEventListener('mouseenter', () => setHover(true));
        chev.addEventListener('mouseleave', () => setHover(false));
        doc.body.appendChild(line);
        doc.body.appendChild(chev);
        return { line, chev };
    },

    /**
     * Scroll `el` fully into view on BOTH axes, scrolling each scrollable
     * ancestor within this document (innermost first) and finally the document
     * itself — never an ancestor frame (the website embeds the panel in an
     * iframe and must not be scrolled). Leaves a small margin.
     */
    scrollMatchIntoView(el) {
        const doc = el.ownerDocument;
        const view = doc.defaultView;
        const margin = 8;
        // Compute each container's needed move from the form's current position
        // and apply them all with smooth behavior. Deltas are derived once (not
        // re-read between scrolls) so the animations can run together; nested
        // scrollers in this UI are on separate axes, so they don't interfere.
        const er = el.getBoundingClientRect();
        const deltas = (top, bottom, left, right) => {
            let dy = 0, dx = 0;
            if (er.top < top + margin) dy = er.top - (top + margin);
            else if (er.bottom > bottom - margin) dy = er.bottom - (bottom - margin);
            if (er.left < left + margin) dx = er.left - (left + margin);
            else if (er.right > right - margin) dx = er.right - (right - margin);
            return { dy, dx };
        };
        for (let n = el.parentElement; n && n !== doc.documentElement; n = n.parentElement) {
            const cs = view.getComputedStyle(n);
            const sx = (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && n.scrollWidth > n.clientWidth;
            const sy = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && n.scrollHeight > n.clientHeight;
            if (!sx && !sy) continue;
            const cr = n.getBoundingClientRect();
            const { dy, dx } = deltas(cr.top, cr.bottom, cr.left, cr.right);
            if ((sy && dy) || (sx && dx)) {
                n.scrollBy({ top: sy ? dy : 0, left: sx ? dx : 0, behavior: 'smooth' });
            }
        }
        const { dy, dx } = deltas(0, view.innerHeight, 0, view.innerWidth);
        if (dy || dx) view.scrollBy({ top: dy, left: dx, behavior: 'smooth' });
    },

    /**
     * Refresh the off-screen indicators for every highlighted matched form.
     * Each form gets its own line+chevron pair (created on demand); pairs whose
     * form is gone (re-render / deselection) are removed. Runs on scroll/resize
     * and after rendering.
     */
    updateMatchHint() {
        const results = document.getElementById('reading-tutor-results');
        const matches = results
            ? Array.prototype.slice.call(results.querySelectorAll('.rltk-paradigm-match'))
            : [];
        const map = this.matchHints || (this.matchHints = new Map());
        map.forEach((pair, el) => {
            if (!el.isConnected || matches.indexOf(el) === -1) {
                pair.line.remove(); pair.chev.remove(); map.delete(el);
            }
        });
        if (!matches.length) return;
        const doc = matches[0].ownerDocument;
        matches.forEach((m) => {
            let pair = map.get(m);
            if (!pair) { pair = this.createMatchHintPair(doc, m); map.set(m, pair); }
            this.positionMatchHint(pair, m);
        });
    },

    /**
     * Point one indicator pair at its matched form `m`. JS only MEASURES — it
     * works out the off-screen direction and a few geometry numbers, then hands
     * them to CSS via a direction class (rltk-dir-*) and custom properties
     * (--edge/--start/--len, or --cx/--cy for corners). All positioning, sizing,
     * and chevron rotation live in the stylesheet (see sidepanel.css). Hidden
     * (no direction class) when the form is fully visible.
     */
    positionMatchHint(pair, m) {
        const line = pair.line, chev = pair.chev;
        const doc = m.ownerDocument;
        const view = doc.defaultView;
        const PAD = 3, CORNER = 20, MIN = 20;

        // Visible region = the window intersected with every clipping ancestor
        // (covers the panel's vertical scroll AND any horizontally-scrolled wide
        // table, in both the extension and the website iframe).
        let cL = 0, cT = 0, cR = view.innerWidth, cB = view.innerHeight;
        for (let n = m.parentElement; n && n !== doc.documentElement; n = n.parentElement) {
            const cs = view.getComputedStyle(n);
            if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
                const r = n.getBoundingClientRect();
                cL = Math.max(cL, r.left); cT = Math.max(cT, r.top);
                cR = Math.min(cR, r.right); cB = Math.min(cB, r.bottom);
            }
        }

        const t = m.getBoundingClientRect();
        const tol = 1;
        const above = cT - t.top, below = t.bottom - cB;
        const left = cL - t.left, right = t.right - cR;
        let vDir = null, hDir = null;
        if (above > tol && below > tol) vDir = above >= below ? 'up' : 'down';
        else if (above > tol) vDir = 'up';
        else if (below > tol) vDir = 'down';
        if (left > tol && right > tol) hDir = left >= right ? 'left' : 'right';
        else if (left > tol) hDir = 'left';
        else if (right > tol) hDir = 'right';

        const DIRS = ['up', 'down', 'left', 'right', 'up-left', 'up-right', 'down-left', 'down-right']
            .map((d) => 'rltk-dir-' + d);
        const setDir = (el, d) => {
            el.classList.remove.apply(el.classList, DIRS);
            if (d) el.classList.add('rltk-dir-' + d);
        };
        const setVars = (el, vars) => {
            for (const k in vars) el.style.setProperty(k, Math.round(vars[k]) + 'px');
        };

        // Hide when fully visible, or when not rendered at all (its tab/sub-tab is
        // hidden: the all-zero rect would otherwise read as off-screen up-left).
        if ((!vDir && !hDir) || !m.getClientRects().length) {
            setDir(line, null); setDir(chev, null); return;
        }

        if (vDir && hDir) {
            // Off on both axes: a single diagonal chevron in the corner, no line.
            setDir(line, null);
            setVars(chev, {
                '--cx': hDir === 'left' ? cL + PAD : cR - PAD - CORNER,
                '--cy': vDir === 'up' ? cT + PAD : cB - PAD - CORNER
            });
            setDir(chev, vDir + '-' + hDir);
            return;
        }

        // Single axis: a line spanning the form's clamped cross-axis extent, at
        // the clipped edge, with the chevron centered on it.
        let start, len, edge;
        if (vDir) {
            const x0 = Math.max(t.left, cL), x1 = Math.min(t.right, cR);
            len = Math.max(MIN, x1 - x0);
            start = Math.max(cL, Math.min((x0 + x1) / 2 - len / 2, cR - len));
            edge = vDir === 'down' ? cB : cT;
        } else {
            const y0 = Math.max(t.top, cT), y1 = Math.min(t.bottom, cB);
            len = Math.max(MIN, y1 - y0);
            start = Math.max(cT, Math.min((y0 + y1) / 2 - len / 2, cB - len));
            edge = hDir === 'right' ? cR : cL;
        }
        const vars = { '--edge': edge, '--start': start, '--len': len };
        setVars(line, vars); setVars(chev, vars);
        setDir(line, vDir || hDir); setDir(chev, vDir || hDir);
    },
});

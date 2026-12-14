'use strict';
// Paradigm tables (generateParadigm). Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    async generateParadigm(lemma, pos, tags, currentReadings = [], surfaceForm = null) {
        let hasPassive = false;
        let matchFound = false;

        const caseTooltipByTag = {
            Nom: 'resources/snippets/nominative-case.html',
            Acc: 'resources/snippets/accusative-case.html',
            Gen: 'resources/snippets/genitive-case.html',
            Prep: 'resources/snippets/prepositional-case.html',
            Dat: 'resources/snippets/dative-case.html',
            Inst: 'resources/snippets/instrumental-case.html',
            Short: 'resources/snippets/short-adjective-form.html'
        };
        // Row label for a case tag (Ins -> Inst, Loc -> Prep), with its tooltip.
        const caseLabelHtml = (tag) => {
            const label = { Ins: 'Inst', Loc: 'Prep' }[tag] || tag;
            const snippet = caseTooltipByTag[label];
            if (!snippet) return label;
            const url = chrome.runtime.getURL(`rltk/${snippet}`);
            return `<span class="case-tooltip" data-case-snippet="${url}">${label}</span>`;
        };
        // Two variant forms (e.g. inanimate / animate accusative) share a cell.
        const joinForms = (forms) => (forms.length === 2 && forms[0] !== forms[1] ? `${forms[0]} / ${forms[1]}` : forms[0]);
        const cases = ['Nom', 'Acc', 'Gen', 'Loc', 'Dat', 'Ins'];
        // Rows of a Masc/Neut/Fem/Plural case table (adjectives, adjectival numerals).
        const adjectiveCaseRows = async (stem, accOptions) => {
            let rows = '';
            for (const c of cases) {
                let forms;
                if (c === 'Acc') {
                    const inputs = [
                        `${stem}+Msc+Inan+Sg+Acc`,
                        `${stem}+Msc+Anim+Sg+Acc`,
                        `${stem}+Neu+AnIn+Sg+Acc`,
                        `${stem}+Fem+AnIn+Sg+Acc`,
                        `${stem}+MFN+Inan+Pl+Acc`,
                        `${stem}+MFN+Anim+Pl+Acc`
                    ];
                    const results = await Promise.all(inputs.map(input => generateForm(input, accOptions)));
                    forms = [joinForms(results.slice(0, 2)), results[2], results[3], joinForms(results.slice(4))];
                } else {
                    const inputs = [
                        `${stem}+Msc+AnIn+Sg+${c}`,
                        `${stem}+Neu+AnIn+Sg+${c}`,
                        `${stem}+Fem+AnIn+Sg+${c}`,
                        `${stem}+MFN+AnIn+Pl+${c}`
                    ];
                    forms = await Promise.all(inputs.map(input => generateForm(input)));
                }
                rows += `<tr><td>${caseLabelHtml(c)}</td><td>${forms.join('</td><td>')}</td></tr>`;
            }
            return rows;
        };

        const posTags = ['N', 'V', 'A', 'Adj', 'Pron', 'Num', 'Det'];
        const inferredPos = tags.find(t => posTags.includes(t));
        const hasNumeralTag = tags.some(t => t === 'Num' || t.startsWith('Num'));
        const hasCaseTag = tags.some(t => ['Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc', 'Par', 'Loc2'].includes(t));
        const normalizedPos = inferredPos || ((hasNumeralTag || hasCaseTag) ? 'Num' : pos);
        pos = normalizedPos;

        const participleTags = ['PrsAct', 'PstAct', 'PrsPss', 'PstPss'];
        const hasParticipleReading = (currentReadings || []).some(r => (r.ts || []).some(t => participleTags.includes(t)));

        let surfaceFormForDisplay = surfaceForm;

        const accentParticipleSurfaceForm = async () => {
            if (!surfaceForm) return surfaceForm;
            if (/[\u0300\u0301]/.test(surfaceForm)) return surfaceForm;

            const participleReading = (currentReadings || []).find(r => (r.ts || []).some(t => participleTags.includes(t)));
            if (!participleReading || !participleReading.ts) return surfaceForm;

            const readingTags = participleReading.ts.filter(t => !t.startsWith('<W:'));
            if (readingTags.length === 0) return surfaceForm;

            const input = `${lemma}+${readingTags.join('+')}`;

            try {
                const response = await chrome.runtime.sendMessage({
                    action: 'generate',
                    input,
                    useStress: true
                });

                if (response.success && response.data && response.data.length > 0) {
                    const stressed = response.data[0];
                    if (window.RLTKUtils && typeof window.RLTKUtils.matchCapitalization === 'function' && typeof window.RLTKUtils.detectCapitalization === 'function') {
                        const capType = window.RLTKUtils.detectCapitalization(surfaceForm);
                        return window.RLTKUtils.matchCapitalization(stressed, capType);
                    }
                    return stressed;
                }
            } catch (e) {
                console.warn('Failed to accent participle surface form', e);
            }

            return surfaceForm;
        };

        if (hasParticipleReading) {
            surfaceFormForDisplay = await accentParticipleSurfaceForm();
        }

        const checkMatch = (input, generatedForm) => {
            if (!currentReadings || currentReadings.length === 0) return { isMatch: false };

            const tagsToIgnore = ['Ind', 'AnIn'];
            if (pos !== 'Num') {
                tagsToIgnore.push('Num');
            }
            const inputTags = input.split('+').slice(1).filter(t => !tagsToIgnore.includes(t));

            const isParticiple = inputTags.some(t => participleTags.includes(t));

            // Tags that vary for participles but shouldn't break the match for the "slot"
            const inflectionTags = ['Msc', 'Fem', 'Neu', 'MFN', 'Sg', 'Pl', 'Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc', 'Anim', 'Inan'];

            const isPassiveParticiple = inputTags.includes('PrsPss') || inputTags.includes('PstPss');

            const match = currentReadings.find(reading => {
                const readingTags = (reading.ts || []);

                // Strict Pass check (except for inherently passive participles)
                if (!isPassiveParticiple) {
                    const inputHasPass = inputTags.includes('Pass');
                    const readingHasPass = readingTags.includes('Pass');
                    if (inputHasPass !== readingHasPass) return false;
                }

                // 1. Check Participle Type Match
                if (isParticiple) {
                    const partTag = inputTags.find(t => participleTags.includes(t));
                    if (!readingTags.includes(partTag)) return false;

                    // Ensure we don't match Gerunds (Adv) to Participles (Adjectival)
                    if (!inputTags.includes('Adv') && readingTags.includes('Adv')) return false;

                    const relevantInputTags = inputTags.filter(t => !inflectionTags.includes(t) && t !== partTag && t !== 'Pass');
                    return relevantInputTags.every(t => readingTags.includes(t));
                }

                // 2. Standard Match
                return inputTags.every(t => readingTags.includes(t));
            });

            if (match) {
                // Normalize for comparison
                const normalize = (s) => s ? s.replace(/[\u0300\u0301]/g, '').replace(/ё/g, 'е').toLowerCase() : '';
                const normSurface = normalize(surfaceFormForDisplay);
                const normGenerated = normalize(generatedForm);

                return {
                    isMatch: true,
                    showSurface: normSurface !== normGenerated && surfaceFormForDisplay
                };
            }

            return { isMatch: false };
        };
        const generateForm = async (input, options = {}) => {
            let form = input;
            let failed = false;
            const suppressSurfaceVariant = options.suppressSurfaceVariant === true;
            const requireSurfaceMatch = options.requireSurfaceMatch === true;
            let unlikely = input.includes('+Fac');
            try {
                const sendGenerateRequest = async (requestInput, useStress) => {
                    // Await the real response. The offscreen document handshakes
                    // every generate behind initWasmTools(), so a response always
                    // arrives (success or error) — a previous fixed 5s race here
                    // silently returned empty data when a cold WASM load ran long,
                    // producing missing paradigm forms. Only fall back to empty on
                    // an actual messaging failure.
                    try {
                        const response = await chrome.runtime.sendMessage({
                            action: 'generate',
                            input: requestInput,
                            useStress
                        });
                        return response || { success: false, data: [] };
                    } catch (e) {
                        return { success: false, data: [] };
                    }
                };

                // First attempt
                let response = await sendGenerateRequest(input, true);

                if (response.success && response.data && response.data.length > 0) {
                    form = response.data[0];
                } else {
                    // Try adjective-like tags for numerals if needed
                    let altSucceeded = false;
                    let improbableSucceeded = false;
                    if (input.includes('+Num')) {
                        const numFallbacks = [
                            input.replace('+Num', '+A'),
                            input.replace('+Num', ''),
                            input.replace('+Num', '+Adj')
                        ].filter((val, idx, arr) => val && arr.indexOf(val) === idx);

                        for (const fallbackInput of numFallbacks) {
                            response = await sendGenerateRequest(fallbackInput, true);

                            if (response.success && response.data && response.data.length > 0) {
                                form = response.data[0];
                                altSucceeded = true;
                                break;
                            }
                        }
                    }

                    if (!altSucceeded) {
                        // Second attempt with +Fac
                        let inputAlt = input + '+Fac';
                        response = await sendGenerateRequest(inputAlt, true);

                        if (!response.success || !response.data || response.data.length === 0) {
                            // Third attempt with +Prb
                            inputAlt = input + '+Prb';
                            response = await sendGenerateRequest(inputAlt, true);
                        }

                        if (response.success && response.data && response.data.length > 0) {
                            improbableSucceeded = true;
                        }
                    }

                    if (response.success && response.data && response.data.length > 0) {
                        form = response.data[0];
                        unlikely = unlikely || improbableSucceeded;
                    } else {
                        const fallbackResponse = await sendGenerateRequest(input, false);
                        if (fallbackResponse.success && fallbackResponse.data && fallbackResponse.data.length > 0) {
                            form = fallbackResponse.data[0];
                        } else {
                            failed = true;
                        }
                    }
                }
            } catch (e) {
                console.error(e);
                failed = true;
            }

            if (failed) {
                return `<span title="${input}">—</span>`;
            }

            // Every form's tooltip shows its generator input.
            if (unlikely) {
                form = `<span title="impossible or unlikely\n${input}" style="text-decoration: line-through;">${form}</span>`;
            } else if (form) {
                form = `<span title="${input}">${form}</span>`;
            }

            // Strip HTML tags from form for comparison if it was wrapped
            const cleanForm = form.replace(/<[^>]*>/g, '');
            const matchResult = checkMatch(input, cleanForm);

            if (matchResult.isMatch) {
                matchFound = true;
                if (requireSurfaceMatch && matchResult.showSurface) {
                    return form;
                }
                if (matchResult.showSurface && !suppressSurfaceVariant) {
                    return `${form}<br><span class="surface-variant rltk-paradigm-match" style="font-size: 0.8em; color: #666;">(${escapeHtml(surfaceFormForDisplay)})</span>`;
                }
                return `<span class="rltk-paradigm-match">${form}</span>`;
            }
            return form;
        };

        const generateVerbForm = async (input) => {
            const activeHtml = await generateForm(input);

            let passiveInput;
            if (input.includes('+PrsAct')) {
                passiveInput = input.replace('+PrsAct', '+PrsAct+Pass');
            } else if (input.includes('+PstAct')) {
                passiveInput = input.replace('+PstAct', '+PstAct+Pass');
            } else if (input.includes('+PrsPss') || input.includes('+PstPss')) {
                return activeHtml;
            } else {
                passiveInput = input + '+Pass';
            }

            let passiveHtml = await generateForm(passiveInput);

            if (!passiveHtml.includes('—')) {
                 hasPassive = true;
                 let tooltip = "passive";
                 if (passiveHtml.includes('impossible or unlikely')) {
                     tooltip = "passive unlikely";
                     passiveHtml = passiveHtml.replace('impossible or unlikely', 'passive unlikely');
                 }
                 return `${activeHtml} <span class="passive-variant" style="display:none"><span class="passive" title="${tooltip}">(${passiveHtml})</span></span>`;
            }
            return activeHtml;
        };

        let html = '';

        if (pos === 'N') {
            // Noun Paradigm
            const varyTags = ['Sg', 'Pl', 'Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc', 'Par', 'Loc2', 'Leng'];
            const baseTagsList = tags.filter(t => !varyTags.includes(t));
            const hasNumBase = baseTagsList.some(t => t === 'Num' || t.startsWith('Num'));
            const baseTags = (baseTagsList.length > 0 ? '+' + baseTagsList.join('+') : '') + (hasNumBase ? '' : '+Num');
            let adjectivalBaseTags = baseTags.replace('+Num', '+A');
            if (!adjectivalBaseTags.includes('+A')) {
                adjectivalBaseTags += '+A';
            }
            html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Singular</th><th>Plural</th></tr></thead><tbody>';

            for (const c of cases) {
                const sgInput = `${lemma}${baseTags}+Sg+${c}`;
                const plInput = `${lemma}${baseTags}+Pl+${c}`;

                let [sgForm, plForm] = await Promise.all([generateForm(sgInput), generateForm(plInput)]);

                if (c === 'Loc') {
                    const loc2Input = `${lemma}${baseTags}+Sg+Loc2`;
                    const loc2Form = await generateForm(loc2Input);
                    if (!loc2Form.includes('—') && !loc2Form.includes('impossible')) {
                         sgForm += `<br><span class="secondary-form" title="Used after в or на when expressing location.">(Locative = ${loc2Form})</span>`;
                    }
                }

                if (c === 'Nom') {
                    const vocInput = `${lemma}${baseTags}+Sg+Voc`;
                    const vocForm = await generateForm(vocInput);
                    if (!vocForm.includes('—') && !vocForm.includes('impossible')) {
                         sgForm += `<br><span class="secondary-form" title="Used to call someone's name.">(Vocative = ${vocForm})</span>`;
                    }
                }

                html += `<tr><td>${caseLabelHtml(c)}</td><td>${sgForm}</td><td>${plForm}</td></tr>`;
            }
            html += '</tbody></table>';

        } else if (pos === 'A' || pos === 'Adj' || pos === 'Det') {
            // Adjective Paradigm (and Determiners)
            const varyTags = ['Msc', 'Fem', 'Neu', 'MFN', 'Anim', 'Inan', 'AnIn', 'Sg', 'Pl', 'Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Loc2', 'Voc', 'Pred', 'Short', 'Cmp', 'Cmpar', 'Sup', 'Leng'];
            const baseTagsList = tags.filter(t => !varyTags.includes(t));

            const baseTags = baseTagsList.length > 0 ? '+' + baseTagsList.join('+') : '';

            html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Masc</th><th>Neut</th><th>Fem</th><th>Plural</th></tr></thead><tbody>';
            html += await adjectiveCaseRows(`${lemma}${baseTags}`, { suppressSurfaceVariant: true, requireSurfaceMatch: true });

            // Short forms (Pred)
            if (pos !== 'Det') {
                const shortInputs = [
                    `${lemma}${baseTags}+Msc+Sg+Pred`,
                    `${lemma}${baseTags}+Neu+Sg+Pred`,
                    `${lemma}${baseTags}+Fem+Sg+Pred`,
                    `${lemma}${baseTags}+MFN+Pl+Pred`
                ];
                const shortForms = await Promise.all(shortInputs.map(input => generateForm(input)));
                if (shortForms.some(f => !f.includes('—'))) {
                    html += `<tr><td>${caseLabelHtml('Short')}</td><td>${shortForms[0]}</td><td>${shortForms[1]}</td><td>${shortForms[2]}</td><td>${shortForms[3]}</td></tr>`;
                }
            }

            // Comparative
            if (pos !== 'Det') {
                const compInput = `${lemma}${baseTags}+Cmpar+Pred`;
                const compForm = await generateForm(compInput);
                if (!compForm.includes('—') && !compForm.includes('impossible')) {
                    html += `<tr><td>Comparative</td><td colspan="4" style="text-align: center;">${compForm}</td></tr>`;
                }
            }

            html += '</tbody></table>';

        } else if (pos === 'Num') {
            const lemmaBase = (lemma || '').replace(/[\u0300\u0301]/g, '').replace(/\d+/g, '');
            const normalizedLemma = lemmaBase.toLowerCase();
            const adjectivalLemmas = new Set(['один', 'одна', 'одно', 'одни']);
            const twoLemmas = new Set(['два', 'две']);
            const paucalLemmas = new Set(['оба', 'обе']);
            const isOrdinal = tags.includes('Ord');

            const varyTags = ['Msc', 'Fem', 'Neu', 'MFN', 'Anim', 'Inan', 'AnIn', 'Sg', 'Pl',
                              'Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc', 'Par', 'Loc2',
                              'Pred', 'Short', 'Cmp', 'Cmpar', 'Sup', 'Leng', 'Fac'];
            const posTags = new Set(['N', 'V', 'A', 'Adj', 'Det', 'Pron', 'Adv', 'Num']);
            const baseTagsList = tags.filter(t => !varyTags.includes(t) && !posTags.has(t));
            const normalizedBaseTags = Array.from(new Set(baseTagsList));
            const baseTags = '+Num' + (normalizedBaseTags.length > 0 ? '+' + normalizedBaseTags.join('+') : '');

            if (adjectivalLemmas.has(normalizedLemma) || isOrdinal) {
                html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Masc</th><th>Neut</th><th>Fem</th><th>Plural</th></tr></thead><tbody>';
                html += await adjectiveCaseRows(`${lemmaBase}${baseTags}`, { suppressSurfaceVariant: true });
                html += '</tbody></table>';
            } else if (twoLemmas.has(normalizedLemma) || paucalLemmas.has(normalizedLemma)) {
                // два/две use one MFN form outside Nom/Acc, and Fac for the animate feminine Acc.
                const isTwo = twoLemmas.has(normalizedLemma);
                const stem = `${lemmaBase}${baseTags}`;
                const genderInputs = (gender, c) => {
                    if (c === 'Acc') {
                        return {
                            Msc: [`${stem}+Msc+Inan+Acc`, `${stem}+Msc+Anim+Acc`],
                            Neu: [`${stem}+Neu+AnIn+Acc`],
                            Fem: isTwo
                                ? [`${stem}+Fem+AnIn+Acc`, `${stem}+Fem+Anim+Acc+Fac`]
                                : [`${stem}+Fem+Inan+Acc`, `${stem}+Fem+Anim+Acc`]
                        }[gender];
                    }
                    return [`${stem}+${isTwo && c !== 'Nom' ? 'MFN' : gender}+AnIn+${c}`];
                };

                html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Masc</th><th>Neut</th><th>Fem</th></tr></thead><tbody>';
                for (const c of cases) {
                    const forms = await Promise.all(['Msc', 'Neu', 'Fem'].map(async (gender) => {
                        const inputs = genderInputs(gender, c);
                        const options = { suppressSurfaceVariant: inputs.length > 1, requireSurfaceMatch: inputs.length > 1 };
                        return joinForms(await Promise.all(inputs.map(input => generateForm(input, options))));
                    }));
                    html += `<tr><td>${caseLabelHtml(c)}</td><td>${forms.join('</td><td>')}</td></tr>`;
                }
                html += '</tbody></table>';
            } else {
                html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Form</th></tr></thead><tbody>';

                const hasGenderTag = tags.some(t => ['Msc', 'Fem', 'Neu', 'MFN'].includes(t));
                const hasAnimacyTag = tags.some(t => ['Anim', 'Inan', 'AnIn'].includes(t));
                const defaultGenderTag = hasGenderTag ? '' : '+MFN';
                const defaultAnimacyTag = hasAnimacyTag ? '' : '+AnIn';

                for (const c of cases) {
                    const input = `${lemmaBase}${baseTags}${defaultGenderTag}${defaultAnimacyTag}+${c}`;
                    const form = await generateForm(input);
                    html += `<tr><td>${caseLabelHtml(c)}</td><td>${form}</td></tr>`;
                }

                html += '</tbody></table>';
            }


        } else if (pos === 'V') {
            // Verb Paradigm
            // varyTags: tags that vary across the paradigm and should be stripped from baseTags
            // This includes participle-specific tags (case, gender, animacy) so that clicking
            // on a participle form still generates the full verb paradigm correctly.
            const varyTags = ['Sg', 'Pl', 'Sg1', 'Sg2', 'Sg3', 'Pl1', 'Pl2', 'Pl3',
                              'Prs', 'Fut', 'Pst', 'Imp', 'Inf',
                              'Msc', 'Fem', 'Neu', 'MFN',
                              'PrsAct', 'PstAct', 'PrsPss', 'PstPss', 'Adv', 'Pass', 'Pres',
                              '1', '2', '3',
                              // Case tags (for participles)
                              'Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc',
                              // Animacy tags (for participles)
                              'Anim', 'Inan', 'AnIn',
                              // Short/predicative form tags (for participles)
                              'Pred', 'Short',
                              // Lexicalized marker and other special tags
                              'Lxc', 'Lxc-tentative', 'Leng'];
            const baseTagsList = tags.filter(t => !varyTags.includes(t));
            const baseTags = baseTagsList.length > 0 ? '+' + baseTagsList.join('+') : '';

            const aspect = tags.find(t => ['Impf', 'Perf'].includes(t)) || 'Impf';
            // Present/Future
            const tense = aspect === 'Perf' ? 'Fut' : 'Prs';
            const tenseLabel = aspect === 'Perf' ? 'Future' : 'Present';

            html += `<h4>${tenseLabel}</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Person</th><th>Singular</th><th>Plural</th></tr></thead><tbody>';

            const persons = [1, 2, 3];
            for (const p of persons) {
                const sgInput = `${lemma}${baseTags}+${tense}+Sg${p}`;
                const plInput = `${lemma}${baseTags}+${tense}+Pl${p}`;
                const [sgForm, plForm] = await Promise.all([generateVerbForm(sgInput), generateVerbForm(plInput)]);
                html += `<tr><td>${p}</td><td>${sgForm}</td><td>${plForm}</td></tr>`;
            }
            html += '</tbody></table>';

            // Past
            html += `<h4>Past</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Gender/Number</th><th>Form</th></tr></thead><tbody>';

            const pastInputs = [
                { label: 'Masc', input: `${lemma}${baseTags}+Pst+Msc+Sg` },
                { label: 'Fem', input: `${lemma}${baseTags}+Pst+Fem+Sg` },
                { label: 'Neut', input: `${lemma}${baseTags}+Pst+Neu+Sg` }
            ];

            for (const item of pastInputs) {
                const form = await generateVerbForm(item.input);
                html += `<tr><td>${item.label}</td><td>${form}</td></tr>`;
            }

            // Plural is the same for all genders in Past
            const plInput = `${lemma}${baseTags}+Pst+MFN+Pl`;
            const plForm = await generateVerbForm(plInput);
            html += `<tr><td>Plural</td><td>${plForm}</td></tr>`;

            html += '</tbody></table>';

            // Imperative
            html += `<h4>Imperative</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Number</th><th>Form</th></tr></thead><tbody>';
            const impSg = await generateVerbForm(`${lemma}${baseTags}+Imp+Sg2`);
            const impPl = await generateVerbForm(`${lemma}${baseTags}+Imp+Pl2`);
            html += `<tr><td>Sg (2nd)</td><td>${impSg}</td></tr>`;
            html += `<tr><td>Pl (2nd)</td><td>${impPl}</td></tr>`;
            html += '</tbody></table>';

            // Infinitive
            const inf = await generateVerbForm(`${lemma}${baseTags}+Inf`);
            html += `<p><strong>Infinitive:</strong> ${inf}</p>`;

            // Participles and Verbal Adverbs
            html += `<h4>Participles & Gerunds</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Type</th><th>Present</th><th>Past</th></tr></thead><tbody>';

            // Active Participle
            const prsActPartInput = `${lemma}${baseTags}+PrsAct+Msc+AnIn+Sg+Nom`;
            const pstActPartInput = `${lemma}${baseTags}+PstAct+Msc+AnIn+Sg+Nom`;
            const [prsActPart, pstActPart] = await Promise.all([generateVerbForm(prsActPartInput), generateVerbForm(pstActPartInput)]);
            html += `<tr><td>Active Participle</td><td>${prsActPart}</td><td>${pstActPart}</td></tr>`;

            // Passive Participle
            const prsPssPartInput = `${lemma}${baseTags}+PrsPss+Msc+AnIn+Sg+Nom`;
            const pstPssPartInput = `${lemma}${baseTags}+PstPss+Msc+AnIn+Sg+Nom`;
            const [prsPssPart, pstPssPart] = await Promise.all([generateVerbForm(prsPssPartInput), generateVerbForm(pstPssPartInput)]);
            html += `<tr><td>Passive Participle</td><td>${prsPssPart}</td><td>${pstPssPart}</td></tr>`;

            // Verbal Adverb
            const prsAdvInput = `${lemma}${baseTags}+PrsAct+Adv`;
            const pstAdvInput = `${lemma}${baseTags}+PstAct+Adv`;
            const [prsAdv, pstAdv] = await Promise.all([generateVerbForm(prsAdvInput), generateVerbForm(pstAdvInput)]);
            html += `<tr><td>Verbal Adverb</td><td>${prsAdv}</td><td>${pstAdv}</td></tr>`;

            html += '</tbody></table>';

        } else if (pos === 'Pron') {
            // Pronouns: regenerate each case for the reading's own tags (number, gender, ...).
            const tagsWithoutCase = tags.filter(t => !['Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc'].includes(t));
            html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Form</th></tr></thead><tbody>';
            for (const c of cases) {
                const form = await generateForm(`${lemma}+${tagsWithoutCase.join('+')}+${c}`);
                html += `<tr><td>${caseLabelHtml(c)}</td><td>${form}</td></tr>`;
            }
            html += '</tbody></table>';
        } else {
            return { html: "Paradigm generation not implemented for " + pos, hasPassive: false, matchFound: false };
        }

        return { html, hasPassive, matchFound };
    },
});

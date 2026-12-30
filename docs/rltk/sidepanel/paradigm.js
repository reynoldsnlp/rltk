'use strict';
// Paradigm tables (generateParadigm). Extends RussianToolsSidePanel (sidepanel.js).

// Generate requests made in the same task go to the offscreen document as one
// batch message. Resolves to the reply for one request: {success, data}.
let pendingParadigmRequests = [];
function requestParadigmForm(input, useStress) {
    return new Promise(resolve => {
        if (!pendingParadigmRequests.length) queueMicrotask(sendParadigmRequests);
        pendingParadigmRequests.push({ input, mode: useStress ? 'stress' : 'default', resolve });
    });
}
async function sendParadigmRequests() {
    const requests = pendingParadigmRequests;
    pendingParadigmRequests = [];
    let response;
    try {
        response = await chrome.runtime.sendMessage({
            action: 'generate',
            requests: requests.map(({ input, mode }) => ({ input, mode }))
        });
    } catch (e) {
        response = null;
    }
    requests.forEach((request, i) => {
        const forms = response?.success ? response.data[i] : null;
        request.resolve(forms ? { success: true, data: forms } : { success: false, data: [] });
    });
}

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
            const rows = await Promise.all(cases.map(async (c) => {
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
                return `<tr><td>${caseLabelHtml(c)}</td><td>${forms.join('</td><td>')}</td></tr>`;
            }));
            return rows.join('');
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
                const response = await requestParadigmForm(input, true);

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
                // Await the real response: the offscreen document answers every
                // generate once its models are loaded, however long that takes.
                const sendGenerateRequest = requestParadigmForm;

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
            let passiveInput;
            if (input.includes('+PrsAct')) {
                passiveInput = input.replace('+PrsAct', '+PrsAct+Pass');
            } else if (input.includes('+PstAct')) {
                passiveInput = input.replace('+PstAct', '+PstAct+Pass');
            } else if (input.includes('+PrsPss') || input.includes('+PstPss')) {
                return generateForm(input);
            } else {
                passiveInput = input + '+Pass';
            }

            let [activeHtml, passiveHtml] = await Promise.all([generateForm(input), generateForm(passiveInput)]);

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

            // A secondary singular form (Loc2 after Loc, Voc after Nom) is shown when it exists.
            const secondary = { Loc: ['Loc2', 'Locative', 'Used after в or на when expressing location.'], Nom: ['Voc', 'Vocative', "Used to call someone's name."] };
            const rows = await Promise.all(cases.map(async (c) => {
                const extra = secondary[c];
                let [sgForm, plForm, extraForm] = await Promise.all([
                    generateForm(`${lemma}${baseTags}+Sg+${c}`),
                    generateForm(`${lemma}${baseTags}+Pl+${c}`),
                    extra ? generateForm(`${lemma}${baseTags}+Sg+${extra[0]}`) : null
                ]);
                if (extra && !extraForm.includes('—') && !extraForm.includes('impossible')) {
                    sgForm += `<br><span class="secondary-form" title="${extra[2]}">(${extra[1]} = ${extraForm})</span>`;
                }
                return `<tr><td>${caseLabelHtml(c)}</td><td>${sgForm}</td><td>${plForm}</td></tr>`;
            }));
            html += rows.join('') + '</tbody></table>';

        } else if (pos === 'A' || pos === 'Adj' || pos === 'Det') {
            // Adjective Paradigm (and Determiners)
            const varyTags = ['Msc', 'Fem', 'Neu', 'MFN', 'Anim', 'Inan', 'AnIn', 'Sg', 'Pl', 'Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Loc2', 'Voc', 'Pred', 'Short', 'Cmp', 'Cmpar', 'Sup', 'Leng'];
            const baseTagsList = tags.filter(t => !varyTags.includes(t));

            const baseTags = baseTagsList.length > 0 ? '+' + baseTagsList.join('+') : '';

            html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Masc</th><th>Neut</th><th>Fem</th><th>Plural</th></tr></thead><tbody>';
            // Short forms (Pred) and the comparative, except for determiners.
            const shortInputs = pos === 'Det' ? [] : [
                `${lemma}${baseTags}+Msc+Sg+Pred`,
                `${lemma}${baseTags}+Neu+Sg+Pred`,
                `${lemma}${baseTags}+Fem+Sg+Pred`,
                `${lemma}${baseTags}+MFN+Pl+Pred`
            ];
            const [caseRows, shortForms, compForm] = await Promise.all([
                adjectiveCaseRows(`${lemma}${baseTags}`, { suppressSurfaceVariant: true, requireSurfaceMatch: true }),
                Promise.all(shortInputs.map(input => generateForm(input))),
                pos === 'Det' ? null : generateForm(`${lemma}${baseTags}+Cmpar+Pred`)
            ]);
            html += caseRows;
            if (shortForms.some(f => !f.includes('—'))) {
                html += `<tr><td>${caseLabelHtml('Short')}</td><td>${shortForms[0]}</td><td>${shortForms[1]}</td><td>${shortForms[2]}</td><td>${shortForms[3]}</td></tr>`;
            }
            if (compForm && !compForm.includes('—') && !compForm.includes('impossible')) {
                html += `<tr><td>Comparative</td><td colspan="4" style="text-align: center;">${compForm}</td></tr>`;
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
                const rows = await Promise.all(cases.map(async (c) => {
                    const forms = await Promise.all(['Msc', 'Neu', 'Fem'].map(async (gender) => {
                        const inputs = genderInputs(gender, c);
                        const options = { suppressSurfaceVariant: inputs.length > 1, requireSurfaceMatch: inputs.length > 1 };
                        return joinForms(await Promise.all(inputs.map(input => generateForm(input, options))));
                    }));
                    return `<tr><td>${caseLabelHtml(c)}</td><td>${forms.join('</td><td>')}</td></tr>`;
                }));
                html += rows.join('') + '</tbody></table>';
            } else {
                html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Form</th></tr></thead><tbody>';

                const hasGenderTag = tags.some(t => ['Msc', 'Fem', 'Neu', 'MFN'].includes(t));
                const hasAnimacyTag = tags.some(t => ['Anim', 'Inan', 'AnIn'].includes(t));
                const defaultGenderTag = hasGenderTag ? '' : '+MFN';
                const defaultAnimacyTag = hasAnimacyTag ? '' : '+AnIn';

                const forms = await Promise.all(cases.map(c =>
                    generateForm(`${lemmaBase}${baseTags}${defaultGenderTag}${defaultAnimacyTag}+${c}`)));
                cases.forEach((c, i) => {
                    html += `<tr><td>${caseLabelHtml(c)}</td><td>${forms[i]}</td></tr>`;
                });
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

            // Every form at once, so their generate requests share a batch.
            const stem = `${lemma}${baseTags}`;
            const inputs = {
                sg1: `+${tense}+Sg1`, sg2: `+${tense}+Sg2`, sg3: `+${tense}+Sg3`,
                pl1: `+${tense}+Pl1`, pl2: `+${tense}+Pl2`, pl3: `+${tense}+Pl3`,
                pstMsc: '+Pst+Msc+Sg', pstFem: '+Pst+Fem+Sg', pstNeu: '+Pst+Neu+Sg', pstPl: '+Pst+MFN+Pl',
                impSg: '+Imp+Sg2', impPl: '+Imp+Pl2', inf: '+Inf',
                prsAct: '+PrsAct+Msc+AnIn+Sg+Nom', pstAct: '+PstAct+Msc+AnIn+Sg+Nom',
                prsPss: '+PrsPss+Msc+AnIn+Sg+Nom', pstPss: '+PstPss+Msc+AnIn+Sg+Nom',
                prsAdv: '+PrsAct+Adv', pstAdv: '+PstAct+Adv'
            };
            const keys = Object.keys(inputs);
            const results = await Promise.all(keys.map(key => generateVerbForm(stem + inputs[key])));
            const f = Object.fromEntries(keys.map((key, i) => [key, results[i]]));

            html += `<h4>${tenseLabel}</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Person</th><th>Singular</th><th>Plural</th></tr></thead><tbody>';
            for (const p of [1, 2, 3]) {
                html += `<tr><td>${p}</td><td>${f[`sg${p}`]}</td><td>${f[`pl${p}`]}</td></tr>`;
            }
            html += '</tbody></table>';

            // Past (the plural is the same for all genders)
            html += `<h4>Past</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Gender/Number</th><th>Form</th></tr></thead><tbody>';
            html += `<tr><td>Masc</td><td>${f.pstMsc}</td></tr>`;
            html += `<tr><td>Fem</td><td>${f.pstFem}</td></tr>`;
            html += `<tr><td>Neut</td><td>${f.pstNeu}</td></tr>`;
            html += `<tr><td>Plural</td><td>${f.pstPl}</td></tr>`;
            html += '</tbody></table>';

            html += `<h4>Imperative</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Number</th><th>Form</th></tr></thead><tbody>';
            html += `<tr><td>Sg (2nd)</td><td>${f.impSg}</td></tr>`;
            html += `<tr><td>Pl (2nd)</td><td>${f.impPl}</td></tr>`;
            html += '</tbody></table>';

            html += `<p><strong>Infinitive:</strong> ${f.inf}</p>`;

            html += `<h4>Participles & Gerunds</h4>`;
            html += '<table class="paradigm-table"><thead><tr><th>Type</th><th>Present</th><th>Past</th></tr></thead><tbody>';
            html += `<tr><td>Active Participle</td><td>${f.prsAct}</td><td>${f.pstAct}</td></tr>`;
            html += `<tr><td>Passive Participle</td><td>${f.prsPss}</td><td>${f.pstPss}</td></tr>`;
            html += `<tr><td>Verbal Adverb</td><td>${f.prsAdv}</td><td>${f.pstAdv}</td></tr>`;
            html += '</tbody></table>';

        } else if (pos === 'Pron') {
            // Pronouns: regenerate each case for the reading's own tags (number, gender, ...).
            const tagsWithoutCase = tags.filter(t => !['Nom', 'Gen', 'Dat', 'Acc', 'Ins', 'Loc', 'Voc'].includes(t));
            html += '<table class="paradigm-table"><thead><tr><th>Case</th><th>Form</th></tr></thead><tbody>';
            const forms = await Promise.all(cases.map(c => generateForm(`${lemma}+${tagsWithoutCase.join('+')}+${c}`)));
            cases.forEach((c, i) => {
                html += `<tr><td>${caseLabelHtml(c)}</td><td>${forms[i]}</td></tr>`;
            });
            html += '</tbody></table>';
        } else {
            return { html: "Paradigm generation not implemented for " + pos, hasPassive: false, matchFound: false };
        }

        return { html, hasPassive, matchFound };
    },
});

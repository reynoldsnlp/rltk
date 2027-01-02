/**
 * Phonetics Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Phonetics activities.
 * It includes:
 * 1. Filter functions to identify words suitable for phonetic exercises (based on POS tags).
 * 2. Helper functions to generate phonetic transcriptions and distractors (incorrect stress placements).
 * 3. Enhancement functions for activities like "Find the Stress" and "Phonetic Transcription".
 */

(function() {
    'use strict';

    // POS Regex from Java implementation
    const posRegex = /^(N|A|V|Pron|Det|Num|Num\+Ord|Abbr|Adv.*|CC|CS|Interj|Paren|Pcle|Po|Pr)$/;

    // The first reading that matches the POS pattern
    function getPhoneticReading(cohort) {
        return (cohort.rs || []).find(r => r.ts && r.ts.some(tag => posRegex.test(tag)));
    }

    // Phonetics filter function
    window.FilterFuncs.phonetics = function(cohort) {
        return !!getPhoneticReading(cohort);
    };

    // Helper to get phonetics
    async function getPhonetics(lemma, tags) {
        const input = `${lemma}+${tags.join('+')}`;
        // 1. Get stressed form
        const stressedForms = await window.generateForms(input, 'stress');
        let searchWord = lemma;
        if (stressedForms && stressedForms.length > 0) {
            searchWord = stressedForms[0];
        }

        // 2. Get phonetic transcription
        const phonetics = await window.generateForms(searchWord, 'g2p');
        if (phonetics && phonetics.length > 0) return phonetics[0];
        return null;
    }

    // Helper to generate phonetic distractors
    async function generatePhoneticDistractors(surfaceForm) {
        const vowels = ['а', 'е', 'ё', 'и', 'о', 'у', 'ы', 'э', 'ю', 'я', 'А', 'Е', 'Ё', 'И', 'О', 'У', 'Ы', 'Э', 'Ю', 'Я'];
        const stressMark = '\u0301';

        // Clean existing stress if any
        const cleanForm = surfaceForm.replace(new RegExp(stressMark, 'g'), '');

        // Handle 'ё' logic: if present, replace with 'е' to allow moving stress
        const baseForm = cleanForm.replace(/ё/g, 'е').replace(/Ё/g, 'Е');

        const stressDistractors = new Set();
        let vowelFound = false;

        for (let i = 0; i < baseForm.length; i++) {
            if (vowels.includes(baseForm[i])) {
                vowelFound = true;
                if (cleanForm[i] === 'ё' || cleanForm[i] === 'Ё') {
                    // 'ё' is always stressed, so this is a valid form (but maybe not a distractor if it's the only one)
                    stressDistractors.add(cleanForm);
                } else {
                    const d = baseForm.substring(0, i + 1) + stressMark + baseForm.substring(i + 1);
                    stressDistractors.add(d);
                }
            }
        }

        if (!vowelFound) return [];

        // Convert stress distractors to phonetics
        const phonetics = await Promise.all([...stressDistractors].map(d => window.generateForms(d, 'g2p')));
        return phonetics.filter(p => p && p.length > 0).map(p => p[0]);
    }

    // Phonetics enhancement functions
    window.EnhanceFuncs["phonetics-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-phonetic`;
        span.textContent = originalText; // Placeholder

        (async () => {
            const reading = getPhoneticReading(cohort);
            if (!reading) return;
            const phonetic = await getPhonetics(reading.l, reading.ts);
            if (phonetic) {
                window.RLTKUtils.setMarkedText(span, phonetic);
            }
        })();
        return span;
    };

    window.EnhanceFuncs["phonetics-click"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-phonetic-hover`;
        span.textContent = originalText;

        // Pre-fetch phonetic
        let phonetic = null;
        (async () => {
            const reading = getPhoneticReading(cohort);
            if (reading) {
                phonetic = await getPhonetics(reading.l, reading.ts);
            }
        })();

        span.addEventListener('mouseenter', function() {
            if (phonetic) {
                window.RLTKUtils.setMarkedText(this, phonetic);
                this.classList.add('ʁ-phonetic');
            }
        });

        span.addEventListener('mouseleave', function() {
            window.RLTKUtils.setMarkedText(this, originalText);
            this.classList.remove('ʁ-phonetic');
        });

        return span;
    };

    // Options: the transcription, then transcriptions with the stress moved
    window.McOptionFuncs.phonetics = async function(originalText, cohort) {
        const reading = getPhoneticReading(cohort);
        const correctPhonetic = reading && await getPhonetics(reading.l, reading.ts);
        return correctPhonetic ? [correctPhonetic, ...await generatePhoneticDistractors(originalText)] : [];
    };

    window.EnhanceFuncs["phonetics-mc"] = function(originalText, cohort, cohortIndex, isCorrect, options) {
        return window.RLTKUtils.mcItem('ʁ-phonetic-mc', originalText, cohortIndex,
            options || window.McOptionFuncs.phonetics(originalText, cohort), { showCorrect: true, hint: originalText });
    };
})();

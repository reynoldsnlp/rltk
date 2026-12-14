/**
 * Noun Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Noun activities.
 * It includes:
 * 1. Filter functions to identify nouns in the text.
 * 2. Sub-filter functions for specific noun properties (Singular, Plural).
 * 3. Enhancement functions for different activity types:
 *    - Color: Highlights nouns.
 *    - Click: Interactive click-to-identify.
 *    - Multiple Choice (MC): Replaces nouns with a dropdown of options.
 *    - Cloze: Replaces nouns with a text input field.
 */

(function() {
    'use strict';

    /**
     * Filter function to identify Nouns.
     * Checks if the cohort has a Noun reading and NO readings for other major parts of speech.
     */
    window.FilterFuncs.nouns = function(cohort) {
        if (!cohort.rs || cohort.rs.length === 0) {
            return false;
        }

        // Equivalent to the old HFSTRusNounEnhancer logic:
        // Must have a noun reading (+N+) and must NOT have readings for other major POS.
        const hasNounReading = cohort.rs.some(r => r.ts && r.ts.includes('N'));

        // Exclude if any reading has one of these tags:
        // V, A, Det, Pron, Pcle, Adv, Interj, CC, CS, Pred
        const excludedTags = ['V', 'A', 'Det', 'Pron', 'Pcle', 'Adv', 'Interj', 'CC', 'CS', 'Pred'];
        const hasExcludedReading = cohort.rs.some(r => r.ts && r.ts.some(tag => excludedTags.includes(tag)));

        const allowAmbiguity = window.RLTKAnalysisContext && window.RLTKAnalysisContext.cg3Failed;
        if (allowAmbiguity) {
            return hasNounReading;
        }

        return hasNounReading && !hasExcludedReading;
    };

    // Sub-filters for singular and plural
    window.SubFilterFuncs["Sg"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Sg'));
    };

    window.SubFilterFuncs["Pl"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Pl'));
    };


    // Noun enhancement functions
    window.EnhanceFuncs["nouns-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-noun`;
        span.style.backgroundColor = 'rgba(0, 255, 0, 0.3)';
        span.textContent = originalText;
        const nounReadings = cohort.rs.filter(reading => reading.ts && reading.ts.includes('N'));
        span.setAttribute('data-readings', JSON.stringify(nounReadings));
        return span;
    };

    window.EnhanceFuncs["nouns-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ${isCorrect ? 'ʁ-click-green' : 'ʁ-click-red'}`;
        span.textContent = originalText;
        span.style.cursor = 'pointer';

        span.addEventListener('click', function(e) {
            e.stopPropagation();
            e.preventDefault();
            this.classList.toggle('clicked');
        });

        return span;
    };

    window.EnhanceFuncs["nouns-mc"] = function(originalText, cohort, cohortIndex) {
        const reading = cohort.rs.find(r => r.ts && r.ts.includes('N'));
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.mcItem('ʁ-noun-mc', originalText, cohortIndex,
            generateDistractors(reading.l, reading.ts, originalText));
    };

    window.EnhanceFuncs["nouns-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = cohort.rs.find(r => r.ts && r.ts.includes('N'));
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-noun-cloze', originalText, cohortIndex, reading.l);
    };

    // Gen2/Loc2 come before Gen/Loc so they are found first.
    const CASES = ['Gen2', 'Loc2', 'Nom', 'Acc', 'Gen', 'Loc', 'Dat', 'Ins', 'Voc'];

    // Distractors: the same noun in the other cases, keeping its number.
    function generateDistractors(baseForm, tags, correctForm) {
        const tagsString = tags.join('+');
        const currentCase = CASES.find(tag => tagsString.includes(tag));
        const number = tagsString.includes('Sg') ? 'Sg' : 'Pl';
        const otherTags = tags.filter(t => t !== currentCase && t !== 'Sg' && t !== 'Pl').join('+');
        const inputs = currentCase ? CASES.filter(c => c !== currentCase)
            .map(c => `${baseForm}+${otherTags}+${number}+${c}`) : [];
        return window.RLTKUtils.collectDistractors(correctForm, inputs);
    }
})();

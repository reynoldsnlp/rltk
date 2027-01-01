/**
 * Noun Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Noun activities.
 * It includes:
 * 1. Filter functions to identify nouns in the text.
 * 2. Sub-filters (Sg, Pl) are the shared tag filters in utils/misc.js.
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
    // Equivalent to the old HFSTRusNounEnhancer logic:
    // Must have a noun reading (+N+) and must NOT have readings for other major POS.
    const EXCLUDED_TAGS = ['V', 'A', 'Det', 'Pron', 'Pcle', 'Adv', 'Interj', 'CC', 'CS', 'Pred'];

    function getNounReading(cohort) {
        return window.RLTKUtils.findTargetReading(cohort, r => r.ts.includes('N'), EXCLUDED_TAGS);
    }

    window.FilterFuncs.nouns = function(cohort) {
        return !!getNounReading(cohort);
    };


    // Noun enhancement functions
    window.EnhanceFuncs["nouns-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-noun`;
        span.textContent = originalText;
        if (window.RLTKAnalysisContext?.devMode) {
            const nounReadings = cohort.rs.filter(reading => reading.ts && reading.ts.includes('N'));
            span.setAttribute('data-readings', JSON.stringify(nounReadings));
        }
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

    window.McOptionFuncs.nouns = function(originalText, cohort) {
        const reading = getNounReading(cohort);
        return reading && reading.l ? generateDistractors(reading.l, reading.ts, originalText) : [];
    };

    window.EnhanceFuncs["nouns-mc"] = function(originalText, cohort, cohortIndex, isCorrect, options) {
        return window.RLTKUtils.mcItem('ʁ-noun-mc', originalText, cohortIndex,
            options || window.McOptionFuncs.nouns(originalText, cohort), { hint: getNounReading(cohort)?.l });
    };

    window.EnhanceFuncs["nouns-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getNounReading(cohort);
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

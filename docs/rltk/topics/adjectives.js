/**
 * Adjective Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Adjective activities.
 * It includes:
 * 1. Filter functions to identify adjectives in the text.
 * 2. Enhancement functions for different activity types:
 *    - Color: Highlights adjectives.
 *    - Click: Interactive click-to-identify.
 *    - Multiple Choice (MC): Replaces adjectives with a dropdown of options.
 *    - Cloze: Replaces adjectives with a text input field.
 */

(function() {
    'use strict';

    /**
     * Filter function to identify Adjectives.
     * Checks if the cohort has an Adjective reading and NO readings for Predicatives.
     */
    window.FilterFuncs.adjectives = function(cohort) {
        if (!cohort.rs || cohort.rs.length === 0) {
            return false;
        }

        const hasAdjectiveReading = cohort.rs.some(r => r.ts && r.ts.includes('A'));

        // Exclude if any reading has Pred
        const excludedTags = ['Pred'];
        const hasExcludedReading = cohort.rs.some(r => r.ts && r.ts.some(tag => excludedTags.includes(tag)));

        return hasAdjectiveReading && !hasExcludedReading;
    };

    // Adjective enhancement functions
    window.EnhanceFuncs["adjectives-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-adjective`;
        span.style.backgroundColor = 'rgba(0, 255, 0, 0.3)';
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["adjectives-click"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        const isAdjective = window.FilterFuncs.adjectives(cohort);

        span.className = `ʁ ʁ${cohortIndex} ${isAdjective ? 'ʁ-click-green' : 'ʁ-click-red'}`;
        span.textContent = originalText;
        span.style.cursor = 'pointer';

        span.addEventListener('click', function(e) {
            e.stopPropagation();
            e.preventDefault();
            this.classList.toggle('clicked');
        });

        return span;
    };

    window.EnhanceFuncs["adjectives-mc"] = function(originalText, cohort, cohortIndex) {
        const reading = cohort.rs.find(r => r.ts && r.ts.includes('A'));
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.mcItem('ʁ-adjective-mc', originalText, cohortIndex,
            generateDistractors(reading.l, reading.ts, originalText));
    };

    window.EnhanceFuncs["adjectives-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = cohort.rs.find(r => r.ts && r.ts.includes('A'));
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-adjective-cloze', originalText, cohortIndex, reading.l);
    };

    const CASES = ['Nom', 'Acc', 'Gen', 'Loc', 'Dat', 'Ins'];

    // Distractors: the same adjective in the other cases.
    function generateDistractors(baseForm, tags, correctForm) {
        const tagsString = tags.join('+');
        const currentCase = CASES.find(tag => tagsString.includes(tag));
        const inputs = currentCase ? CASES.filter(c => c !== currentCase)
            .map(c => `${baseForm}+${tagsString.replace(currentCase, c)}`) : [];
        return window.RLTKUtils.collectDistractors(correctForm, inputs);
    }
})();

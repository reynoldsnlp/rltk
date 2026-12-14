/**
 * Prepositions Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Preposition activities.
 * It includes:
 * 1. A list of common prepositions for distractor generation.
 * 2. Filter functions to identify prepositions (Pr tag).
 * 3. Enhancement functions for activities like highlighting, clicking, and multiple choice.
 */

(function() {
    'use strict';

    const COMMON_PREPOSITIONS = [
        'в', 'на', 'с', 'к', 'по', 'из', 'у', 'о', 'за', 'от',
        'для', 'до', 'без', 'над', 'под', 'при', 'про', 'через'
    ];

    // Preposition filter function
    window.FilterFuncs.prepositions = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('Pr')) return true;
        }
        return false;
    };

    // Preposition enhancement functions
    window.EnhanceFuncs["prepositions-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-preposition`;
        span.style.backgroundColor = 'rgba(255, 192, 203, 0.3)'; // Pinkish
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["prepositions-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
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

    window.EnhanceFuncs["prepositions-mc"] = function(originalText, cohort, cohortIndex) {
        // Distractors: three other common prepositions
        const U = window.RLTKUtils;
        const normOriginal = U.removeAccents(originalText).toLowerCase();
        const distractors = U.shuffle(COMMON_PREPOSITIONS.filter(p => U.removeAccents(p).toLowerCase() !== normOriginal))
            .slice(0, 3);
        return U.mcItem('ʁ-preposition-mc', originalText, cohortIndex,
            U.collectDistractors(originalText, distractors.map(d => [d])));
    };

    window.EnhanceFuncs["prepositions-cloze"] = function(originalText, cohort, cohortIndex) {
        return window.RLTKUtils.clozeItem('ʁ-preposition-cloze', originalText, cohortIndex);
    };
})();

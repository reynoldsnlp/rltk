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

    // Variant spellings of a preposition (со = с), so that a variant of the
    // answer is never offered as a distractor.
    const VARIANTS = {
        'во': 'в', 'со': 'с', 'ко': 'к', 'об': 'о', 'обо': 'о', 'изо': 'из', 'ото': 'от',
        'безо': 'без', 'надо': 'над', 'подо': 'под'
    };

    // Distractors: three other common prepositions
    window.McOptionFuncs.prepositions = function(originalText) {
        const U = window.RLTKUtils;
        const base = p => {
            const norm = U.removeAccents(p).toLowerCase();
            return VARIANTS[norm] || norm;
        };
        const answer = base(originalText);
        const distractors = U.shuffle(COMMON_PREPOSITIONS.filter(p => base(p) !== answer))
            .slice(0, 3);
        return U.collectDistractors(originalText, distractors.map(d => [d]));
    };

    window.EnhanceFuncs["prepositions-mc"] = function(originalText, cohort, cohortIndex, isCorrect, options) {
        return window.RLTKUtils.mcItem('ʁ-preposition-mc', originalText, cohortIndex,
            options || window.McOptionFuncs.prepositions(originalText, cohort));
    };

    window.EnhanceFuncs["prepositions-cloze"] = function(originalText, cohort, cohortIndex) {
        return window.RLTKUtils.clozeItem('ʁ-preposition-cloze', originalText, cohortIndex);
    };
})();

/**
 * Gerund Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Gerund (Verbal Adverb) activities.
 * It includes:
 * 1. Filter functions to identify gerunds (Adv + PrsAct/PstAct).
 * 2. Sub-filters (PrsAct, PstAct) are the shared tag filters in utils/misc.js.
 * 3. Enhancement functions for activities like highlighting and identification.
 */

(function() {
    'use strict';

    // Gerund filter function
    window.FilterFuncs.gerunds = function(cohort) {
        if (!cohort.rs || cohort.rs.length === 0) {
            return false;
        }

        // Equivalent to HFSTRusGerundEnhancer logic:
        // Must have Adv reading AND (PrsAct OR PstAct)
        const hasGerundReading = cohort.rs.some(r =>
            r.ts &&
            r.ts.includes('Adv') &&
            (r.ts.includes('PrsAct') || r.ts.includes('PstAct'))
        );

        // Exclude if any reading has one of these tags:
        // +N+, A+, Det, Pron, Pcle, Interj, CC, CS, Pred
        const excludedTags = ['N', 'A', 'Det', 'Pron', 'Pcle', 'Interj', 'CC', 'CS', 'Pred'];
        const hasExcludedReading = cohort.rs.some(r => r.ts && r.ts.some(tag => excludedTags.includes(tag)));

        return hasGerundReading && !hasExcludedReading;
    };

    // Enhancement functions
    window.EnhanceFuncs["gerunds-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-gerund`;
        span.style.backgroundColor = 'rgba(255, 165, 0, 0.3)';
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["gerunds-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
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

    function getGerundReading(cohort) {
        return cohort.rs.find(r => r.ts && r.ts.includes('Adv') && (r.ts.includes('PrsAct') || r.ts.includes('PstAct')));
    }

    window.EnhanceFuncs["gerunds-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getGerundReading(cohort);
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-gerund-cloze', originalText, cohortIndex, reading.l);
    };

})();

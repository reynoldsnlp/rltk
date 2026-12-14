/**
 * Gerund Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Gerund (Verbal Adverb) activities.
 * It includes:
 * 1. Filter functions to identify gerunds (Adv + PrsAct/PstAct).
 * 2. Sub-filter functions for Present and Past Active gerunds.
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

    // Sub-filters
    window.SubFilterFuncs["PrsAct"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('PrsAct'));
    };

    window.SubFilterFuncs["PstAct"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('PstAct'));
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

    window.EnhanceFuncs["gerunds-mc"] = function(originalText, cohort, cohortIndex) {
        const reading = getGerundReading(cohort);
        if (!reading || !reading.l) return document.createTextNode(originalText);
        // Distractors: the gerund of the other tense, keeping the aspect.
        const aspect = ['Impf', 'Perf'].find(t => reading.ts.join('+').includes(t));
        const baseTags = aspect ? `V+Adv+${aspect}` : 'V+Adv';
        const options = window.RLTKUtils.collectDistractors(originalText,
            ['PrsAct', 'PstAct'].map(t => `${reading.l}+${baseTags}+${t}`));
        return window.RLTKUtils.mcItem('ʁ-gerund-mc', originalText, cohortIndex, options);
    };

    window.EnhanceFuncs["gerunds-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getGerundReading(cohort);
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-gerund-cloze', originalText, cohortIndex, reading.l);
    };

})();

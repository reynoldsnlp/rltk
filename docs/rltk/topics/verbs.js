/**
 * Verb Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Verb activities.
 * It includes:
 * 1. Filter functions to identify verbs in the text.
 * 2. Sub-filters (Impf, Perf) are the shared tag filters in utils/misc.js.
 * 3. Enhancement functions for different activity types:
 *    - Color: Highlights verbs.
 *    - Click: Interactive click-to-identify.
 *    - Multiple Choice (MC): Replaces verbs with a dropdown of options.
 *    - Cloze: Replaces verbs with a text input field.
 */

(function() {
    'use strict';

    /**
     * Filter function to identify Verbs.
     * Checks if the cohort has a Verb reading and NO readings for other major parts of speech
     * that might conflict (like Nouns or Participles).
     */
    // Equivalent to HFSTRusVerbEnhancer logic:
    // Must have a verb reading (V+) and no noun or participle readings.
    const EXCLUDED_TAGS = ['N', 'PstAct', 'PstPss', 'PrsAct', 'PrsPss'];

    function getVerbReading(cohort) {
        return window.RLTKUtils.findTargetReading(cohort, r => r.ts.includes('V'), EXCLUDED_TAGS);
    }

    window.FilterFuncs.verbs = function(cohort) {
        return !!getVerbReading(cohort);
    };

    // Verb enhancement functions
    window.EnhanceFuncs["verbs-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-verb`;
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["verbs-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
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

    window.McOptionFuncs.verbs = function(originalText, cohort) {
        const reading = getVerbReading(cohort);
        return reading && reading.l ? generateVerbDistractors(reading.l, reading.ts, originalText) : [];
    };

    window.EnhanceFuncs["verbs-mc"] = function(originalText, cohort, cohortIndex, isCorrect, options) {
        return window.RLTKUtils.mcItem('ʁ-verb-mc', originalText, cohortIndex,
            options || window.McOptionFuncs.verbs(originalText, cohort), { hint: getVerbReading(cohort)?.l });
    };

    window.EnhanceFuncs["verbs-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getVerbReading(cohort);
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-verb-cloze', originalText, cohortIndex, reading.l);
    };

    const PERSONS = ['Sg1', 'Sg2', 'Sg3', 'Pl1', 'Pl2', 'Pl3'];
    const PAST_AGREEMENT = [['Msc', 'Sg'], ['Fem', 'Sg'], ['Neu', 'Sg'], ['MFN', 'Pl']];

    // Distractors: the same verb in the other persons (or, in the past tense,
    // other genders/numbers), made by swapping only those tags in the reading's own tags.
    function generateVerbDistractors(baseForm, originalTags, correctForm) {
        const tags = originalTags.filter(t => !t.startsWith('<') && !t.startsWith('Err/'));
        const p = tags.findIndex(t => PERSONS.includes(t));
        const pst = tags.indexOf('Pst');
        let variants = [];
        if (p !== -1) {
            variants = PERSONS.map(pers => tags.with(p, pers));
        } else if (pst !== -1) {
            variants = PAST_AGREEMENT.map(agr => [...tags.slice(0, pst + 1), ...agr]);
        }
        return window.RLTKUtils.collectDistractors(correctForm, variants.map(v => `${baseForm}+${v.join('+')}`));
    }

})();

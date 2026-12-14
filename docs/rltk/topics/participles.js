/**
 * Participle Topic Logic for RLTK Extension
 *
 * This file defines the filtering and enhancement logic for Participle activities.
 * It includes:
 * 1. Loading a list of adjectives to exclude from participle identification.
 * 2. Filter functions to identify participles (V + PrsAct/PrsPss/PstAct/PstPss).
 * 3. Sub-filter functions for different participle types.
 * 4. Enhancement functions for activities like highlighting and identification.
 */

(function() {
    'use strict';

    let excludedAdjectives = new Set();
    (async () => {
        try {
            const response = await chrome.runtime.sendMessage({
                action: 'get_model_data',
                modelName: 'adjectivesToExcludeFromParticiples',
                key: 'all'
            });
            if (response.success && response.data) {
                response.data.forEach(adj => excludedAdjectives.add(adj));
            }
        } catch (e) {
            console.error("Failed to load excluded adjectives", e);
        }
    })();

    // Participle filter function
    window.FilterFuncs.participles = function(cohort) {
        if (!cohort.rs || cohort.rs.length === 0) {
            return false;
        }

        // Equivalent to HFSTRusParticipleEnhancer logic:
        // Must have V reading AND (PrsAct OR PrsPss OR PstAct OR PstPss)
        const hasParticipleReading = cohort.rs.some(r =>
            r.ts &&
            r.ts.includes('V') &&
            (r.ts.includes('PrsAct') || r.ts.includes('PrsPss') || r.ts.includes('PstAct') || r.ts.includes('PstPss'))
        );

        // Exclude if any reading has one of these tags:
        // +N+, Det, Pred, Adv
        // Note: A+ is NOT excluded.
        const excludedTags = ['N', 'Det', 'Pred', 'Adv'];
        const hasExcludedReading = cohort.rs.some(r => r.ts && r.ts.some(tag => excludedTags.includes(tag)));

        if (!hasParticipleReading || hasExcludedReading) {
            return false;
        }

        // Exclude if lemma is in excludedAdjectives
        const hasExcludedLemma = cohort.rs.some(r => r.l && excludedAdjectives.has(r.l));
        if (hasExcludedLemma) return false;

        // Ambiguity check
        if (isAmbiguous(cohort)) {
            return false;
        }

        return true;
    };

    function isAmbiguous(cohort) {
        // Collect all tags from all readings
        const allTags = new Set();
        cohort.rs.forEach(r => {
            if (r.ts) r.ts.forEach(t => allTags.add(t));
        });

        const hasSg = allTags.has('Sg');
        const hasPl = allTags.has('Pl');

        if (hasSg && hasPl) {
            return true;
        } else if (hasSg) {
            if (allTags.has('Gen') && allTags.has('Acc')) {
                return true;
            }
            return false;
        } else if (hasPl) {
            if (allTags.has('AnIn') && allTags.has('Acc')) {
                return true;
            } else if ((allTags.has('Gen') || (allTags.has('Acc') && allTags.has('Anim'))) && allTags.has('Loc')) {
                return true;
            }
            return false;
        } else {
            // If neither Sg nor Pl, assume ambiguous or invalid?
            // Java code returns true if neither Sg nor Pl found (else block).
            return true;
        }
    }

    // Sub-filters
    window.SubFilterFuncs["PrsAct"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('PrsAct'));
    };
    window.SubFilterFuncs["PrsPss"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('PrsPss'));
    };
    window.SubFilterFuncs["PstAct"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('PstAct'));
    };
    window.SubFilterFuncs["PstPss"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('PstPss'));
    };

    // Enhancement functions
    window.EnhanceFuncs["participles-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-participle`;
        span.style.backgroundColor = 'rgba(128, 0, 128, 0.3)';
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["participles-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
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

    const TYPES = ['PrsAct', 'PrsPss', 'PstAct', 'PstPss'];

    function getParticipleReading(cohort) {
        return cohort.rs.find(r => r.ts && r.ts.includes('V') && TYPES.some(t => r.ts.includes(t)));
    }

    window.EnhanceFuncs["participles-mc"] = function(originalText, cohort, cohortIndex) {
        const reading = getParticipleReading(cohort);
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.mcItem('ʁ-participle-mc', originalText, cohortIndex,
            generateParticipleDistractors(reading.l, reading.ts, originalText));
    };

    window.EnhanceFuncs["participles-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getParticipleReading(cohort);
        if (!reading || !reading.l) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-participle-cloze', originalText, cohortIndex, reading.l);
    };

    // Distractors: the other participles of the same verb. Swap only the
    // participle tag, keeping the reading's own tag order. Passive participles
    // only exist for transitive verbs.
    function generateParticipleDistractors(baseForm, originalTags, correctForm) {
        const tags = originalTags.filter(t => !t.startsWith('<') && !t.startsWith('Err/'));
        const typeIndex = tags.findIndex(t => TYPES.includes(t));
        const inputs = TYPES.map(type => tags.with(typeIndex, type)
            .map(t => (t === 'IV' && type.endsWith('Pss') ? 'TV' : t)).join('+'));
        return window.RLTKUtils.collectDistractors(correctForm, inputs.map(tagString => `${baseForm}+${tagString}`));
    }

})();

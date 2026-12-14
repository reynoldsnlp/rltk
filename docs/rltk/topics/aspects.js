/**
 * Verb Aspect Topic Logic for RLTK Extension
 *
 * This file defines the logic for Verb Aspect activities (Imperfective vs Perfective).
 * It includes:
 * 1. Initialization logic to load aspect pair maps (Impf <-> Perf).
 * 2. Filter functions to identify verbs with aspect pairs.
 * 3. Enhancement functions for activities like identifying aspect or swapping aspect pairs.
 */

(function() {
    'use strict';

    window.TopicInitFuncs = window.TopicInitFuncs || {};

    let impfToPerfMap = null;
    let perfToImpfMap = null;

    /**
     * Initializes the aspect topic by loading the aspect pair maps from the background script.
     */
    window.TopicInitFuncs["verb-aspect-pairs"] = async function() {
        if (impfToPerfMap && perfToImpfMap) return;

        try {
            const [impfData, perfData] = await Promise.all([
                chrome.runtime.sendMessage({ action: 'get_model_data', modelName: 'imperfectiveToPerfectiveVerbMap' }),
                chrome.runtime.sendMessage({ action: 'get_model_data', modelName: 'perfectiveToImperfectiveVerbMap' })
            ]);

            // Most keys are stressed, but analyzer lemmas are unstressed, so key by
            // the unstressed lemma. An exact unstressed key wins over a stressed
            // duplicate. Values keep their stress for display.
            const unstressKeys = map => {
                const out = {};
                for (const [k, v] of Object.entries(map)) {
                    const u = window.RLTKUtils.stripStress(k);
                    if (!(u in out) || k === u) out[u] = v;
                }
                return out;
            };
            if (impfData.success) impfToPerfMap = unstressKeys(impfData.data);
            if (perfData.success) perfToImpfMap = unstressKeys(perfData.data);

            console.log("Aspect maps loaded");
        } catch (e) {
            console.error("Failed to load aspect maps", e);
        }
    };

    /**
     * Helper to extract the verb reading from a cohort.
     */
    function getVerbReading(cohort) {
        if (!cohort.rs) return null;
        return cohort.rs.find(r =>
            r.ts &&
            r.ts.includes('V') &&
            (r.ts.includes('Impf') || r.ts.includes('Perf'))
        );
    }

    /**
     * Checks if a lemma has a known aspect pair.
     */
    function hasPair(lemma) {
        if (!lemma) return false;
        return (impfToPerfMap && impfToPerfMap[lemma]) || (perfToImpfMap && perfToImpfMap[lemma]);
    }

    // Verb aspect filters
    window.FilterFuncs["verb-aspect-pairs"] = function(cohort) {
        if (!cohort.rs || cohort.rs.length === 0) {
            return false;
        }

        const reading = getVerbReading(cohort);
        if (!reading) return false;

        // Exclude if any reading has one of these tags:
        // +N+, PstAct, PstPss, PrsAct, PrsPss
        const excludedTags = ['N', 'PstAct', 'PstPss', 'PrsAct', 'PrsPss'];
        const hasExcludedReading = cohort.rs.some(r => r.ts && r.ts.some(tag => excludedTags.includes(tag)));

        if (hasExcludedReading) return false;

        // Must have a pair in the maps
        return hasPair(reading.l);
    };

    // Aspect subfilters
    window.SubFilterFuncs["Impf"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Impf'));
    };

    window.SubFilterFuncs["Perf"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Perf'));
    };

    // Verb tense filters
    window.FilterFuncs["verb-tense"] = function(cohort) {
        if (!cohort.rs || cohort.rs.length === 0) {
            return false;
        }

        // Must have V reading AND (Pst OR Prs OR Fut)
        const hasVerbReading = cohort.rs.some(r =>
            r.ts &&
            r.ts.includes('V') &&
            (r.ts.includes('Pst') || r.ts.includes('Prs') || r.ts.includes('Fut'))
        );

        // Exclude if any reading has one of these tags:
        // +N+, PstAct, PstPss, PrsAct, PrsPss
        const excludedTags = ['N', 'PstAct', 'PstPss', 'PrsAct', 'PrsPss'];
        const hasExcludedReading = cohort.rs.some(r => r.ts && r.ts.some(tag => excludedTags.includes(tag)));

        return hasVerbReading && !hasExcludedReading;
    };

    // Tense subfilters
    window.SubFilterFuncs["Pst"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Pst'));
    };

    window.SubFilterFuncs["Prs"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Prs'));
    };

    window.SubFilterFuncs["Fut"] = function(cohort) {
        return cohort.rs.some(r => r.ts && r.ts.includes('Fut'));
    };

    // Enhancement functions for verb-aspect-pairs
    window.EnhanceFuncs["verb-aspect-pairs-color"] = function(originalText, cohort, cohortIndex) {
        const reading = getVerbReading(cohort);
        const isPerf = reading && reading.ts.includes('Perf');

        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-aspect`;
        // Different colors for Perf vs Impf
        if (isPerf) {
            span.style.backgroundColor = 'rgba(255, 165, 0, 0.3)'; // Orange-ish for Perfective
        } else {
            span.style.backgroundColor = 'rgba(0, 128, 128, 0.3)'; // Teal-ish for Imperfective
        }
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["verb-aspect-pairs-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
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

    window.EnhanceFuncs["verb-aspect-pairs-mc"] = function(originalText, cohort, cohortIndex) {
        const reading = getVerbReading(cohort);
        if (!reading) return document.createTextNode(originalText);
        const input = aspectPairInput(reading);
        return window.RLTKUtils.mcItem('ʁ-aspect-mc', originalText, cohortIndex,
            window.RLTKUtils.collectDistractors(originalText, input ? [input] : []));
    };

    window.EnhanceFuncs["verb-aspect-pairs-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getVerbReading(cohort);
        if (!reading) return document.createTextNode(originalText);
        // Hint: the aspect pair, imperfective first
        const lemma = reading.l;
        let pairHint = '';
        if (impfToPerfMap && impfToPerfMap[lemma]) {
            pairHint = `${lemma}/${impfToPerfMap[lemma]}`;
        } else if (perfToImpfMap && perfToImpfMap[lemma]) {
            pairHint = `${perfToImpfMap[lemma]}/${lemma}`;
        }
        return window.RLTKUtils.clozeItem('ʁ-aspect-cloze', originalText, cohortIndex, pairHint);
    };

    // Generator input for the same form of the verb's aspect partner
    // (Impf <-> Perf, and Prs <-> Fut), or null if it has none.
    function aspectPairInput(reading) {
        const isImpf = reading.ts.includes('Impf');
        const target = ((isImpf ? impfToPerfMap : perfToImpfMap) || {})[reading.l];
        if (!target) return null;
        const swap = isImpf ? { Impf: 'Perf', Prs: 'Fut' } : { Perf: 'Impf', Fut: 'Prs' };
        return `${window.RLTKUtils.stripStress(target)}+${reading.ts.map(t => swap[t] || t).join('+')}`;
    }

    // Enhancement functions for verb-tense
    window.EnhanceFuncs["verb-tense-color"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-tense`;
        span.style.backgroundColor = 'rgba(0, 0, 128, 0.3)';
        span.textContent = originalText;
        return span;
    };

    window.EnhanceFuncs["verb-tense-click"] = function(originalText, cohort, cohortIndex, isCorrect) {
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

    const TENSES = ['Prs', 'Pst', 'Fut'];

    function getTenseReading(cohort) {
        return cohort.rs && cohort.rs.find(r => r.ts && r.ts.includes('V') && TENSES.some(t => r.ts.includes(t)));
    }

    window.EnhanceFuncs["verb-tense-mc"] = function(originalText, cohort, cohortIndex) {
        const reading = getTenseReading(cohort);
        if (!reading) return document.createTextNode(originalText);
        return window.RLTKUtils.mcItem('ʁ-tense-mc', originalText, cohortIndex,
            generateTenseDistractors(reading, originalText));
    };

    window.EnhanceFuncs["verb-tense-cloze"] = function(originalText, cohort, cohortIndex) {
        const reading = getTenseReading(cohort);
        if (!reading) return document.createTextNode(originalText);
        return window.RLTKUtils.clozeItem('ʁ-tense-cloze', originalText, cohortIndex, reading.l);
    };

    // Distractors: the same verb in the other tenses. Past tense agrees in
    // gender/number, present/future in person/number, so swap the tense tag
    // and everything after it in the reading's own tags. A standalone "буду"
    // (быть, Fut) stays an item; its distractors are есть/был.
    function generateTenseDistractors(reading, originalText) {
        const tags = reading.ts.filter(t => !t.startsWith('<') && !t.startsWith('Err/'));
        const i = tags.findIndex(t => TENSES.includes(t));
        const base = tags.slice(0, i);
        const rest = tags.slice(i + 1);
        const person = rest.find(t => /^(Sg|Pl)[123]$/.test(t));
        const plural = rest.includes('Pl') || (person && person.startsWith('Pl'));
        const inputs = TENSES.filter(tense => tense !== tags[i]).map(tense => {
            const agreement = tense === 'Pst' ? (plural ? ['MFN', 'Pl'] : ['Msc', 'Sg']) : [person || (plural ? 'Pl3' : 'Sg3')];
            if (tense === 'Fut' && tags.includes('Impf') && reading.l !== 'быть') {
                // Imperfective future is analytic: "буду читать"
                return Promise.all([
                    window.generateForms(`быть+V+Impf+IV+Fut+${agreement[0]}`),
                    window.generateForms(`${reading.l}+${[...base, 'Inf'].join('+')}`)
                ]).then(([aux, inf]) => (aux && aux[0] && inf && inf[0] ? [`${aux[0]} ${inf[0]}`] : []));
            }
            return `${reading.l}+${[...base, tense, ...agreement].join('+')}`;
        });
        return window.RLTKUtils.collectDistractors(originalText, inputs);
    }

})();

/**
 * Miscellaneous Utilities for RLTK Extension
 *
 * This file provides a collection of helper functions used across different parts of the extension.
 * It includes:
 * 1. DOM manipulation helpers (event propagation, style generation).
 * 2. Exercise items shared by all topics: mcItem (multiple choice), clozeItem
 *    (fill in the blank), and collectDistractors (multiple-choice options).
 * 3. Text processing utilities (capitalization, stress marks, shuffling).
 */

(function() {
    'use strict';

    // Initialize RLTKUtils namespace
    if (!window.RLTKUtils) {
        window.RLTKUtils = {};
    }

    /**
     * Prevents click events from propagating to parent elements
     * Useful for form elements inside clickable containers
     */
    window.RLTKUtils.addStopPropagationListeners = function(element) {
        ['click', 'mousedown', 'mouseup', 'dblclick', 'contextmenu', 'auxclick'].forEach(eventType => {
            element.addEventListener(eventType, function(e) {
                e.stopPropagation();
                // Inside a link, using the item must not follow it (#131). The
                // dropdown opens and the input focuses on mousedown, so this is safe.
                if ((eventType === 'click' || eventType === 'auxclick') && element.closest('a')) e.preventDefault();
            });
        });
        if (element.tagName === 'SELECT') {
            // Before the dropdown opens (by mouse or keyboard)
            element.addEventListener('mousedown', () => window.RLTKUtils.fitSelectToScaledText(element));
            element.addEventListener('focus', () => window.RLTKUtils.fitSelectToScaledText(element));
        }
    };

    /**
     * Some sites (e.g. Scribd) render text at a huge font-size inside a layer
     * shrunk with a CSS transform. Native <select> dropdowns ignore transforms,
     * so they open at the huge size (#66). Give the select its on-screen font
     * size, and undo the ancestor scale on the select itself so it looks and
     * takes up space as before.
     */
    window.RLTKUtils.fitSelectToScaledText = function(select) {
        if (select.dataset.rltkScaleFitted) return;
        select.dataset.rltkScaleFitted = 'true';
        const width = select.offsetWidth;
        const scale = select.getBoundingClientRect().width / width;
        if (!(Math.abs(scale - 1) > 0.05)) return;
        const cs = getComputedStyle(select);
        Object.assign(select.style, {
            fontSize: `${parseFloat(cs.fontSize) * scale}px`,
            width: `${width * scale}px`,
            marginLeft: cs.marginLeft,
            marginRight: `${parseFloat(cs.marginRight) + width * (1 - scale)}px`,
            transform: `scale(${1 / scale})`,
            transformOrigin: '0 100%'
        });
    };

    /**
     * Whether `element`'s text is light, so the page shows it on a dark
     * background. Elements RLTK adds there get the class ʁ-dark (content.css).
     * Text color works even where the background is an image or gradient.
     */
    window.RLTKUtils.hasLightText = function(element) {
        const [r, g, b] = (getComputedStyle(element).color.match(/[\d.]+/g) || []).map(Number);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
    };

    /**
     * Whether `element`'s font puts a stress mark over a Cyrillic vowel. It
     * measures a few vowels with and without U+0301 at 40px: the width must
     * not change (else the browser drew the vowel in another font), and the
     * mark must rise above the vowel but not reach past its right edge. Some
     * common fonts fail (Courier New, Trebuchet MS, the macOS system font).
     * Results are cached per font. A web font that is still loading counts
     * as fitting, uncached, since the canvas would measure its fallback, and
     * so does an element no longer on the page, which has no computed font.
     */
    const markFits = new Map();
    window.RLTKUtils.stressMarkFits = function(element) {
        const s = getComputedStyle(element);
        if (!s.fontFamily) return true;
        const font = `${s.fontStyle} ${s.fontWeight} 40px ${s.fontFamily}`;
        if (!markFits.has(font)) {
            if (!document.fonts.check(font, 'о́')) return true;
            const ctx = document.createElement('canvas').getContext('2d');
            ctx.font = font;
            markFits.set(font, [...'аоуыяАОЫ'].every(vowel => {
                const plain = ctx.measureText(vowel);
                const marked = ctx.measureText(vowel + '́');
                return Math.abs(marked.width - plain.width) < 0.5
                    && marked.actualBoundingBoxRight - plain.actualBoundingBoxRight < 4
                    && marked.actualBoundingBoxAscent - plain.actualBoundingBoxAscent > 0.5;
            }));
        }
        return markFits.get(font);
    };

    /**
     * Sets `span`'s text. If the text has combining marks (stress, or in a
     * transcription) and the page's font can't place them, the span uses
     * --rltk-mark-font (content.css), which can. The whole word changes font,
     * never one letter. Call it with the original text too, to undo that.
     */
    window.RLTKUtils.setMarkedText = function(span, text) {
        span.textContent = text;
        const parent = span.parentElement;
        const fallback = /[̀-ͯ]/.test(text) && parent && !window.RLTKUtils.stressMarkFits(parent);
        span.style.fontFamily = fallback ? 'var(--rltk-mark-font)' : '';
    };

    /**
     * Creates a responsive width style for form elements based on text length
     * Uses 'ch' units for font-responsive sizing
     */
    window.RLTKUtils.getResponsiveWidth = function(text, extraChars = 6, minChars = 8) {
        return `${Math.max(text.length + extraChars, minChars)}ch`;
    };

    /**
     * Shared CSS styles for form elements
     */
    window.RLTKUtils.getBaseFormStyles = function(width, extraStyles = '') {
        return `
            background-color: var(--rltk-exercise);
            border: 1px solid var(--rltk-exercise-border);
            border-radius: 3px;
            padding: 2px 4px;
            font-family: inherit;
            font-size: inherit;
            width: ${width};
            ${extraStyles}
        `;
    };

    /**
     * Shuffles an array in place (Fisher-Yates) and returns it.
     */
    window.RLTKUtils.shuffle = function(array) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    };

    /**
     * Builds multiple-choice options: `correctText` first, then the first form
     * of each input (a generator string such as "дом+N+Msc+Inan+Sg+Gen", or
     * forms: an array or a promise of one) in the capitalization of
     * `correctText`. Requests run in parallel; failures, and forms equal to an
     * earlier option ignoring accents and case, are skipped.
     *
     * So that spelling can't give the answer away, options are shown without
     * stress marks, and with ё as е unless both the correct option and a
     * distractor have ё.
     */
    window.RLTKUtils.collectDistractors = async function(correctText, inputs) {
        const U = window.RLTKUtils;
        const capType = U.detectCapitalization(correctText);
        const results = await Promise.all(inputs.map(input =>
            Promise.resolve(typeof input === 'string' ? window.generateForms(input) : input).catch(() => null)));
        const options = [U.stripStress(correctText)];
        for (const forms of results) {
            const form = forms && forms[0] && U.stripStress(U.matchCapitalization(forms[0], capType));
            if (form && !options.some(o => U.removeAccents(o).toLowerCase() === U.removeAccents(form).toLowerCase())) {
                options.push(form);
            }
        }
        const hasYo = o => /[ёЁ]/.test(o);
        return hasYo(options[0]) && options.slice(1).some(hasYo) ? options : options.map(U.removeAccents);
    };

    // A colored <select> loses most of its native look, so draw one that reads
    // as a drop-down: a down arrow in the text color (which suits both
    // palettes) and a pointer cursor. Options may have stress marks, so menus
    // use a font that places them. Where the browser can, the open menu is
    // drawn in the page (base-select; content.css styles it) in that font too,
    // since a native menu uses the system font, which can't (on macOS).
    const SELECT_STYLES = `
        appearance: ${CSS.supports('appearance', 'base-select') ? 'base-select' : 'none'};
        font-family: var(--rltk-mark-font);
        cursor: pointer;
        color: inherit;
        padding-right: 1.5em;
        background-image: linear-gradient(45deg, transparent 50%, currentColor 50%),
            linear-gradient(135deg, currentColor 50%, transparent 50%);
        background-position: right 0.85em center, right 0.5em center;
        background-size: 0.35em 0.35em;
        background-repeat: no-repeat;
    `;

    /**
     * Creates the span for an exercise item that replaces token `text`.
     */
    function itemSpan(className, text, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-item ${className}`;
        span.dataset.originalText = text;
        return span;
    }

    /**
     * Replaces a finished item with `shown` (the answer) highlighted green.
     */
    function showSuccess(item, shown, text, cohortIndex) {
        const span = itemSpan('ʁ-correct', text, cohortIndex);
        span.style.backgroundColor = 'var(--rltk-right)';
        if (item.classList.contains('ʁ-dark')) span.classList.add('ʁ-dark');
        item.replaceWith(span);
        window.RLTKUtils.setMarkedText(span, shown);
    }

    /**
     * Options in order, without any that equal an earlier one ignoring case
     * (a transcription of "Он" and of "он" are the same answer).
     */
    window.RLTKUtils.uniqueOptions = function(list) {
        const seen = new Set();
        return list.filter(option => !seen.has(option.toLowerCase()) && seen.add(option.toLowerCase()));
    };

    /**
     * Multiple-choice item for token `text`: a span with class `className`
     * holding a <select>. `options` is an array, or a promise of one, with the
     * correct answer first; it is deduped (uniqueOptions) and shuffled. With
     * fewer than two options the span just shows `text`. Picking the correct option replaces
     * the span with a success span showing `text`, or the correct option if
     * `showCorrect` (when the option is not just the token, e.g. its stress).
     * The select's prompt is `placeholder`, or "? (hint)": the token when it
     * isn't the answer (its stress), or else its dictionary form.
     */
    window.RLTKUtils.mcItem = function(className, text, cohortIndex, options, { showCorrect = false, placeholder, hint } = {}) {
        const U = window.RLTKUtils;
        const container = itemSpan(className, text, cohortIndex);
        const select = document.createElement('select');
        const prompt = placeholder || (hint ? `? (${hint})` : '?');
        // Wide enough for the prompt and, unless a placeholder says what the
        // options are, for forms of the token.
        const width = `${Math.max(prompt.length + 5, placeholder ? 0 : text.length + 6, 8)}ch`;
        select.style.cssText = U.getBaseFormStyles(width, SELECT_STYLES);
        U.addStopPropagationListeners(select);
        select.add(new Option(prompt, ''));
        container.appendChild(select);

        let correct;
        Promise.resolve(options).then(list => {
            const unique = U.uniqueOptions(list || []);
            if (unique.length < 2) {
                container.textContent = text;
                return;
            }
            correct = unique[0];
            for (const value of U.shuffle(unique)) {
                const option = new Option(value, value);
                option.dataset.isCorrect = value === correct; // test hook: specs pick the right answer by it
                select.add(option);
            }
        }).catch(error => {
            console.error('Error building multiple-choice options:', error);
            container.textContent = text;
        });

        select.addEventListener('change', () => {
            if (!select.value) return;
            if (select.value === correct) {
                showSuccess(container, showCorrect ? correct : text, text, cohortIndex);
                return;
            }
            select.style.backgroundColor = 'var(--rltk-wrong)';
            setTimeout(() => {
                select.style.backgroundColor = 'var(--rltk-exercise)';
                select.selectedIndex = 0;
            }, 1000);
        });
        return container;
    };

    /**
     * Cloze item for token `text`: a span with class `className` holding an
     * optional "(hint)" prompt and an <input>. Answers match ignoring case,
     * stress marks and ё/е. Enter on a correct answer replaces the span with a
     * success span and focuses the next blank; Enter on a wrong one briefly
     * shows the answer.
     */
    window.RLTKUtils.clozeItem = function(className, text, cohortIndex, hint) {
        const U = window.RLTKUtils;
        const wrapper = itemSpan(className, text, cohortIndex);
        if (hint) {
            const prompt = document.createElement('span');
            prompt.textContent = `(${hint}) `;
            prompt.style.cssText = 'color: var(--rltk-hint-text); font-style: italic; font-size: 0.9em; margin-right: 2px;';
            wrapper.appendChild(prompt);
        }
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ʁ-cloze-input';
        input.style.cssText = U.getBaseFormStyles(U.getResponsiveWidth(text));
        input.placeholder = '?';
        U.addStopPropagationListeners(input);
        wrapper.appendChild(input);

        const normalize = s => U.removeAccents(s.trim()).toLowerCase();
        const check = () => !input.value.trim() ? '' : normalize(input.value) === normalize(text) ? 'correct' : 'incorrect';
        const colors = {
            '': ['var(--rltk-exercise)', 'var(--rltk-exercise-border)'],
            correct: ['var(--rltk-right)', 'var(--rltk-right-border)'],
            incorrect: ['var(--rltk-wrong)', 'var(--rltk-wrong-border)']
        };
        const setState = state => {
            input.dataset.state = state;
            [input.style.backgroundColor, input.style.borderColor] = colors[state];
        };

        input.addEventListener('input', () => setState(check()));
        input.addEventListener('focus', () => {
            if (!input.dataset.state) input.style.backgroundColor = 'var(--rltk-exercise-focus)';
        });
        input.addEventListener('blur', () => {
            if (!input.dataset.state) input.style.backgroundColor = colors[''][0];
        });
        input.addEventListener('keypress', e => {
            if (e.key !== 'Enter') return;
            const state = check();
            if (state === 'correct') {
                const blanks = [...document.querySelectorAll('.ʁ-cloze-input')];
                const next = blanks[blanks.indexOf(input) + 1];
                showSuccess(wrapper, text, text, cohortIndex);
                if (next) next.focus();
            } else if (state === 'incorrect') {
                const typed = input.value;
                input.value = text;
                setState('correct');
                input.disabled = true;
                setTimeout(() => {
                    input.value = typed;
                    setState('');
                    input.disabled = false;
                    input.focus();
                }, 1500);
            }
        });
        return wrapper;
    };

    /**
     * Detects the capitalization pattern of a string: 'all-caps', 'title-case'
     * or 'lower-case' for each hyphen-separated part, so "Тель-Авив" is
     * ['title-case', 'title-case']. A part with capitals inside it
     * ("ВКонтакте") is its own pattern: its case is copied letter by letter.
     * @param {string} text - The text to analyze
     * @returns {string[]} One pattern per part
     */
    window.RLTKUtils.detectCapitalization = function(text) {
        return (text || '').split('-').map(part => {
            // A one-letter capital ("В субботу") is title case, not all caps.
            if (part.length > 1 && part === part.toUpperCase() && part !== part.toLowerCase()) return 'all-caps';
            if (part && part[0] === part[0].toUpperCase() && part.slice(1) === part.slice(1).toLowerCase()) return 'title-case';
            return part.slice(1) === part.slice(1).toLowerCase() ? 'lower-case' : part;
        });
    };

    /**
     * Removes stress marks (acute and grave accents) from a string
     */
    /**
     * Adds to `cache` (a Map) the entries of the offscreen JSON model `modelName`
     * for those of `keys` it doesn't have yet. A key the model lacks is cached as
     * null, so it isn't asked for again.
     */
    window.RLTKUtils.loadModelEntries = async function(modelName, keys, cache) {
        const missing = [...new Set(keys)].filter(key => key && !cache.has(key));
        if (!missing.length) return;
        const response = await chrome.runtime.sendMessage({ action: 'get_model_data', modelName, keys: missing });
        if (!response?.success) throw new Error(response?.error || `Failed to load ${modelName}`);
        for (const key of missing) cache.set(key, response.data[key] ?? null);
    };

    /** Lemmas of all readings of `cohorts`. */
    window.RLTKUtils.cohortLemmas = function(cohorts) {
        return cohorts.flatMap(cohort => (cohort.rs || []).map(reading => reading.l));
    };

    window.RLTKUtils.stripStress = function(text) {
        return text ? text.replace(/[\u0300\u0301]/g, '') : text;
    };

    /**
     * Removes stress marks from a string and writes ё as е
     */
    window.RLTKUtils.removeAccents = function(text) {
        return text ? window.RLTKUtils.stripStress(text).replace(/ё/g, "е").replace(/Ё/g, "Е") : text;
    };

    /**
     * Return all Reading Tutor spans belonging to one word.
     *
     * A single word can be rendered across several spans when a site wraps each
     * character in its own element. Every fragment of a word shares the
     * ʁ<cohortIndex> class, so this returns the whole group for a given index.
     *
     * @param {number|string} cohortIndex - The cohort index identifying the word.
     * @returns {HTMLElement[]} The word's spans (empty if none found).
     */
    window.RLTKUtils.getReadingTutorWordSpans = function(cohortIndex) {
        if (cohortIndex === null || cohortIndex === undefined) return [];
        return Array.from(document.querySelectorAll(`.ʁ-reading-tutor.ʁ${cohortIndex}`));
    };

    /**
     * Each Reading Tutor span's cohort ({w, rs, removed}). Kept here rather than
     * in the DOM, where JSON attributes cost several MB on a long page; in dev
     * mode the spans also show them as data-readings and data-removed-readings.
     */
    window.RLTKUtils.spanCohorts = new WeakMap();

    /**
     * Applies a pattern from detectCapitalization to a string, part by part.
     * Parts beyond the pattern's last one take its last pattern.
     * @param {string} text - The text to modify
     * @param {string[]} pattern - The patterns of the parts
     * @returns {string} The modified text
     */
    window.RLTKUtils.matchCapitalization = function(text, pattern) {
        if (!text) return text;
        return text.split('-').map((part, i) => {
            switch (pattern[Math.min(i, pattern.length - 1)]) {
                case 'all-caps':
                    return part.toUpperCase();
                case 'title-case':
                    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
                case 'lower-case':
                    return part.toLowerCase();
                default: {
                    // Letter by letter; stress marks take no letter's place,
                    // and letters past the original's end (an ending) are lower case.
                    const original = pattern[Math.min(i, pattern.length - 1)];
                    let j = 0;
                    return [...part].map(ch => {
                        if (/[\u0300\u0301]/.test(ch)) return ch;
                        const model = original[j++];
                        return model && model !== model.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
                    }).join('');
                }
            }
        }).join('-');
    };

    /**
     * A topic's reading of `cohort`: the first reading that passes `isTarget`,
     * if no reading has a tag in `excludedTags`. When CG3 failed, the readings
     * were not disambiguated, so only the target reading itself must lack them.
     * Topic filters pass when there is one; enhancers build items from it.
     */
    window.RLTKUtils.findTargetReading = function(cohort, isTarget, excludedTags) {
        const readings = (cohort.rs || []).filter(r => r.ts);
        const excluded = r => r.ts.some(tag => excludedTags.includes(tag));
        if (window.RLTKAnalysisContext && window.RLTKAnalysisContext.cg3Failed) {
            return readings.find(r => isTarget(r) && !excluded(r));
        }
        return readings.some(excluded) ? undefined : readings.find(isTarget);
    };

    // Namespaces the topic files register their filters and enhancers in
    window.EnhanceFuncs = window.EnhanceFuncs || {};
    window.FilterFuncs = window.FilterFuncs || {};
    window.SubFilterFuncs = window.SubFilterFuncs || {};
    window.McOptionFuncs = window.McOptionFuncs || {};

    // Default filters "all"
    window.FilterFuncs.all = function(cohort) {
        return cohort && cohort.w !== undefined;
    };

    window.SubFilterFuncs.all = function(cohort) {
        return true;
    };
})();

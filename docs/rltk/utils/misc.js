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
            background-color: rgba(255, 255, 0, 0.3);
            border: 1px solid #ccc;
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
     * earlier option ignoring accents, are skipped.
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
            if (form && !options.some(o => U.removeAccents(o) === U.removeAccents(form))) {
                options.push(form);
            }
        }
        const hasYo = o => /[ёЁ]/.test(o);
        return hasYo(options[0]) && options.slice(1).some(hasYo) ? options : options.map(U.removeAccents);
    };

    /**
     * Creates the span for an exercise item that replaces token `text`.
     */
    function itemSpan(className, text, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ${className}`;
        span.dataset.originalText = text;
        return span;
    }

    /**
     * Replaces a finished item with `shown` (the answer) highlighted green.
     */
    function showSuccess(item, shown, text, cohortIndex) {
        const span = itemSpan('ʁ-correct', text, cohortIndex);
        span.textContent = shown;
        span.style.backgroundColor = 'rgba(0, 255, 0, 0.3)';
        item.replaceWith(span);
    }

    /**
     * Multiple-choice item for token `text`: a span with class `className`
     * holding a <select>. `options` is an array, or a promise of one, with the
     * correct answer first; it is deduped and shuffled. With fewer than two
     * options the span just shows `text`. Picking the correct option replaces
     * the span with a success span showing `text`, or the correct option if
     * `showCorrect` (when the option is not just the token, e.g. its stress).
     * `placeholder` is the select's prompt, and sizes it when given.
     */
    window.RLTKUtils.mcItem = function(className, text, cohortIndex, options, { showCorrect = false, placeholder } = {}) {
        const U = window.RLTKUtils;
        const container = itemSpan(className, text, cohortIndex);
        const select = document.createElement('select');
        const width = placeholder ? U.getResponsiveWidth(placeholder, 1) : U.getResponsiveWidth(text);
        select.style.cssText = U.getBaseFormStyles(width, 'margin-left: 1.2ch;');
        U.addStopPropagationListeners(select);
        select.add(new Option(placeholder || '?', ''));
        container.appendChild(select);

        let correct;
        Promise.resolve(options).then(list => {
            const unique = [...new Set(list)];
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
            select.style.backgroundColor = 'rgba(255, 0, 0, 0.3)';
            setTimeout(() => {
                select.style.backgroundColor = 'rgba(255, 255, 0, 0.3)';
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
            prompt.style.cssText = 'color: #666; font-style: italic; font-size: 0.9em; margin-right: 2px;';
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
            '': ['rgba(255, 255, 0, 0.3)', '#ccc'],
            correct: ['rgba(0, 255, 0, 0.3)', '#4CAF50'],
            incorrect: ['rgba(255, 0, 0, 0.3)', '#f44336']
        };
        const setState = state => {
            input.dataset.state = state;
            [input.style.backgroundColor, input.style.borderColor] = colors[state];
        };

        input.addEventListener('input', () => setState(check()));
        input.addEventListener('focus', () => {
            if (!input.dataset.state) input.style.backgroundColor = 'rgba(255, 255, 0, 0.5)';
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
     * Detects the capitalization pattern of a string
     * @param {string} text - The text to analyze
     * @returns {string} 'all-caps', 'title-case', or 'lower-case'
     */
    window.RLTKUtils.detectCapitalization = function(text) {
        if (!text) return 'lower-case';
        // A one-letter capital ("В субботу") is title case, not all caps.
        if (text.length > 1 && text === text.toUpperCase() && text !== text.toLowerCase()) return 'all-caps';
        if (text[0] === text[0].toUpperCase() && text.slice(1) === text.slice(1).toLowerCase()) return 'title-case';
        return 'lower-case';
    };

    /**
     * Removes stress marks (acute and grave accents) from a string
     */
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
     * Applies a capitalization pattern to a string
     * @param {string} text - The text to modify
     * @param {string} pattern - The pattern to apply ('all-caps', 'title-case', 'lower-case')
     * @returns {string} The modified text
     */
    window.RLTKUtils.matchCapitalization = function(text, pattern) {
        if (!text) return text;
        switch (pattern) {
            case 'all-caps':
                return text.toUpperCase();
            case 'title-case':
                return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
            case 'lower-case':
            default:
                return text.toLowerCase();
        }
    };

})();



(function() {
    'use strict';

    // Initialize EnhanceFuncs namespace if it doesn't exist
    if (!window.EnhanceFuncs) {
        window.EnhanceFuncs = {};
    }

    // Default span function - basic highlighting
    window.EnhanceFuncs.default = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex}`;
        span.textContent = originalText;
        return span;
    };
})();




(function() {
    'use strict';

    // =======================================================================
    // Initialize FilterFuncs and SubFilterFuncs namespaces
    // =======================================================================

    if (!window.FilterFuncs) {
        window.FilterFuncs = {};
    }
    if (!window.SubFilterFuncs) {
        window.SubFilterFuncs = {};
    }

    // =======================================================================
    // Default filters "all"
    // =======================================================================

    window.FilterFuncs.all = function(cohort) {
        return cohort && cohort.w !== undefined;
    };

    window.SubFilterFuncs.all = function(cohort) {
        return true;
    };

    // =======================================================================
    // Shared tag filters
    // =======================================================================

    window.SubFilterFuncs["Fem"] = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('Fem')) return true;
        }
    };

    window.SubFilterFuncs["Msc"] = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('Msc')) return true;
        }
    };

    window.SubFilterFuncs["Neu"] = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('Neu')) return true;
        }
    };

    window.SubFilterFuncs["MFN"] = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('MFN')) return true;
        }
    };

    // Shared number filters
    window.SubFilterFuncs["Sg"] = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('Sg')) return true;
        }
    };

    window.SubFilterFuncs["Pl"] = function(cohort) {
        for (const reading of cohort.rs) {
            if (reading.ts && reading.ts.includes('Pl')) return true;
        }
    };

})();

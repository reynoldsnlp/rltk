/**
 * Reading Tutor Topic Logic for RLTK Extension
 *
 * This file defines the logic for the "Reading Tutor" mode.
 * It includes:
 * 1. A broad filter that accepts most words.
 * 2. Enhancement logic that makes words clickable; the selected word's analysis is sent to the side panel.
 */

(function() {
    'use strict';

    let currentStressMode = 'none'; // 'none' | 'mark' | 'hover'

    /**
     * Scroll the minimum amount needed to make `el` fully visible, scrolling ONLY
     * within its own document's scroll container. Deliberately avoids
     * Element.scrollIntoView(), which also scrolls ancestor frames — on the
     * website the reading content is an iframe, and we must not scroll the
     * embedding page. A no-op when `el` is already visible or nothing can scroll.
     */
    function ensureSpanVisible(el) {
        const doc = el.ownerDocument;
        const view = doc.defaultView;
        let node = el.parentElement;
        let container = null;
        while (node && node !== doc.body && node !== doc.documentElement) {
            const oy = view.getComputedStyle(node).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) {
                container = node;
                break;
            }
            node = node.parentElement;
        }
        const er = el.getBoundingClientRect();
        if (container) {
            const cr = container.getBoundingClientRect();
            if (er.top < cr.top) container.scrollTop += er.top - cr.top;
            else if (er.bottom > cr.bottom) container.scrollTop += er.bottom - cr.bottom;
        } else {
            const se = doc.scrollingElement || doc.documentElement;
            const vh = view.innerHeight || doc.documentElement.clientHeight;
            if (er.top < 0) se.scrollTop += er.top;
            else if (er.bottom > vh) se.scrollTop += er.bottom - vh;
        }
    }

    /**
     * Resolve the stressed text to display in a span.
     *
     * When a word is split across multiple DOM nodes (e.g. sites that wrap each
     * character in its own element), each fragment is its own span but shares the
     * whole word's stressed `form`. Showing `form` in every fragment repeats the
     * whole word once per fragment, so return only this fragment's slice. Falls
     * back to the fragment's own text (no accent) rather than repeating the word
     * if the form can't be aligned to the token.
     */
    function stressDisplayForm(span, form, originalText) {
        const tokenText = span.dataset.tokenText;
        if (tokenText === undefined || tokenText === originalText) return form;
        const offset = parseInt(span.dataset.tokenOffset || '0', 10);
        const slice = window.rltkStress && window.rltkStress.sliceFormForFragment
            ? window.rltkStress.sliceFormForFragment(form, tokenText, offset, originalText)
            : null;
        return slice !== null ? slice : originalText;
    }

    function applyStressModeToSpan(span, mode) {
        if (span.__rltkStressEnter) {
            span.removeEventListener('mouseenter', span.__rltkStressEnter);
            span.__rltkStressEnter = null;
        }
        if (span.__rltkStressLeave) {
            span.removeEventListener('mouseleave', span.__rltkStressLeave);
            span.__rltkStressLeave = null;
        }

        const originalText = span.dataset.originalText;
        if (originalText !== undefined) window.RLTKUtils.setMarkedText(span, originalText);
        span.classList.remove('click-style-correct');
        span.removeAttribute('title');
        span.style.cursor = 'pointer';

        if (mode === 'none') return;

        const status  = span.dataset.stressStatus;
        const form    = span.dataset.stressForm;
        const tooltip = span.dataset.stressTooltip;

        if (!status || status === 'loading') return;

        if (mode === 'mark') {
            if (status === 'unambiguous' && form) {
                const cap = window.RLTKUtils.detectCapitalization(originalText);
                window.RLTKUtils.setMarkedText(span, window.RLTKUtils.matchCapitalization(stressDisplayForm(span, form, originalText), cap));
            } else if (status === 'ambiguous') {
                span.style.cursor = 'help';
                if (tooltip) span.title = tooltip;
            } else {
                span.style.cursor = 'not-allowed';
            }
        } else if (mode === 'hover') {
            if (status === 'ambiguous') {
                span.style.cursor = 'help';
                if (tooltip) span.title = tooltip;
            } else if (status === 'unknown') {
                span.style.cursor = 'not-allowed';
            }
            if (status === 'unambiguous' && form && originalText !== undefined) {
                const cap = window.RLTKUtils.detectCapitalization(originalText);
                const cappedForm = window.RLTKUtils.matchCapitalization(stressDisplayForm(span, form, originalText), cap);
                const enterHandler = () => {
                    window.RLTKUtils.setMarkedText(span, cappedForm);
                    span.classList.add('click-style-correct');
                };
                const leaveHandler = () => {
                    window.RLTKUtils.setMarkedText(span, originalText);
                    span.classList.remove('click-style-correct');
                };
                span.addEventListener('mouseenter', enterHandler);
                span.addEventListener('mouseleave', leaveHandler);
                span.__rltkStressEnter = enterHandler;
                span.__rltkStressLeave = leaveHandler;
            }
        }
    }

    /**
     * Stress is computed lazily: only while a stress mode is on, and only for
     * spans within about a screen of the viewport, so a long page doesn't wait
     * on stress for text nobody has scrolled to.
     */
    const stressObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            stressObserver.unobserve(entry.target);
            loadStress(entry.target);
        }
    }, { rootMargin: '100% 0px' });

    // Watch a span until it nears the viewport, unless its stress is known or loading.
    function observeStress(span) {
        if (!span.dataset.stressStatus) stressObserver.observe(span);
    }

    async function loadStress(span) {
        if (span.dataset.stressStatus) return;
        span.dataset.stressStatus = 'loading';
        const cohort = window.RLTKUtils.spanCohorts.get(span) || { rs: [] };
        const analysis = await window.rltkStress.analyzeStress(span.dataset.originalText, cohort);
        span.dataset.stressStatus = analysis.status;
        if (analysis.status === 'unambiguous') {
            span.dataset.stressForm = analysis.form;
        } else if (analysis.status === 'ambiguous') {
            span.dataset.stressTooltip = window.rltkStress.createAmbiguousTooltip(analysis);
        }
        if (currentStressMode !== 'none') {
            applyStressModeToSpan(span, currentStressMode);
        }
    }

    window.setReadingTutorStressMode = function(mode) {
        currentStressMode = mode || 'none';
        if (currentStressMode === 'none') stressObserver.disconnect();
        document.querySelectorAll('.ʁ-reading-tutor').forEach(span => {
            applyStressModeToSpan(span, currentStressMode);
            if (currentStressMode !== 'none') observeStress(span);
        });
    };

    /**
     * The font chosen in the side panel ('orig' keeps the page's own). It goes
     * on every element with Reading Tutor words directly inside (content.css),
     * so the page's other text and icon fonts are left alone.
     */
    const FONTS = { shinel: ['Shinel', 'rltk/fonts/Shinel-Regular.woff2'] };
    window.setReadingTutorFont = async function(name) {
        const root = document.documentElement;
        const font = FONTS[name];
        if (font) {
            const [family, file] = font;
            if (![...document.fonts].some(face => face.family === family)) {
                // Not for Latin letters: a Cyrillic font may have a few (Shinel has
                // I, i and s), and a word must not mix two fonts.
                const face = new FontFace(family, `url(${chrome.runtime.getURL(file)})`,
                    { unicodeRange: 'U+0-40, U+5B-60, U+7B-10FFFF' });
                document.fonts.add(face);
                await face.load();
            }
            root.style.setProperty('--rltk-page-font', family);
        } else {
            root.style.removeProperty('--rltk-page-font');
        }
        root.classList.toggle('ʁ-font', !!font);
        fontTip.remove();
        // Stressed words may have switched font because the old one couldn't place the marks.
        window.setReadingTutorStressMode(currentStressMode);
    };

    /**
     * While a chosen font is on, hovering a word shows it above the word in
     * --rltk-mark-font, in case the chosen font is hard to read.
     */
    const fontTip = document.createElement('div');
    fontTip.className = 'ʁ-font-tip';
    function onWordHover(e) {
        const span = e.target.closest?.('.ʁ-reading-tutor');
        if (!span || !document.documentElement.classList.contains('ʁ-font')) {
            fontTip.remove();
            return;
        }
        // Wait a frame so hover stress (mouseenter, after this) has marked the word.
        requestAnimationFrame(() => {
            if (!span.matches(':hover')) return;
            const index = span.className.match(/ʁ(\d+)/)?.[1];
            const spans = window.RLTKUtils.getReadingTutorWordSpans(index);
            fontTip.textContent = (spans.length ? spans : [span]).map(s => s.textContent).join('');
            const rect = span.getBoundingClientRect();
            fontTip.style.left = `${rect.left}px`;
            fontTip.style.top = `${rect.top}px`;
            fontTip.style.fontSize = getComputedStyle(span).fontSize;
            document.body.append(fontTip);
        });
    }

    /**
     * One listener for every Reading Tutor span. It runs in the capture phase on
     * the window, so the page's own click handlers never see a click on a word.
     */
    function onWordClick(e) {
        const span = e.target.closest?.('.ʁ-reading-tutor:not(.ʁ-inert)');
        const cohort = span && window.RLTKUtils.spanCohorts.get(span);
        if (!cohort) return;
        e.stopPropagation();
        e.preventDefault();

        const cohortIndex = Number(span.className.match(/ʁ(\d+)/)[1]);
        const selectionState = window.__rltkReadingTutorSelection || { element: null, index: null };
        window.__rltkReadingTutorSelection = selectionState;

        // A word may be split across several spans (sites that wrap each
        // character in its own element). Every fragment shares the
        // ʁ<cohortIndex> class, so highlight the whole word together rather
        // than just the clicked fragment.
        const wordSpans = window.RLTKUtils.getReadingTutorWordSpans(cohortIndex);
        const group = wordSpans.length ? wordSpans : [span];

        if (span.classList.contains('ʁ-highlighted')) {
            group.forEach(s => s.classList.remove('ʁ-highlighted'));
            if (selectionState.index === cohortIndex) {
                selectionState.element = null;
                selectionState.index = null;
            }
            chrome.runtime.sendMessage({
                action: 'reading_tutor_selection',
                text: null,
                cohort: null,
                index: null
            });
            return;
        }

        // Clear any previously selected word (which may also be a group).
        if (selectionState.index !== null && selectionState.index !== undefined && selectionState.index !== cohortIndex) {
            window.RLTKUtils.getReadingTutorWordSpans(selectionState.index)
                .forEach(s => s.classList.remove('ʁ-highlighted'));
        } else if (selectionState.element && selectionState.element !== span) {
            selectionState.element.classList.remove('ʁ-highlighted');
        }
        group.forEach(s => s.classList.add('ʁ-highlighted'));
        // Keep the highlighted word fully visible within the reading area
        // itself (not the embedding page). No-op when already visible.
        ensureSpanVisible(span);
        selectionState.element = span;
        selectionState.index = cohortIndex;

        // For words split across multiple nodes, this fragment carries the
        // whole word in data-token-text; use it so the panel shows the word.
        const word = span.dataset.tokenText || span.dataset.originalText;

        // Send message to side panel with full cohort data
        chrome.runtime.sendMessage({
            action: 'reading_tutor_selection',
            text: word,
            cohort: { w: word, rs: cohort.rs || [], removed: cohort.removed || [] },
            index: cohortIndex
        });
    }
    if (!window.__rltkReadingTutorClicks) {
        window.__rltkReadingTutorClicks = true;
        window.addEventListener('click', onWordClick, true);
        window.addEventListener('mouseover', onWordHover, true);
    }

    // Reading Tutor filter function
    // Accept any token that has readings and is a word
    window.FilterFuncs["reading-tutor"] = function(cohort) {
        return cohort && cohort.w !== undefined && cohort.rs && cohort.rs.length > 0;
    };

    // Reading Tutor enhancement function
    window.EnhanceFuncs["reading-tutor-explore"] = function(originalText, cohort, cohortIndex) {
        const span = document.createElement('span');
        span.className = `ʁ ʁ${cohortIndex} ʁ-reading-tutor`;
        span.textContent = originalText;
        // Tokens without letters (Arabic numerals like "1812", punctuation) keep
        // their readings but aren't clickable: no translation or paradigm to show.
        const clickable = /\p{L}/u.test(cohort.w || originalText);
        if (!clickable) span.classList.add('ʁ-inert');
        span.style.cursor = 'pointer';
        // span.style.borderBottom = '1px dotted #2c5aa0'; // Optional styling

        // Add tag classes for Grammar Highlighter view
        const readings = cohort.rs || [];
        // Still ambiguous after CG (dev-mode "Highlight ambiguous tokens").
        if (readings.length > 1) span.classList.add('rltk-ambiguous');
        if (readings.length > 0) {
            const allTagsCount = {};
            readings.forEach(r => {
                (r.ts || []).forEach(tag => {
                    // Filter out weight tags if any
                    if (!tag.startsWith('<W:')) {
                        allTagsCount[tag] = (allTagsCount[tag] || 0) + 1;
                    }
                });
            });

            for (const [tag, count] of Object.entries(allTagsCount)) {
                if (count === readings.length) {
                    span.classList.add(`rltk-tag-${tag}`);
                } else {
                    span.classList.add(`rltk-tag-${tag}-tentative`);
                }
            }
        }

        window.RLTKUtils.spanCohorts.set(span, cohort);
        // Dev mode shows the readings (and those the CG removed, with the rule
        // that removed them) on the span, for inspecting it; nothing reads them.
        if (window.RLTKAnalysisContext?.devMode) {
            span.setAttribute('data-readings', JSON.stringify(cohort.rs || []));
            span.setAttribute('data-removed-readings', JSON.stringify(cohort.removed || []));
        }

        span.dataset.originalText = originalText;
        if (currentStressMode !== 'none') observeStress(span);

        return span;
    };
})();

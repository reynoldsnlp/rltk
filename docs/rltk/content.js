/**
 * Content Script for RLTK Extension
 *
 * This script is injected into web pages to perform text analysis and enhancement.
 * It handles:
 * 1. Extracting text from the DOM while preserving structure.
 * 2. Communicating with the background script to request morphological analysis.
 * 3. Applying highlighting and interactive elements to the text based on analysis results.
 * 4. Managing user interactions with enhanced text (clicks, tooltips).
 */

(function () {
    let selectionDebounceTimer = null;
    let enhanceAbortToken = 0;
    // Incremented per batched run; published as data-rltk-batch-run so tests can
    // tell runs apart, and so a superseded run never overwrites a newer run's progress.
    let batchRunId = 0;
    let readingTutorBatchState = {
        done: [],
        tokenCounts: [],
        totalBatches: 0
    };
    let lastEnhancementTextHash = null;
    let readingTutorMetadata = {
        tokenCount: 0,
        totalBatches: 0,
        processedBatches: 0,
        restoreHash: null,
        validationHash: null
    };
    let analysisIssueToken = 0;
    let analysisIssueSent = false;

    function isEnhanceAborted(token) {
        return token !== enhanceAbortToken;
    }

    // offscreen.js normalizes readings to `rs` and always sets disambigArray
    // (the ambiguous analysis when CG3 fails).
    function getCohortArray(cohortArrays) {
        return cohortArrays?.disambigArray || [];
    }

    function resetAnalysisIssueState() {
        analysisIssueToken += 1;
        analysisIssueSent = false;
        return analysisIssueToken;
    }

    function inferAnalysisIssueType(message) {
        if (!message) return 'unknown';
        const lower = String(message).toLowerCase();
        if (lower.includes('cg3') || lower.includes('disambiguation')) return 'cg3';
        if (lower.includes('hfst') || lower.includes('tokenization')) return 'hfst';
        return 'pipeline';
    }

    function notifyAnalysisIssue(details, token) {
        if (!chrome.runtime?.id) return;
        // Report only the first issue of the current run (not of a superseded one).
        if (token !== analysisIssueToken || analysisIssueSent) return;
        analysisIssueSent = true;

        const payload = {
            action: 'analysis_error',
            details: {
                sourceUrl: details.sourceUrl || window.location.href || 'unknown',
                errorType: details.errorType || details.type || inferAnalysisIssueType(details.message || details.errorMessage),
                stage: details.stage || 'morphological analysis',
                message: details.message || details.errorMessage || 'Analysis failed',
                errorMessage: details.errorMessage || details.message || 'Analysis failed',
                timestamp: details.timestamp || new Date().toISOString()
            }
        };

        try {
            chrome.runtime.sendMessage(payload).catch(() => {});
        } catch (e) {
            // Ignore messaging errors
        }
    }

    function hasNonEmptySelection() {
        try {
            const selection = window.getSelection();
            return !!selection && !selection.isCollapsed && selection.toString().trim().length > 0;
        } catch (e) {
            return false;
        }
    }

    function notifySelectionState() {
        if (!chrome.runtime?.id) return;
        const hasSelection = hasNonEmptySelection();
        try {
            chrome.runtime.sendMessage({ action: 'selection_state', hasSelection }).catch(() => {});
        } catch (e) {
            // Ignore extension context invalidated errors
        }
    }

    /**
     * Shared function to determine if a node should be skipped during text processing
     */
    const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

    /**
     * Tags whose text content we must not wrap in annotation spans, either because
     * the element can't host child <span>s (form controls) or because rewriting it
     * would break the page or the document head.
     */
    const UNTAGGABLE_TAGS = new Set([
        'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'SELECT', 'OPTION', 'OPTGROUP', 'TITLE'
    ]);

    /**
     * Elements the annotator must not descend into:
     * - foreign namespaces (SVG/MathML) — an HTML <span> there won't render correctly;
     * - untaggable elements (see UNTAGGABLE_TAGS);
     * - editable regions — annotating would corrupt the user's document;
     * - elements removed from rendering via the `hidden` attribute.
     *
     * `aria-hidden` is intentionally NOT treated as hidden: such content is still
     * visually rendered (e.g. Duolingo's lesson words), so it must be annotated.
     */
    function isSkippableContainer(el) {
        if (!el) return false;
        if (el.namespaceURI && el.namespaceURI !== HTML_NAMESPACE) return true;
        if (UNTAGGABLE_TAGS.has(el.tagName)) return true;
        if (el.isContentEditable) return true;
        if (el.hidden) return true;
        return false;
    }

    function shouldSkipNode(node) {
        if (!node) return true;

        if (node.nodeType === Node.ELEMENT_NODE) {
            if (isSkippableContainer(node)) return true;
            // `display:none` removes the whole subtree from rendering and cannot be
            // un-hidden by a descendant, so it's safe to prune here. (Rejecting an
            // element prunes its subtree, so hidden text never reaches extraction.)
            return getComputedStyle(node).display === 'none';
        }

        // Text node: hidden/foreign/untaggable ancestors are already pruned at the
        // element level by the SHOW_ELEMENT walkers; this is a cheap safety net for
        // the direct parent (and for text-only walks like findCyrillicLCA).
        return isSkippableContainer(node.parentElement);
    }

    /**
     * Helper function to determine if an element should add a newline
     */
    function shouldAddNewline(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;

        if (element.tagName === 'BR') return true;

        // Don't add newlines for certain elements that are typically inline or shouldn't break flow
        const noNewlineElements = new Set([
            'SPAN', 'A', 'STRONG', 'EM', 'B', 'I', 'CODE', 'SMALL', 'SUB', 'SUP'
        ]);

        if (noNewlineElements.has(element.tagName)) return false;

        // Add newlines for most block elements, but be selective
        const blockElements = new Set([
            'DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI',
            'BLOCKQUOTE', 'PRE', 'HR', 'TABLE', 'TR', 'TD', 'TH',
            'ARTICLE', 'SECTION', 'HEADER', 'FOOTER', 'NAV', 'ASIDE',
            'MAIN', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'DETAILS', 'SUMMARY',
            'OPTION', 'OPTGROUP'
        ]);

        return blockElements.has(element.tagName);
    }

    /**
     * Helper function to determine if we should add a newline before an element
     * based on its context and preceding content
     */
    function shouldAddNewlineBefore(element, plainText) {
        if (!shouldAddNewline(element)) return false;

        // Don't add newline if the last character is already whitespace
        if (plainText.length > 0 && /\s$/.test(plainText)) return false;

        // Special case: UL elements that contain headers might not need extra newlines
        if (element.tagName === 'UL') {
            const hasHeaderChild = element.querySelector('h1, h2, h3, h4, h5, h6');
            if (hasHeaderChild) return false;
        }

        return true;
    }

    /**
     * Computed `display` values that do NOT start a new line between adjacent boxes.
     * Everything else (block, flex, grid, list-item, table*, etc.) is a visual boundary.
     */
    const INLINE_DISPLAY_REGEX = /^(inline|inline-block|inline-flex|inline-grid|inline-table|ruby|ruby-base|ruby-text|ruby-base-container|ruby-text-container|contents)$/;

    /**
     * Returns a function giving the nearest block-level ancestor element of a node,
     * based on computed `display` (with a per-call cache). Two text nodes in different
     * block containers are on different visual lines, so a separator must sit between
     * them even when no block tag or whitespace does \u2014 otherwise a headline `<a>`
     * followed by an inline-looking `<time>` badge fuses into "...\u0412\u043E\u0441\u0442\u043E\u043A\u043030 \u0438\u044E\u043D\u044F",
     * yielding one out-of-vocabulary token. Basing this on computed display (rather than
     * a block-tag allowlist) generalizes to any element/layout.
     */
    function makeBlockContainerFinder() {
        const cache = new Map();
        return function nearestBlockContainer(node) {
            let el = node.parentElement;
            while (el) {
                let display = cache.get(el);
                if (display === undefined) {
                    try { display = getComputedStyle(el).display; } catch (e) { display = ''; }
                    cache.set(el, display);
                }
                if (!INLINE_DISPLAY_REGEX.test(display || '')) return el;
                el = el.parentElement;
            }
            return null;
        };
    }

    /**
     * Regex to match Cyrillic characters (Russian and extended Cyrillic)
     */
    const CYRILLIC_REGEX = /[\u0400-\u04FF]/;

    /**
     * Invisible "in-word" characters that break tokenization and lemma/stress
     * lookup when they appear inside a word: soft hyphen, zero-width space,
     * zero-width non-joiner/joiner, word joiner, and BOM / zero-width no-break
     * space. We drop these from the text the analyzer sees so a word like
     * "\u043F\u0440\u0435\u0436\u00AD\u0434\u0435" is recognized as "\u043F\u0440\u0435\u0436\u0434\u0435". They are left untouched in the
     * DOM \u2014 uncovered between the resulting fragment spans, exactly like ordinary
     * text between two adjacent tokens.
     */
    const INVISIBLE_CHARS_REGEX = /[\u00AD\u200B\u200C\u200D\u2060\uFEFF]/;

    /**
     * Append a text node's (clipped) text to the extracted plain text, dropping
     * invisible in-word characters while keeping each emitted run length-aligned
     * with the source node. Returns the cleaned text plus one position-map segment
     * per contiguous clean run (`node` is filled in by the caller).
     *
     * Field shape matches the existing position map: `nodeStart` is the run's
     * absolute start index in the node and `nodeEnd` is the run's *length*.
     */
    function cleanedTextSegments(clippedText, nodeStart, plainTextOffset) {
        if (!INVISIBLE_CHARS_REGEX.test(clippedText)) {
            // Fast path: nothing to strip \u2014 a single aligned segment (unchanged behavior).
            return {
                cleanText: clippedText,
                segments: [{
                    plainTextStart: plainTextOffset,
                    plainTextEnd: plainTextOffset + clippedText.length,
                    nodeStart,
                    nodeEnd: clippedText.length
                }]
            };
        }

        let cleanText = '';
        const segments = [];
        let offset = plainTextOffset;
        let runStart = -1;
        for (let i = 0; i <= clippedText.length; i++) {
            const atEnd = i === clippedText.length;
            const invisible = !atEnd && INVISIBLE_CHARS_REGEX.test(clippedText[i]);
            if (!atEnd && !invisible) {
                if (runStart === -1) runStart = i;
                continue;
            }
            // Boundary (invisible char or end of text): flush the current clean run.
            if (runStart !== -1) {
                const run = clippedText.substring(runStart, i);
                segments.push({
                    plainTextStart: offset,
                    plainTextEnd: offset + run.length,
                    nodeStart: nodeStart + runStart,
                    nodeEnd: run.length
                });
                cleanText += run;
                offset += run.length;
                runStart = -1;
            }
        }
        return { cleanText, segments };
    }

    /**
     * Text length per analysis batch. Small batches put the first annotations on
     * screen sooner; since the next batch is analyzed while one is highlighted,
     * they cost little in total time. A batch ends at the first block boundary
     * at or past this length.
     */
    const BATCH_TEXT_THRESHOLD = 2000;

    /**
     * Block elements that serve as safe batch boundaries.
     * CG3 rules virtually never cross these boundaries.
     */
    const BATCH_BOUNDARY_TAGS = new Set([
        'DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
        'ARTICLE', 'SECTION', 'MAIN', 'ASIDE',
        'BLOCKQUOTE', 'PRE', 'LI', 'TR',
        'FIGURE', 'FIGCAPTION', 'DETAILS'
    ]);

    /**
     * TreeWalker filter shared by the text extractors: accepts text nodes and the
     * block elements that add newlines, limited to selectionRange when given.
     */
    function makeExtractionFilter(selectionRange) {
        return {
            acceptNode(node) {
                if (shouldSkipNode(node)) {
                    return NodeFilter.FILTER_REJECT;
                }

                if (selectionRange) {
                    try {
                        if (!selectionRange.intersectsNode(node)) {
                            return node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
                        }
                    } catch (e) {
                        // If intersectsNode fails, fall back to including the node.
                    }
                }

                if (node.nodeType === Node.TEXT_NODE) {
                    return NodeFilter.FILTER_ACCEPT;
                } else if (node.nodeType === Node.ELEMENT_NODE && shouldAddNewline(node)) {
                    return NodeFilter.FILTER_ACCEPT;
                }

                return NodeFilter.FILTER_SKIP;
            }
        };
    }

    /**
     * Find the lowest common ancestor (LCA) of all text nodes containing Cyrillic characters.
     * This optimizes text extraction by focusing only on the relevant portion of the DOM.
     *
     * @param {Element} root - The root element to search within
     * @returns {Element} - The LCA element, or root if no Cyrillic text found
     */
    function findCyrillicLCA(root) {
        // Collect all text nodes containing Cyrillic characters
        const cyrillicTextNodes = [];
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
                    if (CYRILLIC_REGEX.test(node.nodeValue)) return NodeFilter.FILTER_ACCEPT;
                    return NodeFilter.FILTER_SKIP;
                }
            }
        );

        while (walker.nextNode()) {
            cyrillicTextNodes.push(walker.currentNode);
        }

        // No Cyrillic text found - return root as fallback
        if (cyrillicTextNodes.length === 0) {
            return root;
        }

        // Single text node - return its parent element
        if (cyrillicTextNodes.length === 1) {
            return cyrillicTextNodes[0].parentElement || root;
        }

        // Find LCA of all Cyrillic text nodes
        // Start with the parent of the first text node as the candidate LCA
        let lca = cyrillicTextNodes[0].parentElement;
        if (!lca) return root;

        for (let i = 1; i < cyrillicTextNodes.length; i++) {
            const node = cyrillicTextNodes[i];
            // Walk up from node until we find an ancestor that contains the current LCA
            // or walk up from LCA until it contains the node
            while (lca && !lca.contains(node)) {
                lca = lca.parentElement;
            }
            if (!lca) return root;
        }

        return lca || root;
    }

    /**
     * Find the nearest ancestor that is a batch boundary element.
     */
    function findBatchBoundaryAncestor(node) {
        let current = node.parentElement;
        while (current && current !== document.body) {
            if (BATCH_BOUNDARY_TAGS.has(current.tagName)) {
                return current;
            }
            current = current.parentElement;
        }
        return null;
    }

    /**
     * Extract text in batches based on block element boundaries.
     * Each batch contains text from consecutive block elements up to the threshold.
     *
     * @param {Element} root - The root element to extract from
     * @param {Range|null} selectionRange - Optional selection range to limit extraction
     * @returns {Array<{text: string, positionMap: Array}>}
     */
    function extractTextInBatches(root, selectionRange) {
        const batches = [];
        let currentBatch = {
            text: '',
            positionMap: [],
            plainTextOffset: 0
        };

        const getNearestBlockContainer = makeBlockContainerFinder();

        // Walk through all text nodes and group them by batch boundary ancestors
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
            makeExtractionFilter(selectionRange)
        );

        let lastBoundaryElement = null;
        let lastBlockContainer = null;
        let lineBreakSeen = false; // a <br> or block element since the last text node

        while (walker.nextNode()) {
            const currentNode = walker.currentNode;

            if (currentNode.nodeType === Node.TEXT_NODE) {
                const nodeText = currentNode.nodeValue;

                let sliceStart = 0;
                let sliceEnd = nodeText.length;

                if (selectionRange) {
                    if (currentNode === selectionRange.startContainer) {
                        sliceStart = selectionRange.startOffset;
                    }
                    if (currentNode === selectionRange.endContainer) {
                        sliceEnd = Math.min(sliceEnd, selectionRange.endOffset);
                    }
                }

                if (sliceEnd <= sliceStart) continue;

                const clippedText = nodeText.substring(sliceStart, sliceEnd);

                // Check if we should start a new batch
                const boundaryElement = findBatchBoundaryAncestor(currentNode);
                const boundaryChanged = boundaryElement && boundaryElement !== lastBoundaryElement;

                // Start a new batch at a block boundary once the batch has reached the
                // threshold. A single huge block (a <div> of <br>-separated lines) is
                // split at a line break once it reaches twice the threshold. (A huge
                // text node is not split.) These points don't depend on how the text is
                // divided into nodes, so annotating a page, which splits its text into
                // spans, doesn't change its batches, and Resume's batch indices hold.
                const length = currentBatch.text.length;
                const shouldStartNewBatch = length > 0 &&
                    (boundaryChanged ? length >= BATCH_TEXT_THRESHOLD : lineBreakSeen && length >= 2 * BATCH_TEXT_THRESHOLD);
                lineBreakSeen = false;

                if (shouldStartNewBatch) {
                    // Finalize current batch if it has Cyrillic content
                    if (CYRILLIC_REGEX.test(currentBatch.text)) {
                        batches.push({
                            text: currentBatch.text,
                            positionMap: currentBatch.positionMap
                        });
                    }

                    // Start new batch
                    currentBatch = {
                        text: '',
                        positionMap: [],
                        plainTextOffset: 0
                    };
                }

                lastBoundaryElement = boundaryElement;

                // Separate text nodes that sit in different block-level boxes when nothing
                // else already does (block-tag newline above, or trailing whitespace). This
                // stops adjacent inline-looking elements (e.g. headline + <time>) from fusing
                // two words into one out-of-vocabulary token.
                const blockContainer = getNearestBlockContainer(currentNode);
                if (blockContainer !== lastBlockContainer &&
                    currentBatch.text.length > 0 && !/\s$/.test(currentBatch.text)) {
                    currentBatch.text += '\n';
                    currentBatch.plainTextOffset += 1;
                }
                lastBlockContainer = blockContainer;

                // Add to current batch, dropping invisible in-word characters so
                // the analyzer sees clean words (segments stay node-aligned).
                const { cleanText, segments } = cleanedTextSegments(clippedText, sliceStart, currentBatch.plainTextOffset);
                if (cleanText.length === 0) continue;
                for (const seg of segments) {
                    seg.node = currentNode;
                    currentBatch.positionMap.push(seg);
                }

                currentBatch.text += cleanText;
                currentBatch.plainTextOffset += cleanText.length;

            } else if (currentNode.nodeType === Node.ELEMENT_NODE) {
                lineBreakSeen = true;
                // Add newline for block elements
                if (shouldAddNewlineBefore(currentNode, currentBatch.text)) {
                    currentBatch.text += '\n';
                    currentBatch.plainTextOffset += 1;
                }
            }
        }

        // Add final batch if it has content
        if (currentBatch.text.length > 0 && CYRILLIC_REGEX.test(currentBatch.text)) {
            batches.push({
                text: currentBatch.text,
                positionMap: currentBatch.positionMap
            });
        }

        return batches;
    }

    /**
     * Batch i's cohorts are numbered from i * COHORT_INDEX_STRIDE, so indices are
     * unique across batches whatever order they run in (a batch of a few
     * thousand characters has far fewer cohorts).
     */
    const COHORT_INDEX_STRIDE = 1000000;

    /**
     * Index of the unfinished batch nearest the viewport (the first, on a tie),
     * or -1 when all are done. Measured before each batch, so it follows scrolling.
     */
    function nextBatchIndex(batches, done) {
        const nodeRect = (node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getBoundingClientRect();
        };
        let best = -1;
        let bestDistance = Infinity;
        batches.forEach((batch, i) => {
            if (done[i]) return;
            const map = batch.positionMap;
            const top = nodeRect(map[0].node).top;
            const bottom = nodeRect(map[map.length - 1].node).bottom;
            const distance = Math.max(0, top - window.innerHeight, -bottom);
            if (distance < bestDistance) {
                best = i;
                bestDistance = distance;
            }
        });
        return best;
    }

    /**
     * Highlight a single batch with pre-extracted position mapping.
     * Used by batch processing to apply highlights incrementally.
     *
     * @param {Object} batch - Batch object with text and positionMap
     * @param {Object} cohortArrays - Analysis results from WASM
     * @param {Object} activity - Activity instance for highlighting logic
     * @param {Function|null} nodeFilter - From makeActivityNodeFilter
     * @param {number} cohortIndexOffset - Offset to add to cohort indices for global tracking
     * @returns {{cohortsProcessed: number, tokensHighlighted: number}} - Counts for indexing and metadata
     */
    function highlightBatch(batch, cohortArrays, activity, nodeFilter, cohortIndexOffset = 0) {
        const { text: plainText, positionMap } = batch;

        const cohortArray = getCohortArray(cohortArrays);

        // Build token positions using the batch's position map
        const tokenPositions = buildTokenPositions(
            cohortArray,
            plainText,
            positionMap,
            activity,
            nodeFilter,
            cohortIndexOffset
        );

        // Apply highlighting
        applyHighlightingWithPositions(tokenPositions, positionMap, activity);

        // Return counts for index tracking and metadata
        return {
            cohortsProcessed: cohortArray.length,
            tokensHighlighted: tokenPositions.length
        };
    }

    /**
     * Decide which text nodes Reading Activities may annotate. Shared by the
     * single-pass and batched paths so both target the same text.
     *
     * READING TUTOR vs READING ACTIVITIES:
     * - Reading Tutor, Explore, and user selections process ALL extracted text
     *   (returns null), so users can click on any word.
     * - Reading Activities skip page chrome (header/nav/footer, or chrome-like
     *   id/class names) and prefer <main>/<article> when those hold at least a
     *   third of the text; otherwise we assume poor semantic markup and use the
     *   whole page minus chrome.
     *
     * @param {Array} positionMap - Position map covering all text to be annotated
     * @param {Object} activity - Activity instance (its topic/activity decide whether to filter)
     * @param {Range|null} selectionRange - User selection; when present, nothing is filtered
     * @returns {Function|null} - Predicate on text nodes, or null for "allow all"
     */
    function makeActivityNodeFilter(positionMap, activity, selectionRange) {
        if (selectionRange) return null;
        if (activity && (activity.topic === 'reading-tutor' || activity.activity === 'explore')) return null;

        const contentRoots = Array.from(document.querySelectorAll('main, article'));
        // Whole words only (split on spaces, hyphens, underscores, and camelCase),
        // so "siteHeader" and "main-nav" are chrome but "headerless" isn't "header".
        const chromeRe = /(^|[\s_-])(header|footer|nav|navbar|navigation|menu|sidebar|toolbar|masthead|breadcrumbs?)($|[\s_-])/i;
        const chromeCache = new Map();

        // Stop at <main>/<article>: everything inside a content landmark is content,
        // even when it or a page-wide wrapper has a chrome-like class
        // (biblegateway.com: <main class="with-sidebar"> inside <div class="nav-content">).
        function isChrome(el) {
            if (!el || el === document.body || el.tagName === 'MAIN' || el.tagName === 'ARTICLE') return false;
            if (!chromeCache.has(el)) {
                chromeCache.set(el, el.tagName === 'HEADER' || el.tagName === 'FOOTER' || el.tagName === 'NAV' ||
                    chromeRe.test(`${el.id} ${el.getAttribute('class') || ''}`.replace(/([a-z])([A-Z])/g, '$1-$2')) ||
                    isChrome(el.parentElement));
            }
            return chromeCache.get(el);
        }

        const loose = (node) => !isChrome(node.parentElement);
        const strict = (node) => loose(node) && contentRoots.some(root => root.contains(node));
        // Count only text nodes that contain Cyrillic, so interface text in other
        // languages doesn't skew the ratio (and the batched path, which drops
        // non-Cyrillic batches, agrees).
        const textLength = (filter) => positionMap.reduce((sum, m) => sum +
            (CYRILLIC_REGEX.test(m.node.nodeValue) && filter(m.node) ? m.plainTextEnd - m.plainTextStart : 0), 0);

        if (contentRoots.length && textLength(strict) * 3 >= textLength(() => true)) return strict;
        // Never filter away everything: a misfiring heuristic must not make
        // activities silently do nothing.
        return textLength(loose) > 0 ? loose : null;
    }

    /**
     * Build token positions from cohorts and plain text, skipping tokens whose
     * text node is rejected by nodeFilter (see makeActivityNodeFilter).
     */
    function buildTokenPositions(cohortArray, plainText, positionMap, activity, nodeFilter, cohortIndexOffset = 0) {
        const tokenPositions = [];
        let currentOffset = 0;
        let mapIndex = 0; // cohorts only move forward through positionMap

        for (let i = 0; i < cohortArray.length; i++) {
            const cohort = cohortArray[i];

            if (cohort.w === undefined) continue;

            const cohortToken = cohort.w;
            if (cohortToken === '') continue;

            const cohortStart = plainText.indexOf(cohortToken, currentOffset);
            if (cohortStart === -1) continue;

            currentOffset = cohortStart;
            const cohortEnd = currentOffset + cohortToken.length;

            if (nodeFilter) {
                while (mapIndex < positionMap.length && positionMap[mapIndex].plainTextEnd <= cohortStart) mapIndex++;
                const coveringMap = positionMap[mapIndex];
                if (coveringMap && coveringMap.plainTextStart <= cohortStart && !nodeFilter(coveringMap.node)) {
                    currentOffset = cohortEnd;
                    continue;
                }
            }

            // Global cohort index for consistent tracking across batches
            const globalCohortIndex = cohortIndexOffset + i;

            if (activity.shouldHighlightToken(cohort, globalCohortIndex)) {
                tokenPositions.push({
                    start: currentOffset,
                    end: cohortEnd,
                    text: cohortToken,
                    cohortIndex: globalCohortIndex,
                    cohort: cohort
                });
            }

            currentOffset = cohortEnd;
        }

        return tokenPositions;
    }

    /**
     * Two-phase highlighting implementation with position mapping
     * Phase 1: Extract plain text and build position maps
     * Phase 2: Use morph analysis results with position maps to place spans
     */
    function highlightTextNodesWithActivity(root, cohortArrays, activity, selectionRange) {
        // Phase 1: Extract plain text and build position mappings. Re-extracted
        // (not reused from before analysis) because the page can change while
        // the analysis request is awaited, and the map holds live text nodes.
        const { plainText, positionMap } = extractTextWithPositionMapping(root, selectionRange);

        // Phase 2: Build token position mappings using activity logic
        window.RLTKUtils.TokenSelector.reset();
        const nodeFilter = makeActivityNodeFilter(positionMap, activity, selectionRange);
        const tokenPositions = buildTokenPositions(getCohortArray(cohortArrays), plainText, positionMap, activity, nodeFilter);

        // Phase 3: Apply highlighting using position mappings
        applyHighlightingWithPositions(tokenPositions, positionMap, activity);
        return tokenPositions.length;
    }

    /**
     * Phase 1: Extract plain text while building position mappings
     * Returns: {plainText, positionMap}
     */
    function extractTextWithPositionMapping(root, selectionRange) {
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
            makeExtractionFilter(selectionRange)
        );

        let plainText = '';
        const positionMap = []; // Array of {plainTextStart, plainTextEnd, node, nodeStart, nodeEnd}

        let plainTextOffset = 0;
        const getNearestBlockContainer = makeBlockContainerFinder();
        let lastBlockContainer = null;

        while (walker.nextNode()) {
            const currentNode = walker.currentNode;

            if (currentNode.nodeType === Node.TEXT_NODE) {
                const nodeText = currentNode.nodeValue;

                let sliceStart = 0;
                let sliceEnd = nodeText.length;

                if (selectionRange) {
                    if (currentNode === selectionRange.startContainer) {
                        sliceStart = selectionRange.startOffset;
                    }
                    if (currentNode === selectionRange.endContainer) {
                        sliceEnd = Math.min(sliceEnd, selectionRange.endOffset);
                    }
                }

                if (sliceEnd <= sliceStart) continue;

                const clippedText = nodeText.substring(sliceStart, sliceEnd);

                // Separate text nodes in different block-level boxes when nothing else
                // already does, so adjacent inline-looking elements (e.g. headline + <time>)
                // don't fuse two words into one out-of-vocabulary token.
                const blockContainer = getNearestBlockContainer(currentNode);
                if (blockContainer !== lastBlockContainer &&
                    plainText.length > 0 && !/\s$/.test(plainText)) {
                    plainText += '\n';
                    plainTextOffset += 1;
                }
                lastBlockContainer = blockContainer;

                // Drop invisible in-word characters so the analyzer sees clean
                // words; emitted segments stay length-aligned with the node.
                const { cleanText, segments } = cleanedTextSegments(clippedText, sliceStart, plainTextOffset);
                if (cleanText.length === 0) continue;

                for (const seg of segments) {
                    seg.node = currentNode;
                    positionMap.push(seg);
                }

                plainText += cleanText;
                plainTextOffset += cleanText.length;
            } else if (currentNode.nodeType === Node.ELEMENT_NODE) {
                // Add newline for block elements based on context
                if (shouldAddNewlineBefore(currentNode, plainText)) {
                    const newlineText = '\n';
                    plainText += newlineText;
                    plainTextOffset += newlineText.length;
                }
            }
        }

        return { plainText, positionMap };
    }

    function computeTextHash(text) {
        let hash = 0;
        for (let i = 0; i < text.length; i++) {
            hash = ((hash << 5) - hash) + text.charCodeAt(i);
            hash |= 0;
        }
        return `${hash >>> 0}:${text.length}`;
    }

    /**
     * Phase 3: Apply highlighting using position mappings
     */
    function applyHighlightingWithPositions(tokenPositions, positionMap, activity) {
        // Group tokens by the text nodes they span
        const nodeModifications = new Map(); // node -> array of modifications
        let mapIndex = 0; // tokens are in text order, so only move forward

        for (const token of tokenPositions) {
            while (mapIndex < positionMap.length && positionMap[mapIndex].plainTextEnd <= token.start) mapIndex++;
            const affectedMappings = [];
            for (let j = mapIndex; j < positionMap.length && positionMap[j].plainTextStart < token.end; j++) {
                affectedMappings.push(positionMap[j]);
            }

            // A single token can span multiple text nodes when a site wraps each
            // character (or word part) in its own element. In that case each
            // fragment becomes its own enhanced span; record the full token and
            // this fragment's offset within it so stress display can show only
            // this fragment's slice instead of repeating the whole word per span.
            const fragmented = affectedMappings.length > 1;

            for (const mapping of affectedMappings) {
                // Calculate the portion of the token that falls within this text node
                const tokenStartInNode = Math.max(0, token.start - mapping.plainTextStart);
                const tokenEndInNode = Math.min(mapping.nodeEnd, token.end - mapping.plainTextStart);

                if (tokenEndInNode > tokenStartInNode) {
                    if (!nodeModifications.has(mapping.node)) {
                        nodeModifications.set(mapping.node, []);
                    }

                    nodeModifications.get(mapping.node).push({
                        start: tokenStartInNode + (mapping.nodeStart || 0),
                        end: tokenEndInNode + (mapping.nodeStart || 0),
                        cohortIndex: token.cohortIndex,
                        cohort: token.cohort,
                        tokenText: fragmented ? token.text : undefined,
                        tokenOffset: fragmented ? Math.max(token.start, mapping.plainTextStart) - token.start : 0
                    });
                }
            }
        }

        // Read every parent's text color before changing the page, so the
        // browser computes styles once, not once per text node.
        const lightText = new Map();
        for (const textNode of nodeModifications.keys()) {
            const parent = textNode.parentElement;
            if (parent && !lightText.has(parent)) lightText.set(parent, window.RLTKUtils.hasLightText(parent));
        }

        for (const [textNode, modifications] of nodeModifications) {
            // Sort modifications by start position (descending) to apply from end to beginning
            modifications.sort((a, b) => b.start - a.start);

            const parent = textNode.parentNode;
            if (!parent) continue;
            const dark = lightText.get(parent);

            const originalText = textNode.nodeValue;
            const fragment = document.createDocumentFragment();
            let lastPos = originalText.length;

            // Apply modifications from end to beginning
            for (const mod of modifications) {
                if (lastPos > mod.end) {
                    fragment.insertBefore(
                        document.createTextNode(originalText.substring(mod.end, lastPos)),
                        fragment.firstChild
                    );
                }

                const originalTokenText = originalText.substring(mod.start, mod.end);

                // Use the activity's createSpan method
                const span = activity.createSpan(originalTokenText, mod.cohort, mod.cohortIndex);
                if (dark && span && span.nodeType === Node.ELEMENT_NODE) span.classList.add('ʁ-dark');

                // For tokens split across multiple nodes, tell the span which
                // word it belongs to and where this fragment sits within it.
                if (mod.tokenText !== undefined && span && span.nodeType === Node.ELEMENT_NODE) {
                    span.dataset.tokenText = mod.tokenText;
                    span.dataset.tokenOffset = String(mod.tokenOffset);
                }

                fragment.insertBefore(span, fragment.firstChild);

                lastPos = mod.start;
            }

            if (lastPos > 0) {
                fragment.insertBefore(
                    document.createTextNode(originalText.substring(0, lastPos)),
                    fragment.firstChild
                );
            }

            parent.replaceChild(fragment, textNode);
        }
    }

    /**
     * Character offset of a selection boundary in the body's text as it reads
     * after cleanup(): each span counts as its original (e.g. unstressed) text,
     * and a boundary inside a span moves to the span's edge (the whole word).
     */
    function restoredTextOffset(node, offset, isEnd) {
        const range = document.createRange();
        range.setStart(document.body, 0);
        const span = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.ʁ');
        if (!span) range.setEnd(node, offset);
        else if (isEnd) range.setEndAfter(span);
        else range.setEndBefore(span);
        let length = range.toString().length;
        document.querySelectorAll('.ʁ').forEach(s => {
            if (range.intersectsNode(s)) length += (s.dataset.originalText || s.textContent).length - s.textContent.length;
        });
        return length;
    }

    /** Range covering body-text characters [start, end), or null if out of bounds. */
    function rangeFromTextOffsets(start, end) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let pos = 0;
        let startSet = false;
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const next = pos + node.nodeValue.length;
            if (!startSet && start <= next) {
                range.setStart(node, start - pos);
                startSet = true;
            }
            if (startSet && end <= next) {
                range.setEnd(node, end - pos);
                return range;
            }
            pos = next;
        }
        return null;
    }

    /**
     * Cleans up all extension-injected elements and styles. The user's text
     * selection survives (selection-only analysis restores the page first).
     */
    function cleanup() {
        const selected = document.querySelector('.ʁ') && getSelectionRangeIfAny();
        const selectedOffsets = selected && document.body.contains(selected.commonAncestorContainer)
            ? [restoredTextOffset(selected.startContainer, selected.startOffset, false),
                restoredTextOffset(selected.endContainer, selected.endOffset, true)]
            : null;

        // Stop any in-flight enhance run from wrapping more spans
        enhanceAbortToken += 1;

        // Restore pointer-events on ancestors blocked by the span-click override
        resetAllSpanClickOverrides(document);

        // Remove injected styles
        const mainStyles = document.getElementById('rltk-main-styles');
        if (mainStyles) mainStyles.remove();

        const explorerStyles = document.getElementById('rltk-reading-tutor-styles');
        if (explorerStyles) explorerStyles.remove();

        const selBoundaryStyle = document.getElementById('rltk-selection-boundary-style');
        if (selBoundaryStyle) selBoundaryStyle.remove();
        document.querySelectorAll('.rltk-selection-boundary').forEach(el => {
            el.classList.remove('rltk-selection-boundary');
        });

        // Remove all highlighting by removing spans with ʁ class
        document.querySelectorAll('.ʁ').forEach(span => {
            const parent = span.parentNode;
            if (parent) {
                // Use stored original text if available, otherwise fall back to textContent
                const originalText = span.dataset.originalText || span.textContent;
                parent.replaceChild(document.createTextNode(originalText), span);
                parent.normalize();
            }
        });
        const reselected = selectedOffsets && rangeFromTextOffsets(...selectedOffsets);
        if (reselected) {
            window.getSelection().removeAllRanges();
            window.getSelection().addRange(reselected);
        }

        lastEnhancementTextHash = null;

        readingTutorMetadata = {
            tokenCount: 0,
            totalBatches: 0,
            processedBatches: 0,
            restoreHash: null,
            validationHash: null
        };
        if (window.__rltkReadingTutorSelection) {
            window.__rltkReadingTutorSelection.element = null;
            window.__rltkReadingTutorSelection.index = null;
        }

        if (window.RootsSummaryUtils && typeof window.RootsSummaryUtils.reset === 'function') {
            window.RootsSummaryUtils.reset();
        }
    }

    // Check for extension context invalidation (orphan state)
    const orphanCheckInterval = setInterval(() => {
        try {
            // Accessing runtime.id throws if the extension context is invalidated
            if (!chrome.runtime?.id) {
                throw new Error("Extension context invalidated");
            }
        } catch (e) {
            clearInterval(orphanCheckInterval);
            cleanup();
        }
    }, 1000);

    function getSelectionRangeIfAny() {
        try {
            const selection = window.getSelection();
            if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
            const rangeText = selection.toString();
            if (!rangeText || !rangeText.trim()) return null;
            return selection.getRangeAt(0).cloneRange();
        } catch (e) {
            return null;
        }
    }

        function sendRootsSummaryIfReady(selections) {
            if (!selections || selections.topic !== 'roots' || selections.activity !== 'color') return;
            if (!window.RootsSummaryUtils || typeof window.RootsSummaryUtils.getSummary !== 'function') return;
            const summary = window.RootsSummaryUtils.getSummary();
            try {
                chrome.runtime.sendMessage({ action: 'roots_summary', summary }).catch(() => {});
            } catch (e) {
                // Ignore messaging errors
            }
        }

    // Listen for messages from side panel or other extension components
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        switch (request.action) {
            case 'ping':
                sendResponse({ loaded: true });
                break;

            case 'get_status':
                // Check if the page is currently enhanced
                const isEnhanced = document.querySelectorAll('.ʁ').length > 0;
                sendResponse({ success: true, isEnhanced: isEnhanced });
                break;

            case 'get_reading_tutor_status': {
                sendResponse({
                    success: true,
                    count: Number(readingTutorMetadata.tokenCount || 0),
                    totalBatches: Number(readingTutorMetadata.totalBatches || 0),
                    processedBatches: Number(readingTutorMetadata.processedBatches || 0),
                    restoreHash: readingTutorMetadata.restoreHash || null,
                    validationHash: readingTutorMetadata.validationHash || null
                });
                break;
            }

            case 'get_reading_tutor_restore_hash': {
                sendResponse({ success: true, hash: readingTutorMetadata.restoreHash || null });
                break;
            }

            case 'get_reading_tutor_vocabulary': {
                const spans = Array.from(document.querySelectorAll('.ʁ-reading-tutor'));
                const hasCyrillic = /[\u0400-\u04FF]/;
                const hasNonLetters = /[^\p{L}\p{M}]/u;
                // Analyzer lemmas carry homograph markers (ASCII/superscript digits, e.g.
                // \u043D\u0430\u0445\u043E\u0434\u0438\u0442\u044C\u0441\u044F\u00B2, \u043F\u043E\u0432\u043E\u0434\u00B9); strip them before validating so these tokens aren't
                // rejected and mistakenly counted by their surface form.
                const stripMarks = (l) => String(l || '').replace(/[0-9\u00B2\u00B3\u00B9\u2070\u2074-\u2079]/g, '');
                const keepLemma = (l) => {
                    const c = stripMarks(l);
                    return !!c && hasCyrillic.test(c) && !hasNonLetters.test(c);
                };
                // POS is the first non-weight tag of a reading (matches sidepanel.js).
                const firstPos = (r) => ((r && r.ts) || []).find(t => !t.startsWith('<W:')) || null;
                // The analyzer emits a fallback "guess" reading tagged "?" for tokens it
                // can't analyze (OOV: names, loanwords, uncovered forms); its lemma is just
                // the surface form. Such readings must be dropped so inflected surface forms
                // don't pollute the table — a token with only "?" readings is unanalyzable.
                const isUnknown = (r) => ((r && r.ts) || []).includes('?');

                // For each analyzable token return its surface form plus its CG3-disambiguated
                // candidate readings {lemma, pos, prop} (prop: a proper noun); the side panel resolves the reading
                // (frequency tie-break), tracks surface capitalization, and aggregates counts,
                // since only it holds the reference frequency dictionary.
                const tokens = [];
                // Frequency distribution of Cyrillic-word tokens the analyzer could not
                // lemmatize (only "?" readings), keyed by lowercased, unstressed surface form.
                const failed = new Map();
                // Fragments of a word split across text nodes share its ʁ<index> class.
                const countedWords = new Set();

                spans.forEach((span) => {
                    // A word split across text nodes has a span per fragment; count it once.
                    if (span.dataset.tokenText !== undefined) {
                        const word = span.className.match(/ʁ\d+/)?.[0];
                        if (countedWords.has(word)) return;
                        countedWords.add(word);
                    }
                    const surface = (span.dataset.tokenText || span.textContent || '').trim();
                    const readings = window.RLTKUtils.spanCohorts.get(span)?.rs || [];
                    const candidates = readings
                        .filter(r => !isUnknown(r))
                        .map(r => ({ lemma: r && (r.l || r.lemma), pos: firstPos(r), prop: ((r && r.ts) || []).includes('Prop') }))
                        .filter(c => keepLemma(c.lemma));

                    // No analyzable reading -> unanalyzable token; exclude it rather than
                    // counting its (inflected) surface form as a lemma.
                    if (candidates.length === 0) {
                        const norm = surface.replace(/[̀-ͯ]/g, '').toLowerCase();
                        if (norm && hasCyrillic.test(norm) && !hasNonLetters.test(norm)) {
                            failed.set(norm, (failed.get(norm) || 0) + 1);
                        }
                        return;
                    }
                    tokens.push({ surface, readings: candidates });
                });

                // Report the frequency distribution of failed (unanalyzable) word tokens.
                if (failed.size > 0) {
                    const dist = Array.from(failed.entries()).sort((a, b) => b[1] - a[1]);
                    const totalFailed = dist.reduce((sum, [, count]) => sum + count, 0);
                    console.log(
                        `[RLTK] Vocabulary: ${totalFailed} unanalyzable token(s) across ` +
                        `${failed.size} type(s) excluded (analyzer could not lemmatize):`
                    );
                    console.table(dist.map(([token, count]) => ({ token, count })));
                }

                sendResponse({
                    success: true,
                    totalTokens: tokens.length,
                    tokens
                });
                break;
            }

            case 'get_text_hash': {
                try {
                    if (lastEnhancementTextHash) {
                        sendResponse({ success: true, hash: lastEnhancementTextHash });
                        break;
                    }
                    // Hashed the same way as at enhancement.
                    const text = extractTextInBatches(findCyrillicLCA(document.body), null).map(batch => batch.text).join('');
                    const hash = computeTextHash(text);
                    sendResponse({ success: true, hash: hash });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
                break;
            }

            case 'enhance':
                {
                    const abortToken = enhanceAbortToken;
                    const analysisIssueId = resetAnalysisIssueState();
                    const { selections } = request;
                    window.RLTKAnalysisContext = window.RLTKAnalysisContext || {};
                    window.RLTKAnalysisContext.cg3Failed = false;
                    window.RLTKAnalysisContext.devMode = request.devMode === true;
                    const testWarningType = document.documentElement?.dataset?.rltkTestAnalysisWarning;
                    if (testWarningType) {
                        if (testWarningType === 'cg3') {
                            window.RLTKAnalysisContext.cg3Failed = true;
                        }
                        notifyAnalysisIssue({
                            type: testWarningType,
                            stage: 'diagnostic warning',
                            message: document.documentElement?.dataset?.rltkTestAnalysisWarningMessage || 'Diagnostic warning injected for tests.',
                            sourceUrl: window.location.href,
                            errorType: testWarningType
                        }, analysisIssueId);
                    }
                    const selectionOnly = request.selectionOnly === true;
                    const selectionRange = selectionOnly ? getSelectionRangeIfAny() : null;
                    const rangeForUse = selectionOnly ? selectionRange : null;
                    if (selectionOnly && !selectionRange) {
                        sendResponse({ success: false, error: 'No text is selected.' });
                        return false;
                    }

                    // Validate the topic before any processing (any filter is valid: see matchesFilters)
                    if (!window.FilterFuncs || !window.FilterFuncs[selections.topic]) {
                        alert(`Topic "${selections.topic}" is not implemented yet.`);
                        sendResponse({ success: false, error: `Topic "${selections.topic}" not implemented` });
                        return false;
                    }

                    // Find the lowest common ancestor of all Cyrillic text to reduce processing scope
                    const cyrillicRoot = rangeForUse ? document.body : findCyrillicLCA(document.body);

                    // One walk gives the batches, the text hash, and whether to batch.
                    const batches = extractTextInBatches(cyrillicRoot, rangeForUse);
                    const bodyText = batches.map(batch => batch.text).join('');
                    const isReadingTutor = selections && selections.topic === 'reading-tutor';
                    if (!selectionOnly) {
                        lastEnhancementTextHash = computeTextHash(bodyText);
                    }
                    if (isReadingTutor) {
                        readingTutorMetadata.restoreHash = computeTextHash(bodyText);
                        readingTutorMetadata.tokenCount = 0;
                        readingTutorMetadata.totalBatches = 0;
                        readingTutorMetadata.processedBatches = 0;
                    }
                    const isLargePage = bodyText.length > BATCH_TEXT_THRESHOLD;

                    if (isLargePage) {
                        // Send immediate response to avoid message channel timeout, then process in background
                        sendResponse({ success: true, batching: true });

                        (async () => {
                            const runId = ++batchRunId;
                            const updateBatchProgressAttributes = (progress) => {
                                if (runId !== batchRunId || !document.documentElement) return;
                                const root = document.documentElement;
                                root.dataset.rltkBatchRun = String(runId);
                                root.dataset.rltkBatchTotal = String(progress.total ?? 0);
                                root.dataset.rltkBatchProcessed = String(progress.processed ?? 0);
                                root.dataset.rltkBatchFailed = String(progress.failed ?? 0);
                                root.dataset.rltkBatchCompleted = String(!!progress.completed);
                                root.dataset.rltkBatchAborted = String(!!progress.aborted);
                                if (isReadingTutor) {
                                    readingTutorMetadata.totalBatches = Number(progress.total ?? 0);
                                    readingTutorMetadata.processedBatches = Number(progress.processed ?? 0);
                                }
                                notifyReadingTutorBatchProgress({
                                    total: progress.total ?? 0,
                                    processed: progress.processed ?? 0,
                                    failed: progress.failed ?? 0,
                                    completed: !!progress.completed,
                                    aborted: !!progress.aborted
                                });
                            };

                            // Mark the run as started without publishing progress: the side
                            // panel saves progress as the Resume point, which isn't known yet.
                            document.documentElement.dataset.rltkBatchRun = String(runId);
                            let resumeFromBatch = Number(request.resumeFromBatch || 0);
                            // An aborted run reports where it stood (keeping the Resume point)
                            // and stops before touching any shared state.
                            const reportAborted = () => updateBatchProgressAttributes({
                                total: resumeFromBatch ? readingTutorBatchState.totalBatches : 0,
                                processed: resumeFromBatch,
                                aborted: true
                            });
                            try {
                                if (isEnhanceAborted(abortToken)) return reportAborted();
                                // Create and prepare the activity upfront
                                const activity = window.ActivityFactory.createActivity(selections);
                                await activity.prepare();
                                if (isEnhanceAborted(abortToken)) return reportAborted();

                                const nodeFilter = makeActivityNodeFilter(batches.flatMap(b => b.positionMap), activity, rangeForUse);
                                if (!isReadingTutor || !resumeFromBatch || readingTutorBatchState.totalBatches !== batches.length) {
                                    readingTutorBatchState = {
                                        done: [],
                                        tokenCounts: [],
                                        totalBatches: batches.length
                                    };
                                    resumeFromBatch = 0;
                                }
                                // Batches finished (analyzed or failed) by this run or the one it resumes.
                                const done = readingTutorBatchState.done;
                                const tokenCounts = readingTutorBatchState.tokenCounts;

                                const updateReadingTutorTokenCount = () => {
                                    if (!isReadingTutor) return;
                                    readingTutorMetadata.tokenCount = tokenCounts.reduce((sum, count) => sum + Number(count || 0), 0);
                                };

                                const batchProgress = {
                                    total: batches.length,
                                    processed: resumeFromBatch,
                                    failed: 0,
                                    completed: false
                                };
                                updateBatchProgressAttributes(batchProgress);

                                let failedBatches = 0;
                                const finishBatch = (batchIndex, failed) => {
                                    done[batchIndex] = true;
                                    if (failed) failedBatches++;
                                    batchProgress.failed = failedBatches;
                                    batchProgress.processed = done.filter(Boolean).length;
                                    updateBatchProgressAttributes(batchProgress);
                                };

                                // Process batches nearest the viewport first, with error recovery.
                                // (Paragraphs are independent for CG, so order is free.) The next
                                // batch is requested before this one is highlighted, so the
                                // offscreen document analyzes while the page is updated.
                                const requested = [];
                                const requestBatch = () => {
                                    const index = nextBatchIndex(batches, batches.map((_, i) => done[i] || requested[i]));
                                    if (index === -1) return null;
                                    requested[index] = true;
                                    const response = chrome.runtime.sendMessage({
                                        action: 'morph_analysis',
                                        text: batches[index].text,
                                        sourceUrl: window.location.href
                                    });
                                    response.catch(() => {}); // awaited below, unless the run is aborted
                                    return { index, response };
                                };
                                let next = requestBatch();
                                while (next) {
                                    const batchIndex = next.index;
                                    const pendingResponse = next.response;
                                    if (isEnhanceAborted(abortToken)) break;

                                    // Test-only hook: slow each batch so timing-dependent flows (e.g.
                                    // pausing mid-analysis) have a deterministic window. Re-check the
                                    // abort flag after the delay so a pause during it stops cleanly.
                                    const slowEnhanceMs = Number(document.documentElement?.dataset?.rltkTestSlowEnhance || 0);
                                    if (slowEnhanceMs > 0) {
                                        await new Promise(resolve => setTimeout(resolve, slowEnhanceMs));
                                        if (isEnhanceAborted(abortToken)) break;
                                    }

                                    const batch = batches[batchIndex];

                                    try {
                                        const response = await pendingResponse;
                                        if (isEnhanceAborted(abortToken)) break;
                                        next = requestBatch();

                                        if (response.success) {
                                            if (response.data && Array.isArray(response.data.warnings) && response.data.warnings.length > 0) {
                                                const warning = response.data.warnings[0];
                                                if (warning.type === 'cg3') {
                                                    window.RLTKAnalysisContext.cg3Failed = true;
                                                }
                                                notifyAnalysisIssue({
                                                    ...warning,
                                                    sourceUrl: window.location.href,
                                                    errorType: warning.type || 'cg3'
                                                }, analysisIssueId);
                                            }
                                            try {
                                                await activity.prepareBatch(getCohortArray(response.data));
                                                if (isEnhanceAborted(abortToken)) break;
                                                // Batches run out of order, so exercise spacing restarts in each.
                                                window.RLTKUtils.TokenSelector.reset();
                                                const { tokensHighlighted } = highlightBatch(batch, response.data, activity, nodeFilter, batchIndex * COHORT_INDEX_STRIDE);
                                                if (isReadingTutor) {
                                                    tokenCounts[batchIndex] = tokensHighlighted;
                                                    updateReadingTutorTokenCount();
                                                }
                                                finishBatch(batchIndex, false);
                                            } catch (highlightError) {
                                                console.error(`[RLTK] Batch ${batchIndex + 1}/${batches.length} highlight error:`, highlightError.message);
                                                finishBatch(batchIndex, true);
                                            }
                                        } else {
                                            console.error(`[RLTK] Batch ${batchIndex + 1}/${batches.length} analysis failed:`, response.error);
                                            notifyAnalysisIssue({
                                                errorMessage: response.error,
                                                message: response.error,
                                                sourceUrl: window.location.href,
                                                errorType: inferAnalysisIssueType(response.error)
                                            }, analysisIssueId);
                                            finishBatch(batchIndex, true);
                                        }
                                    } catch (batchError) {
                                        console.error(`[RLTK] Batch ${batchIndex + 1}/${batches.length} unexpected error:`, batchError.message);
                                        finishBatch(batchIndex, true);
                                        if (next?.index === batchIndex) next = requestBatch();
                                    }

                                }

                                const wasAborted = isEnhanceAborted(abortToken);
                                updateReadingTutorTokenCount();

                                batchProgress.processed = done.filter(Boolean).length;
                                batchProgress.failed = failedBatches;
                                // An aborted run (pause, tab switch, restore) is not "completed".
                                batchProgress.completed = !wasAborted;
                                batchProgress.aborted = wasAborted;
                                updateBatchProgressAttributes(batchProgress);
                                sendRootsSummaryIfReady(selections);
                            } catch (error) {
                                console.error('Batch processing error:', error.message);
                                const failedProgress = {
                                    total: 0,
                                    processed: 0,
                                    failed: 1,
                                    completed: true
                                };
                                updateBatchProgressAttributes(failedProgress);
                            }
                        })();

                        return false;
                    }

                    (async () => {
                        try {
                            if (isEnhanceAborted(abortToken)) {
                                sendResponse({ success: false, error: 'aborted' });
                                return;
                            }
                            const slowEnhanceMs = Number(document.documentElement?.dataset?.rltkTestSlowEnhance || 0);
                            if (slowEnhanceMs > 0) {
                                await new Promise(resolve => setTimeout(resolve, slowEnhanceMs));
                            }
                            // Create and prepare the activity upfront
                            const activity = window.ActivityFactory.createActivity(selections);
                            await activity.prepare();

                            if (isEnhanceAborted(abortToken)) {
                                sendResponse({ success: false, error: 'aborted' });
                                return;
                            }

                            const response = await chrome.runtime.sendMessage({
                                action: 'morph_analysis',
                                text: bodyText,
                                sourceUrl: window.location.href
                            });

                            if (isEnhanceAborted(abortToken)) {
                                sendResponse({ success: false, error: 'aborted' });
                                return;
                            }

                            if (response.success) {
                                if (response.data && Array.isArray(response.data.warnings) && response.data.warnings.length > 0) {
                                    const warning = response.data.warnings[0];
                                    if (warning.type === 'cg3') {
                                        window.RLTKAnalysisContext.cg3Failed = true;
                                    }
                                    notifyAnalysisIssue({
                                        ...warning,
                                        sourceUrl: window.location.href,
                                        errorType: warning.type || 'cg3'
                                    }, analysisIssueId);
                                }
                                await activity.prepareBatch(getCohortArray(response.data));
                                if (isEnhanceAborted(abortToken)) {
                                    sendResponse({ success: false, error: 'aborted' });
                                    return;
                                }
                                const tokenCount = highlightTextNodesWithActivity(cyrillicRoot, response.data, activity, rangeForUse);
                                if (isReadingTutor) {
                                    readingTutorMetadata.tokenCount = Number(tokenCount || 0);
                                    readingTutorMetadata.totalBatches = 1;
                                    readingTutorMetadata.processedBatches = 1;
                                }
                                sendRootsSummaryIfReady(selections);
                                sendResponse({ success: true });
                            } else {
                                console.error('Morphological analysis failed:', response.error);
                                notifyAnalysisIssue({
                                    errorMessage: response.error,
                                    message: response.error,
                                    sourceUrl: window.location.href,
                                    errorType: inferAnalysisIssueType(response.error)
                                }, analysisIssueId);
                                sendResponse({ success: false, error: response.error });
                            }
                        } catch (error) {
                            console.error('Error:', error.message);
                            notifyAnalysisIssue({
                                errorMessage: error.message,
                                message: error.message,
                                sourceUrl: window.location.href,
                                errorType: inferAnalysisIssueType(error.message)
                            }, analysisIssueId);
                            sendResponse({ success: false, error: error.message });
                        }
                    })();

                    return true; // Keep message channel open for async response
                }

            case 'abort':
                enhanceAbortToken += 1;
                sendResponse({ success: true });
                break;

            case 'restore':
                cleanup();
                sendResponse({ success: true });
                break;

            case 'get_selection_state':
                sendResponse({ success: true, hasSelection: hasNonEmptySelection() });
                break;

            case 'clear_selection':
                window.getSelection().removeAllRanges();
                sendResponse({ success: true });
                break;

            case 'set_selection_boundary_style': {
                // Remove any previous boundary markers.
                const existingBoundary = document.getElementById('rltk-selection-boundary-style');
                if (existingBoundary) existingBoundary.remove();
                document.querySelectorAll('.rltk-selection-boundary').forEach(el => {
                    el.classList.remove('rltk-selection-boundary');
                });

                // Walk up from each analyzed span to its nearest block-level ancestor
                // and mark that ancestor, so the border covers the whole paragraph/block.
                const BLOCK_DISPLAY = new Set([
                    'block', 'flex', 'grid', 'table', 'table-cell', 'table-caption', 'list-item'
                ]);
                const marked = new Set();
                document.querySelectorAll('.ʁ-reading-tutor').forEach(span => {
                    let el = span.parentElement;
                    while (el && el !== document.body) {
                        if (BLOCK_DISPLAY.has(getComputedStyle(el).display)) {
                            marked.add(el);
                            break;
                        }
                        el = el.parentElement;
                    }
                });
                marked.forEach(el => el.classList.add('rltk-selection-boundary'));

                if (marked.size > 0) {
                    const style = document.createElement('style');
                    style.id = 'rltk-selection-boundary-style';
                    style.textContent = '.rltk-selection-boundary { border-left: 3px solid orange; }';
                    document.head.appendChild(style);
                }
                sendResponse({ success: true });
                break;
            }

            case 'update_grammar_highlighter_styles':
                let style = document.getElementById('rltk-grammar-highlighter-styles');
                if (!style) {
                    style = document.createElement('style');
                    style.id = 'rltk-grammar-highlighter-styles';
                    document.head.appendChild(style);
                }
                style.textContent = request.css;
                sendResponse({ success: true });
                break;

            case 'clear_reading_tutor_selection': {
                const sel = window.__rltkReadingTutorSelection;
                // With an index, clear only if that word is still the one
                // selected (null: none was): a word clicked since stays.
                if ('index' in request && (sel?.index ?? null) !== request.index) {
                    sendResponse({ success: true });
                    break;
                }
                // A word can span several spans; clear the whole group by index.
                if (sel && sel.index !== null && sel.index !== undefined) {
                    window.RLTKUtils.getReadingTutorWordSpans(sel.index)
                        .forEach(el => el.classList.remove('ʁ-highlighted'));
                    sel.element = null;
                    sel.index = null;
                } else {
                    document.querySelectorAll('.ʁ-reading-tutor').forEach(el => el.classList.remove('ʁ-highlighted'));
                }
                sendResponse({ success: true });
                break;
            }

            case 'restore_reading_tutor_selection':
                if (request.index !== undefined && request.index !== null) {
                    const els = window.RLTKUtils.getReadingTutorWordSpans(request.index);
                    if (els.length) {
                        const sel = window.__rltkReadingTutorSelection;
                        if (sel && sel.index !== null && sel.index !== undefined && sel.index !== request.index) {
                            window.RLTKUtils.getReadingTutorWordSpans(sel.index)
                                .forEach(el => el.classList.remove('ʁ-highlighted'));
                        }
                        els.forEach(el => el.classList.add('ʁ-highlighted'));
                        window.__rltkReadingTutorSelection = window.__rltkReadingTutorSelection || { element: null, index: null };
                        window.__rltkReadingTutorSelection.element = els[0];
                        window.__rltkReadingTutorSelection.index = request.index;
                    }
                }
                sendResponse({ success: true });
                break;

            case 'set_token_selector_min_distance':
                if (window.RLTKUtils && window.RLTKUtils.TokenSelector && request.value !== undefined) {
                    window.RLTKUtils.TokenSelector.setMinDistance(Number(request.value));
                    sendResponse({ success: true });
                } else {
                    sendResponse({ success: false, error: 'TokenSelector unavailable' });
                }
                break;

            case 'set_span_click_override':
                forceSpanClickOverride = !!request.enabled;
                applySpanClickGuards(document);
                if (forceSpanClickOverride) {
                    applySpanClickOverrideStyles(document);
                } else {
                    resetAllSpanClickOverrides(document);
                }
                sendResponse({ success: true });
                break;

            case 'reading_tutor_watch':
                if (request.enabled) {
                    startReadingTutorObserver();
                } else {
                    stopReadingTutorObserver();
                }
                sendResponse({ success: true });
                break;

            case 'reading_tutor_ack_refresh':
                readingTutorLastHash = computeReadingTutorHash();
                sendResponse({ success: true });
                break;

            case 'reading_tutor_set_font':
                window.setReadingTutorFont(request.font);
                sendResponse({ success: true });
                break;

            case 'reading_tutor_set_stress':
                if (window.setReadingTutorStressMode) {
                    window.setReadingTutorStressMode(request.mode || 'none');
                }
                sendResponse({ success: true });
                break;

            default:
                // Handle unknown actions
                console.warn('Unknown action:', request.action);
                sendResponse({ success: false, error: 'Unknown action' });
                break;
        }
    });

    /**
     * Forms the offscreen generator gives for `input` (lemma+tags). Requests made
     * in the same task are sent together, in chunks, and each distinct input is
     * generated once per page; failures are not cached, so a later call retries.
     */
    const GENERATE_CHUNK_SIZE = 200;
    const generatedForms = new Map(); // `${mode}\n${input}` -> Promise of forms
    let pendingGenerations = [];

    function generateForms(input, modeOrUseStress = 'default') {
        // Handle legacy boolean argument
        const mode = typeof modeOrUseStress === 'boolean'
            ? (modeOrUseStress ? 'stress' : 'default')
            : modeOrUseStress;
        const key = `${mode}\n${input}`;
        if (!generatedForms.has(key)) {
            const forms = new Promise((resolve, reject) => {
                if (!pendingGenerations.length) queueMicrotask(sendPendingGenerations);
                pendingGenerations.push({ input, mode, resolve, reject });
            });
            forms.catch(() => {
                if (generatedForms.get(key) === forms) generatedForms.delete(key);
            });
            generatedForms.set(key, forms);
        }
        // A copy, so a caller can't change the cached forms.
        return generatedForms.get(key).then(forms => forms.slice());
    }

    // One chunk at a time, so analysis requests can run in between.
    async function sendPendingGenerations() {
        const requests = pendingGenerations;
        pendingGenerations = [];
        for (let i = 0; i < requests.length; i += GENERATE_CHUNK_SIZE) {
            const chunk = requests.slice(i, i + GENERATE_CHUNK_SIZE);
            try {
                const response = await chrome.runtime.sendMessage({
                    action: 'generate',
                    requests: chunk.map(({ input, mode }) => ({ input, mode }))
                });
                if (!response?.success) throw new Error(response?.error || 'Generation failed');
                chunk.forEach((request, j) => {
                    const forms = response.data[j];
                    if (forms) request.resolve(forms);
                    else request.reject(new Error(`Generation failed for ${request.input}`));
                });
            } catch (error) {
                console.error('Error generating forms:', error);
                chunk.forEach(request => request.reject(error));
            }
        }
    }

    // Make the function globally available
    window.generateForms = generateForms;

    document.addEventListener('selectionchange', () => {
        clearTimeout(selectionDebounceTimer);
        selectionDebounceTimer = setTimeout(notifySelectionState, 150);
    });

    let readingTutorObserver = null;
    let readingTutorObserverEnabled = false;
    let readingTutorMutationTimer = null;
    let readingTutorLastHash = null;
    let readingTutorForceDirty = false;

    function isRltkElement(node) {
        if (!(node instanceof Element)) return false;
        if (node.id && node.id.startsWith('rltk-')) return true;
        if (node.classList.contains('ʁ')) return true;
        for (const className of node.classList) {
            if (className.startsWith('rltk-') || className.startsWith('ʁ-')) {
                return true;
            }
        }
        if (node.closest('.ʁ')) return true;
        if (node.closest('[id^="rltk-"]')) return true;
        return false;
    }

    function isRltkNode(node) {
        if (!node) return false;
        if (node.nodeType === Node.TEXT_NODE) {
            return isRltkElement(node.parentElement);
        }
        return isRltkElement(node);
    }

    function isRltkMutation(mutation) {
        if (!mutation) return false;
        if (mutation.type === 'attributes' || mutation.type === 'characterData') {
            return isRltkNode(mutation.target);
        }
        if (mutation.type === 'childList') {
            if (isRltkNode(mutation.target)) return true;
            const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
            if (nodes.length === 0) return false;
            return nodes.every(node => isRltkNode(node));
        }
        return false;
    }

    function hasUnanalyzedCyrillicText(node) {
        if (!node) return false;
        if (node.nodeType === Node.TEXT_NODE) {
            if (isRltkNode(node)) return false;
            return CYRILLIC_REGEX.test(node.nodeValue || '');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return false;
        if (isRltkElement(node)) return false;
        const walker = document.createTreeWalker(
            node,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(textNode) {
                    if (shouldSkipNode(textNode)) return NodeFilter.FILTER_REJECT;
                    const parent = textNode.parentElement;
                    if (parent && (isRltkElement(parent) || parent.closest('.ʁ'))) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    if (CYRILLIC_REGEX.test(textNode.nodeValue || '')) {
                        return NodeFilter.FILTER_ACCEPT;
                    }
                    return NodeFilter.FILTER_SKIP;
                }
            }
        );
        return !!walker.nextNode();
    }

    function mutationAffectsUnanalyzedCyrillic(mutation) {
        if (!mutation) return false;
        if (mutation.type === 'characterData' || mutation.type === 'attributes') {
            return hasUnanalyzedCyrillicText(mutation.target);
        }
        if (mutation.type === 'childList') {
            const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
            if (nodes.some(node => hasUnanalyzedCyrillicText(node))) return true;
            return hasUnanalyzedCyrillicText(mutation.target);
        }
        return false;
    }

    function computeReadingTutorHash() {
        const text = document.body ? (document.body.textContent || '') : '';
        const normalized = text.replace(/\s+/g, ' ').trim();
        return computeTextHash(normalized);
    }

    function notifyReadingTutorDirty(hash) {
        if (!chrome.runtime?.id) return;
        try {
            chrome.runtime.sendMessage({ action: 'reading_tutor_dirty', hash }).catch(() => {});
        } catch (e) {
            // ignore
        }
    }

    function notifyReadingTutorBatchProgress(progress) {
        if (!chrome.runtime?.id) return;
        try {
            chrome.runtime.sendMessage({ action: 'reading_tutor_batch_progress', progress }).catch(() => {});
        } catch (e) {
            // ignore
        }
    }

    function scheduleReadingTutorDirtyCheck() {
        if (!readingTutorObserverEnabled) return;
        if (readingTutorMutationTimer) {
            clearTimeout(readingTutorMutationTimer);
        }
        readingTutorMutationTimer = setTimeout(() => {
            if (!readingTutorObserverEnabled) return;
            const nextHash = computeReadingTutorHash();
            readingTutorMetadata.validationHash = nextHash || null;
            if (!readingTutorLastHash) {
                readingTutorLastHash = nextHash;
                readingTutorForceDirty = false;
                return;
            }
            // "Dirty" should mean the page has Cyrillic text that still needs
            // analysis. A full re-analysis mutates the DOM heavily (and an
            // attribute mutation can flip forceDirty), which previously latched
            // a spurious "Changes detected" immediately after a clean refresh —
            // a real user-facing bug and a test flake. This check is debounced
            // 600ms, so it runs after analysis mutations settle: if nothing is
            // left unanalyzed, re-baseline and stay clean instead of firing.
            if (!hasUnanalyzedCyrillicText(document.body)) {
                readingTutorLastHash = nextHash;
                readingTutorForceDirty = false;
                return;
            }
            if (readingTutorForceDirty) {
                readingTutorLastHash = nextHash;
                readingTutorForceDirty = false;
                notifyReadingTutorDirty(nextHash);
                return;
            }
            if (nextHash && nextHash !== readingTutorLastHash) {
                readingTutorLastHash = nextHash;
                notifyReadingTutorDirty(nextHash);
            }
        }, 600);
    }

    function startReadingTutorObserver() {
        if (readingTutorObserver) return;
        readingTutorObserverEnabled = true;
        readingTutorLastHash = computeReadingTutorHash();
        readingTutorMetadata.validationHash = readingTutorLastHash || null;
        readingTutorObserver = new MutationObserver((mutations) => {
            let hasRelevantMutation = false;
            for (const mutation of mutations) {
                if (isRltkMutation(mutation)) {
                    continue;
                }
                if (!mutationAffectsUnanalyzedCyrillic(mutation)) {
                    continue;
                }
                hasRelevantMutation = true;
                if (mutation.type === 'attributes') {
                    readingTutorForceDirty = true;
                }
            }
            if (hasRelevantMutation) {
                scheduleReadingTutorDirtyCheck();
            }
        });
        readingTutorObserver.observe(document.documentElement, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'aria-expanded']
        });
    }

    function stopReadingTutorObserver() {
        readingTutorObserverEnabled = false;
        if (readingTutorObserver) {
            readingTutorObserver.disconnect();
            readingTutorObserver = null;
        }
        if (readingTutorMutationTimer) {
            clearTimeout(readingTutorMutationTimer);
            readingTutorMutationTimer = null;
        }
    }

    let forceSpanClickOverride = false;

    function getInteractiveAncestor(span) {
        if (!(span instanceof Element)) return null;
        return span.closest('a, button, [role="button"], [role="link"]');
    }

    function applyPointerOverride(element) {
        if (!(element instanceof Element)) return;
        if (!element.__rltkOverrideCount) {
            element.__rltkOverrideCount = 0;
            element.__rltkPointerEventsBackup = element.style.pointerEvents;
        }
        element.__rltkOverrideCount += 1;
        element.style.pointerEvents = 'none';
    }

    function removePointerOverride(element) {
        if (!(element instanceof Element)) return;
        if (!element.__rltkOverrideCount) return;
        element.__rltkOverrideCount -= 1;
        if (element.__rltkOverrideCount <= 0) {
            element.style.pointerEvents = element.__rltkPointerEventsBackup || '';
            element.__rltkOverrideCount = 0;
        }
    }

    function findBlockingInteractiveElements(span, ancestor) {
        if (!(span instanceof Element)) return [];
        if (!document.elementFromPoint) return [];

        const rect = span.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return [];

        const pad = Math.min(4, Math.floor(Math.min(rect.width, rect.height) / 2));
        const points = [
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
            [rect.left + pad, rect.top + pad],
            [rect.right - pad, rect.bottom - pad]
        ];

        const blockers = new Set();
        points.forEach(([x, y]) => {
            if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return;
            const hit = document.elementFromPoint(x, y);
            if (!hit || hit === span || span.contains(hit)) return;

            const interactive = hit.closest('a, button, [role="button"], [role="link"]');
            if (!interactive) return;
            if (interactive === ancestor) return;
            if (interactive.contains(span)) return;
            blockers.add(interactive);
        });

        return Array.from(blockers);
    }

    function applySpanClickOverride(span) {
        if (!(span instanceof Element)) return;
        const ancestor = getInteractiveAncestor(span);
        const blockers = findBlockingInteractiveElements(span, ancestor);

        if (span.__rltkOverrideApplied) {
            if (span.__rltkOverrideAncestor && span.__rltkOverrideAncestor !== ancestor) {
                removePointerOverride(span.__rltkOverrideAncestor);
            }
            if (Array.isArray(span.__rltkOverrideBlockers)) {
                span.__rltkOverrideBlockers.forEach(removePointerOverride);
            }
        }

        if (ancestor) {
            applyPointerOverride(ancestor);
        }
        blockers.forEach(applyPointerOverride);

        span.style.pointerEvents = 'auto';
        span.__rltkOverrideApplied = true;
        span.__rltkOverrideAncestor = ancestor || null;
        span.__rltkOverrideBlockers = blockers;
    }

    function removeSpanClickOverride(span) {
        if (!span.__rltkOverrideApplied) return;
        const ancestor = span.__rltkOverrideAncestor || getInteractiveAncestor(span);
        if (ancestor) {
            removePointerOverride(ancestor);
        }
        if (Array.isArray(span.__rltkOverrideBlockers)) {
            span.__rltkOverrideBlockers.forEach(removePointerOverride);
        }
        span.style.pointerEvents = '';
        span.__rltkOverrideApplied = false;
        span.__rltkOverrideAncestor = null;
        span.__rltkOverrideBlockers = [];
    }

    function shouldGuardSpanClick(span) {
        return forceSpanClickOverride || !!span.__rltkTranscriptSpanGuard;
    }

    function attachSpanClickGuard(span) {
        if (!(span instanceof Element)) return;
        if (span.__rltkSpanClickGuardInstalled) return;
        span.__rltkSpanClickGuardInstalled = true;
        span.addEventListener('click', (event) => {
            if (shouldGuardSpanClick(span)) {
                event.stopPropagation();
                if (forceSpanClickOverride) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                }
            }
        });
    }

    function applySpanClickGuards(root = document) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        root.querySelectorAll('.ʁ').forEach(attachSpanClickGuard);
    }

    function applySpanClickOverrideStyles(root = document) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        root.querySelectorAll('.ʁ').forEach(span => {
            if (!(span instanceof Element)) return;
            if (forceSpanClickOverride) {
                applySpanClickOverride(span);
            } else {
                removeSpanClickOverride(span);
            }
        });
    }

    function resetAllSpanClickOverrides(root = document) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        const nodes = root.querySelectorAll('*');
        nodes.forEach(node => {
            if (!(node instanceof Element)) return;
            if (node.__rltkOverrideCount) {
                node.style.pointerEvents = node.__rltkPointerEventsBackup || '';
                node.__rltkOverrideCount = 0;
            }
        });
        root.querySelectorAll('.ʁ').forEach(span => {
            if (!(span instanceof Element)) return;
            span.style.pointerEvents = '';
            span.__rltkOverrideApplied = false;
            span.__rltkOverrideAncestor = null;
            span.__rltkOverrideBlockers = [];
        });
    }

    function installSpanClickGuardObserver() {
        if (document.__rltkSpanGuardObserver) return;
        applySpanClickGuards(document);

        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                mutation.addedNodes.forEach((node) => {
                    if (!(node instanceof Element)) return;
                    if (node.classList && node.classList.contains('ʁ')) {
                        attachSpanClickGuard(node);
                        if (forceSpanClickOverride) {
                            applySpanClickOverride(node);
                        }
                        return;
                    }
                    applySpanClickGuards(node);
                    if (forceSpanClickOverride) {
                        applySpanClickOverrideStyles(node);
                    }
                });
            }
        });

        document.__rltkSpanGuardObserver = observer;
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    function findYouTubeTranscriptRoot() {
        return document.querySelector('ytd-transcript-renderer');
    }

    function installYouTubeTranscriptGuards() {
        const root = findYouTubeTranscriptRoot();
        if (!root) {
            // Wait for a transcript to appear only on YouTube itself.
            if (/(^|\.)youtube\.com$/.test(location.hostname) && !document.__rltkTranscriptRootObserver) {
                const observer = new MutationObserver(() => {
                    const found = findYouTubeTranscriptRoot();
                    if (found) {
                        observer.disconnect();
                        document.__rltkTranscriptRootObserver = null;
                        installYouTubeTranscriptGuards();
                    }
                });
                document.__rltkTranscriptRootObserver = observer;
                observer.observe(document.documentElement, { childList: true, subtree: true });
            }
            return;
        }

        if (root.__rltkTranscriptGuardInstalled) return;

        root.__rltkTranscriptGuardInstalled = true;

        const markTranscriptSpans = () => {
            const spans = root.querySelectorAll('.ʁ');
            spans.forEach(span => {
                if (!(span instanceof Element)) return;
                span.__rltkTranscriptSpanGuard = true;
                attachSpanClickGuard(span);
            });
        };

        markTranscriptSpans();

        const observer = new MutationObserver(() => markTranscriptSpans());
        observer.observe(root, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', installSpanClickGuardObserver, { once: true });
        document.addEventListener('DOMContentLoaded', installYouTubeTranscriptGuards, { once: true });
    } else {
        installSpanClickGuardObserver();
        installYouTubeTranscriptGuards();
    }

})();

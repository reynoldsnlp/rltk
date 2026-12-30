/**
 * Offscreen Document Script for RLTK Extension
 *
 * This script runs in an offscreen document to handle heavy computational tasks
 * that are not allowed or are inefficient in the service worker.
 * It handles:
 * 1. Loading and initializing WASM modules for HFST (Helsinki Finite-State Technology) and CG3 (Constraint Grammar).
 * 2. Loading linguistic models (transducers, grammars, JSON maps).
 * 3. Performing morphological analysis and disambiguation of text.
 * 4. Generating word forms (inflection) and stress patterns.
 */

let hfst = null;  // the hfst-rs runtime (@divvun/hfst), loaded by initHfst()
let cg3 = null;
const cg3GrammarPath = '/disambiguator.cg3'; // wasm FS path for default CG3 grammar
let cg3Grammar = 0; // compiled default CG3 grammar (0 = not loaded)
let cg3Applicator = 0; // shared CG3 applicator for cg3Grammar (0 = not created)
let tokenizer = null;  // DHFST tokenizer (also provides morphological analysis)
let generator = null;
let stressGenerator = null;
let g2p = null;
let l2Analyser = null;
// Tokenizer output: GiellaCG cohorts with every reading and its weight.
const tokenizeOptions = { printAll: true, printWeights: true, dedupe: true, hackUncompose: true };
let initializationPromise = null; // Track initialization state

function normalizeCohortArray(cohorts) {
    if (!Array.isArray(cohorts)) return [];
    return cohorts.map((cohort) => {
        if (!cohort || typeof cohort !== 'object') return cohort;
        if (!cohort.rs && Array.isArray(cohort.r)) {
            return { ...cohort, rs: cohort.r };
        }
        return cohort;
    });
}

/**
 * Creates a detailed error object with context for WASM failures.
 * Logs full context to console while returning a user-friendly message.
 */
function createWasmError(operation, error, context = {}) {
    const inputPreview = context.input
        ? (context.input.length > 200 ? context.input.substring(0, 200) + '...' : context.input)
        : 'N/A';
    const fullInput = context.input || 'N/A';

    // Log detailed info to console for developers
    console.error(`WASM Error during ${operation}:`, {
        error: error.message || error,
        stack: error.stack,
        sourceUrl: context.sourceUrl || 'unknown',
        inputLength: context.input ? context.input.length : 0,
        inputPreview: inputPreview,
        fullInput: fullInput,
        timestamp: new Date().toISOString()
    });

    // Return a user-friendly error that hints at where to look
    const isMemoryError = error.message && error.message.includes('memory');
    const userMessage = isMemoryError
        ? `Processing failed: WASM memory error during ${operation}. The text may be too long or contain problematic content. Check the offscreen console (chrome-extension://[id]/rltk/offscreen.html) for details.`
        : `Processing failed during ${operation}: ${error.message || error}. Check the offscreen console for details.`;

    return new Error(userMessage);
}

// RLTKCG3Batch comes from utils/cg3-batch.js, which offscreen.html always loads.
function runCg3Disambiguation(input, options = {}) {
    return RLTKCG3Batch.runCg3WithRecursiveSplit(input, (chunk) => vislcg3(chunk, options));
}

// CG3F_TRACE (cg3.h): keep removed readings in the output as `;`-prefixed lines and
// append the rule that touched each reading as a tag, e.g. "SELECT:" or "REMOVE:42".
const CG3F_TRACE = 1 << 7;
const TRACE_TAG_RE = /\s+[A-Z][A-Z-]*:\S*/g;

/**
 * Splits traced CG3 output into the kept-readings stream (trace tags stripped) and,
 * per cohort, the readings CG removed (as { l, ts, rule }: JSONL-style readings plus
 * the trace tags of the rule that removed them).
 */
function splitCg3Trace(output) {
    const kept = [];
    const removed = [];
    for (const line of output.split('\n')) {
        if (/^"<.*>"$/.test(line)) removed.push([]);
        const deleted = line.match(/^;\t+"(.*)"(.*)$/);
        if (deleted) {
            const ts = deleted[2].replace(TRACE_TAG_RE, '').trim().split(/\s+/).filter(Boolean);
            // The rule that removed it, e.g. "REMOVE:557" (its line in the grammar).
            // The current libcg3.wasm prints no line number: "REMOVE:".
            const rule = (deleted[2].match(TRACE_TAG_RE) || []).map(tag => tag.trim()).join(' ');
            if (removed.length) removed[removed.length - 1].push({ l: deleted[1], ts, rule });
            continue;
        }
        kept.push(line.startsWith('\t') ? line.replace(TRACE_TAG_RE, '') : line);
    }
    return { kept: kept.join('\n'), removed };
}

const models = {
    imperfectiveToPerfectiveVerbMap: null,
    perfectiveToImperfectiveVerbMap: null,
    lemmaToExemplarMap: null,
    'openrussian-translations-eng': null,
    adjectivesToExcludeFromParticiples: null,
    Sharoff_frqc_lempos_freq: null
};

// The aspect maps' keys are mostly stressed, but analyzer lemmas are not, so
// they are looked up by the unstressed lemma. An exact unstressed key wins
// over a stressed duplicate. Values keep their stress for display.
function unstressKeys(map) {
    const out = {};
    for (const [key, value] of Object.entries(map)) {
        const bare = key.replace(/[\u0300\u0301]/g, '');
        if (!Object.hasOwn(out, bare) || key === bare) out[bare] = value;
    }
    return out;
}
const modelTransforms = {
    imperfectiveToPerfectiveVerbMap: unstressKeys,
    perfectiveToImperfectiveVerbMap: unstressKeys
};

/**
 * Loads a JSON model file from the extension resources.
 * Caches the result in the `models` object.
 */
async function loadJson(modelName) {
    if (models[modelName]) return models[modelName];

    console.log(`Loading JSON: ${modelName}...`);
    const url = chrome.runtime.getURL(`rltk/resources/models/${modelName}.json`);
    const response = await fetch(url).catch(() => {
        throw new Error(`Failed to fetch ${modelName} from ${url}`);
    });
    if (!response.ok) throw new Error(`Failed to fetch ${modelName} (${response.status}) from ${url}`);
    const model = await response.json();
    models[modelName] = modelTransforms[modelName] ? modelTransforms[modelName](model) : model;
    console.log(`JSON ${modelName} loaded.`);
    return models[modelName];
}

/**
 * Resolves the candidate URLs for a model file.
 *
 * In the extension this is a single chrome-extension:// URL (local resource).
 * The companion website overrides `self.RLTK_RESOLVE_MODEL` to return an
 * ordered array of remote URLs (with fallbacks) for the large gitignored
 * binaries that cannot be served from GitHub Pages.
 */
function resolveModelUrls(path) {
    const basename = path.split('/').pop();
    if (typeof self !== 'undefined' && typeof self.RLTK_RESOLVE_MODEL === 'function') {
        const urls = self.RLTK_RESOLVE_MODEL(basename);
        if (Array.isArray(urls) && urls.length) return urls;
    }
    return [chrome.runtime.getURL(path)];
}

// Only the website (which sets self.RLTK_RESOLVE_MODEL) shows model-loading status.
function reportsModelStatus() {
    return typeof self.RLTK_RESOLVE_MODEL === 'function';
}

/**
 * Tells the website's model-loading status UI about download progress or a
 * failure. The extension sends nothing.
 */
function reportModelStatus(message) {
    if (!reportsModelStatus()) return;
    chrome.runtime.sendMessage(message).catch(() => {});
}

function reportModelProgress(name, loaded, total) {
    reportModelStatus({ action: 'model_progress', name, loaded, total });
}

function reportModelError(name, message) {
    reportModelStatus({ action: 'model_error', name, message: String(message || '') });
}

/**
 * Fetches a single URL's bytes. Models are large (the L2 analyser is ~150 MB), so
 * the body is held only once: read whole when no progress is reported (the
 * extension), or streamed into one buffer sized from Content-Length, which grows
 * only if that size is missing or wrong.
 */
async function fetchModelBytes(url, name) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${url}`);
    }
    if (!reportsModelStatus() || !response.body) {
        return new Uint8Array(await response.arrayBuffer());
    }

    const total = Number(response.headers.get('Content-Length')) || 0;
    const reader = response.body.getReader();
    let buf = new Uint8Array(total || 1024 * 1024);
    let loaded = 0;
    let lastReported = 0;
    const step = 1024 * 1024; // report at most every 1MB
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (loaded + value.length > buf.length) {
            const bigger = new Uint8Array(Math.max(buf.length * 2, loaded + value.length));
            bigger.set(buf.subarray(0, loaded));
            buf = bigger;
        }
        buf.set(value, loaded);
        loaded += value.length;
        if (loaded - lastReported >= step || (total && loaded >= total)) {
            lastReported = loaded;
            reportModelProgress(name, loaded, total);
        }
    }
    return loaded === buf.length ? buf : buf.slice(0, loaded);
}

/**
 * Loads a model file's bytes, trying each candidate URL in order and (for
 * remote http(s) URLs) persisting successful downloads in the Cache API so
 * reloads don't re-download. Cache logic no-ops for chrome-extension:// URLs.
 */
async function loadModelBytes(path) {
    const name = path.split('/').pop();
    const urls = resolveModelUrls(path);

    // Register this model as pending the moment loading begins, before the first
    // byte arrives. This makes the status UI appear immediately (and show the
    // model's expected size) even on slow connections or while waiting on TTFB —
    // otherwise nothing is shown until streaming starts, and a failed fetch
    // (CORS / network / 404) would never produce any progress event at all.
    reportModelProgress(name, 0, 0);

    console.log(`[RLTK model] "${name}": loading — ${urls.length} candidate URL(s) in order:`, urls);

    let cache = null;
    if (typeof caches !== 'undefined' && urls.some(u => /^https?:/i.test(u))) {
        try { cache = await caches.open('rltk-models'); } catch (e) { cache = null; }
    }

    let lastError = null;
    for (let i = 0; i < urls.length; i++) {
        const url = urls[i];
        const attempt = `[RLTK model] "${name}" [${i + 1}/${urls.length}]`;
        const isHttp = /^https?:/i.test(url);
        try {
            if (cache && isHttp) {
                const cached = await cache.match(url);
                if (cached) {
                    console.log(`${attempt}: cache HIT — ${url}`);
                    reportModelProgress(name, 1, 1);
                    return new Uint8Array(await cached.arrayBuffer());
                }
            }
            console.log(`${attempt}: fetching — ${url}`);
            const bytes = await fetchModelBytes(url, name);
            if (cache && isHttp) {
                try { await cache.put(url, new Response(bytes)); } catch (e) { /* quota — ignore */ }
            }
            console.log(`${attempt}: SUCCESS — ${url}`);
            return bytes;
        } catch (error) {
            lastError = error;
            // Per-URL failures are expected (fallback chain) — log but stay quiet
            // in the UI. Only surface an error once EVERY candidate has failed.
            console.warn(`${attempt}: FAILED — ${url}:`, error.message);
        }
    }
    const finalError = lastError || new Error(`Failed to load model ${name}`);
    console.error(`[RLTK model] "${name}": ALL ${urls.length} candidate URL(s) failed. Last error: ${finalError.message}`, urls);
    reportModelError(name, finalError.message);
    throw new Error(`Failed to load model ${name}: ${finalError.message}`);
}

// Emscripten locateFile for the CG3 module: load the .wasm from the extension.
function locateWasm(path, scriptDirectory) {
    return path.endsWith('.wasm') ? chrome.runtime.getURL('rltk/resources/js/' + path) : scriptDirectory + path;
}

// hfst-rs copies a model's bytes into its own memory, so they are garbage once
// read. Its optimised lookup is the fastest, but gives nothing for characters
// outside the alphabet, which g2p passes through, so g2p uses `readTransducer`.
async function loadTransducer(path, read = hfst.readOptimisedTransducer) {
    return read(await loadModelBytes(path));
}

// Lookup results in libhfst's order, lightest first and then by output symbols,
// so that the first of several forms stays the one libhfst gave first.
function byWeightAndSymbols(a, b) {
    if (a.weight !== b.weight) return a.weight - b.weight;
    for (let i = 0; i < Math.min(a.symbols.length, b.symbols.length); i++) {
        if (a.symbols[i] !== b.symbols[i]) return a.symbols[i] < b.symbols[i] ? -1 : 1;
    }
    return a.symbols.length - b.symbols.length;
}

/**
 * Initializes the HFST WASM module and loads the primary transducers. Safe to
 * call again after a failure: it only loads what is still missing.
 */
async function initHfst() {
    if (!hfst) {
        // hfst-rs is ES modules; import() resolves the path against this script.
        const module = await import('./resources/js/hfst-rs/index.js');
        await module.init();
        hfst = module;
    }

    // Load in parallel. g2p and the L2 analyser are intentionally excluded — they
    // load on demand (ensureG2p / ensureL2Analyser). allSettled (not all) so a
    // retry never starts a second copy of a load that is still in flight.
    const results = await Promise.allSettled([
        generator || loadTransducer("rltk/resources/models/generator-gt-norm.hfstol").then(t => { generator = t; }),
        stressGenerator || loadTransducer("rltk/resources/models/generator-gt-norm.accented.hfstol").then(t => { stressGenerator = t; }),
        tokenizer || loadModelBytes("rltk/resources/models/tokeniser-disamb-gt-desc.dhfst").then(bytes => {
            tokenizer = hfst.readTokeniser(bytes);
        })
    ]);
    const failure = results.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
}

// On-demand loaders for the models excluded from the primary batch. Each is
// idempotent and guarded so concurrent callers share a single load.
let g2pInitPromise = null;
async function ensureG2p() {
    if (g2p) return;
    if (g2pInitPromise) return g2pInitPromise;
    g2pInitPromise = (async () => {
        if (!hfst) await initWasmTools();
        g2p = await loadTransducer("rltk/resources/models/g2p.hfstol", hfst.readTransducer);
    })().catch((e) => { g2pInitPromise = null; throw e; });
    return g2pInitPromise;
}

let l2InitPromise = null;
async function ensureL2Analyser() {
    if (l2Analyser) return;
    if (l2InitPromise) return l2InitPromise;
    l2InitPromise = (async () => {
        if (!hfst) await initWasmTools();
        l2Analyser = await loadTransducer("rltk/resources/models/analyser-gt-desc-L2.hfstol");
    })().catch((e) => { l2InitPromise = null; throw e; });
    return l2InitPromise;
}

/**
 * Initializes the CG3 WASM module, loads the default grammar, and creates the
 * shared applicator. Safe to call again after a failure.
 */
async function initCg3() {
    if (!cg3) cg3 = await createCG3Module({ locateFile: locateWasm });
    if (!cg3Applicator) {
        const bytes = await loadModelBytes('rltk/resources/models/disambiguator.cg3');
        cg3.FS.writeFile(cg3GrammarPath, new TextDecoder().decode(bytes), { encoding: 'utf8' });
        createCg3Applicator();
    }
}

// Compiles the default grammar once; the applicator is reused for every run.
function createCg3Applicator() {
    cg3Grammar = cg3.cwrap('cg3_grammar_load', 'number', ['string'])(cg3GrammarPath);
    if (!cg3Grammar) throw new Error('Failed to load CG3 grammar');
    cg3Applicator = cg3.cwrap('cg3_applicator_create', 'number', ['number'])(cg3Grammar);
    if (!cg3Applicator) throw new Error('Failed to create CG3 applicator');
}

// The applicator does not own the grammar, so both are freed (applicator first).
function freeCg3Applicator() {
    try {
        cg3.cwrap('cg3_applicator_free', null, ['number'])(cg3Applicator);
        cg3.cwrap('cg3_grammar_free', null, ['number'])(cg3Grammar);
    } catch (error) {
        console.warn('Failed to free CG3 applicator/grammar:', error);
    }
    cg3Applicator = 0;
    cg3Grammar = 0;
}

/**
 * Loads everything analysis needs. Concurrent callers share one attempt; a
 * failed attempt is forgotten so the next request retries.
 */
function initWasmTools() {
    // g2p and the L2 analyser are NOT part of the primary batch — they are loaded
    // on demand (see ensureG2p / ensureL2Analyser) because g2p is only used by the
    // phonetics activity and the L2 analyser (the largest model) only by the
    // Writing tutor.
    if (!initializationPromise) {
        initializationPromise = (async () => {
            await initHfst();
            await initCg3();
        })().catch((error) => {
            console.error('Failed to initialize WASM modules:', error);
            initializationPromise = null;
            throw error;
        });
    }
    return initializationPromise;
}

/**
 * Runs a libcg3 file-to-file function `fn(handle, inPath, outPath)` on a string.
 * Synchronous, so fixed temp paths can't collide.
 */
function runCg3OnText(fn, handle, input) {
    const inPath = '/tmp/cg3.in';
    const outPath = '/tmp/cg3.out';
    try {
        cg3.FS.writeFile(inPath, input, { encoding: 'utf8' });
        cg3.cwrap(fn, null, ['number', 'string', 'string'])(handle, inPath, outPath);
        return cg3.FS.readFile(outPath, { encoding: 'utf8' });
    } finally {
        for (const path of [inPath, outPath]) {
            try { cg3.FS.unlink(path); } catch (e) { /* never created */ }
        }
    }
}

function vislcg3(input, { trace = false } = {}) {
    if (!cg3) throw new Error('CG3 module not initialized');
    // Rebuilt after a failure (see below).
    if (!cg3Applicator) createCg3Applicator();
    cg3.cwrap('cg3_applicator_setflags', null, ['number', 'number'])(cg3Applicator, trace ? CG3F_TRACE : 0);
    try {
        return runCg3OnText('cg3_run_grammar_on_text_fns', cg3Applicator, input);
    } catch (error) {
        // A WASM trap (e.g. "memory access out of bounds") can leave the
        // applicator corrupt, so free it and build a new one on the next call.
        freeCg3Applicator();
        throw error;
    }
}

// CG3 stream formats (cg3.h cg3_sformat).
const CG3SF_CG = 1;
const CG3SF_JSONL = 7;

function cgToJsonl(input) {
    if (!cg3) throw new Error('CG3 module not initialized');
    const converter = cg3.cwrap('cg3_sconverter_create', 'number', ['number', 'number'])(CG3SF_CG, CG3SF_JSONL);
    if (!converter) throw new Error('Failed to create format converter');
    try {
        return runCg3OnText('cg3_sconverter_run_fns', converter, input);
    } finally {
        cg3.cwrap('cg3_sconverter_free', null, ['number'])(converter);
    }
}

async function handleMorphAnalysisRequest(text, context = {}) {
    if (!tokenizer) {
        throw new Error('Tokenizer/analyzer not initialized');
    }

    const requestContext = { ...context, input: text };
    const warnings = [];

    let ambigOutput;
    try {
        ambigOutput = tokenizer.format(text, 'giella-cg', tokenizeOptions);
    } catch (error) {
        throw createWasmError('tokenization (HFST)', error, requestContext);
    }

    let disambigArray;
    try {
        const { kept, removed } = splitCg3Trace(await runCg3Disambiguation(ambigOutput, { trace: true }));
        disambigArray = normalizeCohortArray(await jsonlToJsonArray(cgToJsonl(kept)));
        // JSONL also emits word-less entries (e.g. for leading whitespace), so
        // pair the per-cohort removed readings with the word cohorts only.
        const wordCohorts = disambigArray.filter(cohort => cohort && cohort.w !== undefined);
        if (removed.length === wordCohorts.length) {
            wordCohorts.forEach((cohort, i) => { cohort.removed = removed[i]; });
        }
    } catch (error) {
        const cg3Error = createWasmError('disambiguation (CG3)', error, { ...requestContext, input: ambigOutput });
        warnings.push({
            type: 'cg3',
            stage: 'disambiguation (CG3)',
            message: cg3Error.message,
            sourceUrl: requestContext.sourceUrl || 'unknown',
            inputLength: ambigOutput.length
        });
        // Fall back to the ambiguous analysis (all readings).
        try {
            disambigArray = normalizeCohortArray(await jsonlToJsonArray(cgToJsonl(ambigOutput)));
        } catch (conversionError) {
            throw createWasmError('format conversion (ambiguous)', conversionError, { ...requestContext, input: ambigOutput });
        }
    }

    // disambigArray holds the ambiguous analysis when CG3 failed (see warnings).
    return {
        "disambigArray": disambigArray,
        ...(warnings.length ? { warnings } : {})
    };
}

async function jsonlToJsonArray(jsonlString) {
    if (!jsonlString) {
        console.warn('Empty or null JSONL string received');
        return [];
    }

    const lines = jsonlString.trim().split('\n');
    const jsonArray = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        try {
            const jsonObject = JSON.parse(line);
            jsonArray.push(jsonObject);
        } catch (error) {
            console.error(`Error parsing JSON line ${i}: ${line.substring(0, 50)}...`, error);
        }
    }
    return jsonArray;
}

// TODO: Compile a separate L2 tokenizer instead of using the standard one + L2 analyser.
function formatForCg3(token, analyses) {
    let output = `"<${token}>"\n`;
    const seen = new Set();

    for (const analysis of analyses) {
        const analysisString = analysis.output;
        // analysisString is like "lemma+Tag+Tag"

        // Simple heuristic: split by '+'
        const parts = analysisString.split('+');
        const lemma = parts[0];
        const tags = parts.slice(1);

        // Construct line: 	"lemma" Tag Tag
        const line = `\t"${lemma}" ${tags.join(' ')}`;

        if (!seen.has(line)) {
            output += line + '\n';
            seen.add(line);
        }
    }

    // If no analyses, add unknown tag?
    if (analyses.length === 0) {
        output += `\t"${token}"\n`;
    }

    return output;
}

async function analyzeL2(text) {
    if (!tokenizer || !l2Analyser || !generator || !cg3) {
        throw new Error('Tools not initialized');
    }

    // 1. Tokenize
    const tokenizedOutput = tokenizer.format(text, 'giella-cg', tokenizeOptions);

    // Parse tokens from GiellaCG output
    const tokens = [];
    const lines = tokenizedOutput.split('\n');

    for (const line of lines) {
        const match = line.match(/^"<(.+)>"$/);
        if (match) {
            tokens.push(match[1]);
        }
    }

    // 2. Analyze each token with L2 analyzer and prepare CG3 input
    let cg3Input = '';

    for (const tokenText of tokens) {
        if (!tokenText) continue;

        const analyses = l2Analyser.lookup(tokenText);
        cg3Input += formatForCg3(tokenText, analyses);
    }

    // 3. Disambiguate with CG3
    let cg3Output = '';
    try {
        cg3Output = await runCg3Disambiguation(cg3Input);
    } catch (e) {
        console.error("CG3 failed, falling back to raw analyses", e);
        cg3Output = cg3Input;
    }

    // 4. Parse CG3 output and generate corrections
    const results = [];
    const cg3Lines = cg3Output.split('\n');

    let currentToken = null;
    let currentReadings = [];

    for (const line of cg3Lines) {
        const tokenMatch = line.match(/^"<(.+)>"$/);
        if (tokenMatch) {
            if (currentToken) {
                results.push(await processTokenReadings(currentToken, currentReadings));
            }
            currentToken = tokenMatch[1];
            currentReadings = [];
        } else if (line.trim().startsWith('"')) {
            const readingMatch = line.match(/^\s*"([^"]+)"\s+(.*)$/);
            if (readingMatch) {
                const lemma = readingMatch[1];
                let tagsStr = readingMatch[2];
                tagsStr = tagsStr.replace(/<W:[^>]+>/g, '').trim();
                const tags = tagsStr.split(/\s+/);
                currentReadings.push({ lemma, tags });
            }
        }
    }
    if (currentToken) {
        results.push(await processTokenReadings(currentToken, currentReadings));
    }

    return results;
}

async function processTokenReadings(tokenText, readings) {
    // If any reading is valid (no error tags), then the word is considered correct.
    const hasValidReading = readings.some(r => !r.tags.some(t => t.startsWith('Err/')));
    if (hasValidReading) {
        return {
            text: tokenText,
            isError: false,
            errorData: null
        };
    }

    let isError = false;
    const errorData = [];
    const seenSignatures = new Set();

    // Load frequency dict (POS-aware: keyed by lemma+canonical-POS)
    const freqDict = await loadJson('Sharoff_frqc_lempos_freq');
    const freqOf = (r) => {
        const key = (typeof RLTK_FREQ !== 'undefined') ? RLTK_FREQ.freqKey(r.lemma, (r.tags || [])[0]) : null;
        return key ? (freqDict[key] || 0) : 0;
    };

    // Sort readings by frequency
    readings.sort((a, b) => freqOf(b) - freqOf(a));

    for (const reading of readings) {
        const l2ErrorTags = reading.tags.filter(t => t.startsWith('Err/'));

        if (l2ErrorTags.length > 0) {
            isError = true;

            const cleanTags = reading.tags.filter(t => !t.startsWith('Err/'));
            const cleanAnalysisString = `${reading.lemma}+${cleanTags.join('+')}`;

            let corrected = '???';
            try {
                const forms = generate(cleanAnalysisString);
                if (forms.length > 0) {
                    corrected = forms[0];
                }
            } catch (e) {
                console.error("Generation failed for", cleanAnalysisString);
            }

            // Deduplication signature: lemma + errorTags + corrected
            const sortedErrorTags = l2ErrorTags.slice().sort();
            const signature = `${reading.lemma}:${sortedErrorTags.join('+')}:${corrected}`;

            if (!seenSignatures.has(signature)) {
                seenSignatures.add(signature);
                errorData.push({
                    lemma: reading.lemma,
                    tags: cleanTags,
                    L2_error_tags: l2ErrorTags.map(t => t.replace('Err/L2_', '')),
                    corrected: corrected
                });
            }
        }
    }

    return {
        text: tokenText,
        isError: isError,
        errorData: isError ? errorData : null
    };
}

// Forms generated for `input` (lemma+tags) by the 'default', 'stress', or 'g2p' transducer.
function generate(input, mode = 'default') {
    const transducer = mode === 'stress' ? stressGenerator : mode === 'g2p' ? g2p : generator;
    if (!transducer) {
        throw new Error(`Generator for mode '${mode}' not initialized`);
    }
    // Strip weight tags from input
    return transducer.lookup(input.replace(/\+<W:[^>]+>/g, '').trim())
        .sort(byWeightAndSymbols).map(result => result.output);
}

/**
 * Handles a single `{input, mode}` request, or a batch `{requests: [{input, mode}]}`.
 * A batch replies with one entry per request: its forms, or null if it failed.
 */
async function handleGenerateRequest(request) {
    const requests = request.requests || [{ input: request.input, mode: request.mode }];
    // g2p is loaded on demand (excluded from the primary batch).
    if (requests.some(r => r.mode === 'g2p')) await ensureG2p();
    if (!request.requests) return generate(request.input, request.mode);
    return requests.map(({ input, mode }) => {
        try {
            return generate(input, mode);
        } catch (error) {
            console.error(`Generation failed for ${input} (${mode}):`, error);
            return null;
        }
    });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.target === 'offscreen' && request.action === 'morph_analysis') {
        (async () => {
            try {
                await initWasmTools();
                const context = { sourceUrl: request.sourceUrl || 'unknown' };
                const result = await handleMorphAnalysisRequest(request.text, context);
                sendResponse({ success: true, data: result });
            } catch (error) {
                sendResponse({ success: false, error: error.message });
            }
        })();
        return true; // Keep the message channel open for async response
    } else if (request.target === 'offscreen' && request.action === 'analyze_l2') {
        (async () => {
            try {
                await initWasmTools();
                await ensureL2Analyser(); // largest model — only needed by the Writing tutor
                const result = await analyzeL2(request.text);
                sendResponse({ success: true, data: result });
            } catch (error) {
                const context = { sourceUrl: request.sourceUrl || 'unknown', input: request.text };
                const wrappedError = createWasmError('L2 analysis', error, context);
                sendResponse({ success: false, error: wrappedError.message });
            }
        })();
        return true;
    } else if (request.target === 'offscreen' && request.action === 'generate') {
        (async () => {
            try {
                await initWasmTools();
                // Support legacy useStress param for backward compatibility
                const mode = request.mode || (request.useStress ? 'stress' : 'default');
                const result = await handleGenerateRequest({ ...request, mode });
                sendResponse({ success: true, data: result });
            } catch (error) {
                const input = request.requests ? request.requests.map(r => r.input).join('\n') : request.input;
                const context = { sourceUrl: request.sourceUrl || 'unknown', input };
                const wrappedError = createWasmError('generation', error, context);
                sendResponse({ success: false, error: wrappedError.message });
            }
        })();
        return true; // Keep the message channel open for async response
    } else if (request.target === 'offscreen' && request.action === 'ping') {
        sendResponse({ success: true });
        return true;
    } else if (request.target === 'offscreen' && request.action === 'get_model_data') {
        (async () => {
            try {
                const model = await loadJson(request.modelName);
                if (request.keys) {
                    // Only the entries asked for, so a tab needn't copy a whole map.
                    const data = {};
                    for (const key of request.keys) {
                        if (Object.hasOwn(model, key)) data[key] = model[key];
                    }
                    sendResponse({ success: true, data });
                } else if (request.key === 'all' || request.key === undefined) {
                    sendResponse({ success: true, data: model });
                } else {
                    const key = request.key;
                    const data = model[key];
                    sendResponse({ success: true, data: data });
                }
            } catch (error) {
                sendResponse({ success: false, error: error.message });
            }
        })();
        return true;
    }
});

// Models load lazily: the morph_analysis / analyze_l2 / generate handlers each
// await initWasmTools() on first use, so the large transducers are only fetched
// when analysis is actually requested (not merely when this document loads).
// (get_model_data only reads small JSON maps and does not trigger WASM loading.)

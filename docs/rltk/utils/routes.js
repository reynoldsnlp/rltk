/**
 * Message routing shared by the extension's background.js (importScripts) and
 * the companion website's chrome-shim.js and bootstrap.js (script tag), so the
 * two stay in sync.
 */
self.RLTK_ROUTES = {
    // The content-script bundle, in injection order (paths relative to rltk/).
    CONTENT_SCRIPT_FILES: [
        'utils/misc.js',
        'utils/tokenSelector.js',
        'activities.js',
        'topics/adjectives.js',
        'topics/aspects.js',
        'topics/reading-tutor.js',
        'topics/gerunds.js',
        'topics/nouns.js',
        'topics/participles.js',
        'topics/phonetics.js',
        'topics/prepositions.js',
        'topics/roots.js',
        'topics/stress.js',
        'topics/verbs.js',
        'content.js'
    ],
    // Requests forwarded to the offscreen document (WASM models).
    OFFSCREEN_ACTIONS: ['morph_analysis', 'generate', 'get_model_data', 'analyze_l2'],
    // Side panel requests forwarded to the tab's content script.
    CONTENT_SCRIPT_ACTIONS: [
        'enhance', 'abort', 'restore', 'get_status',
        'get_reading_tutor_status', 'get_reading_tutor_restore_hash', 'get_text_hash'
    ]
};

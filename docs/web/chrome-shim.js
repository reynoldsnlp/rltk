/**
 * chrome.* shim for the RLTK companion website.
 *
 * The website runs the *unmodified* extension code (sidepanel.js, content.js,
 * offscreen.js, and the content-script bundle) inside same-origin iframes. Those
 * scripts assume the Chrome extension APIs exist. This shim recreates just enough
 * of `chrome.runtime`, `chrome.tabs`, `chrome.storage`, and `chrome.permissions`
 * to make them run on a plain page, and routes messages between
 * the four contexts exactly the way the extension's background.js does.
 *
 * Contexts (all same-origin, so they share one message bus on window.top):
 *   - parent     : index.html (paste UI + model-loading status)
 *   - content    : the "reading page" iframe (content-script bundle annotates text)
 *   - sidepanel  : the real sidepanel.html UI iframe
 *   - offscreen  : the real offscreen.html WASM iframe (hidden)
 *
 * The context is chosen from the `?ctx=` query param on this script's URL
 * (defaults to "parent").
 */
(function () {
    'use strict';

    // ---- Determine which context this shim instance is running in ------------
    var scriptUrl;
    try {
        scriptUrl = (document.currentScript && document.currentScript.src) || '';
    } catch (e) {
        scriptUrl = '';
    }
    var ctx = 'parent';
    try {
        var m = /[?&]ctx=([^&]+)/.exec(scriptUrl);
        if (m) ctx = decodeURIComponent(m[1]);
    } catch (e) { /* keep default */ }

    var RUNTIME_ID = 'rltk-web';
    var TAB_ID = 1;
    var SYNTHETIC_TAB = { id: TAB_ID, url: 'https://rltk.web/reading', active: true, windowId: 1 };

    // Resolve the base URL of the copied extension code (docs/rltk/) from this
    // script's own location (docs/web/chrome-shim.js -> ../rltk/).
    var rltkBase;
    try {
        rltkBase = new URL('../rltk/', scriptUrl).href;
    } catch (e) {
        rltkBase = new URL('rltk/', location.href).href;
    }

    // ---- Shared cross-context message bus (lives on the top window) ----------
    var top = window.top;
    if (!top.__RLTK_BUS__) {
        top.__RLTK_BUS__ = {
            contexts: { parent: [], content: [], sidepanel: [], offscreen: [] },

            // Deliver `message` to every onMessage listener registered in `targetCtx`.
            // Resolves with the first response produced (Chrome's first-responder
            // semantics); resolves undefined if no listener responds.
            dispatch: function (targetCtx, message, sender) {
                var listeners = (this.contexts[targetCtx] || []).slice();
                return new Promise(function (resolve) {
                    var responded = false;
                    var asyncPending = false;
                    function respond(r) {
                        if (!responded) { responded = true; resolve(r); }
                    }
                    for (var i = 0; i < listeners.length; i++) {
                        var ret;
                        try {
                            ret = listeners[i](message, sender, respond);
                        } catch (err) {
                            console.error('[rltk-shim] listener error:', err);
                            continue;
                        }
                        if (ret === true) {
                            asyncPending = true;
                        } else if (ret && typeof ret.then === 'function') {
                            asyncPending = true;
                            ret.then(function (v) { if (v !== undefined) respond(v); }, function () {});
                        }
                    }
                    if (!asyncPending) {
                        Promise.resolve().then(function () { respond(undefined); });
                    }
                });
            },

            // Resolve once `targetCtx` has a listener. While its frame is loading
            // (see loadFrame), wait for the load; otherwise fail at once, as Chrome does.
            ensureContext: function (targetCtx) {
                var self = this;
                if ((self.contexts[targetCtx] || []).length > 0) return Promise.resolve();
                var loading = self.loading[targetCtx];
                if (!loading) {
                    return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
                }
                return loading.then(function () { return self.ensureContext(targetCtx); });
            },

            // Navigate `frame` (whose shim registers as `ctx`) by setting `prop`
            // ('src' or 'srcdoc'). The old document's listeners stop receiving at
            // once, and messages for `ctx` wait for the new document to load.
            loading: {},
            loadFrame: function (frame, ctx, prop, value) {
                var self = this;
                var url = prop === 'srcdoc' ? 'about:srcdoc' : value;
                self.contexts[ctx] = [];
                var loaded = new Promise(function (resolve) {
                    frame.addEventListener('load', function onload() {
                        var current = self.loading[ctx] === loaded;
                        // A late load of an earlier navigation isn't this one's
                        // (frame.src already reads the new URL; the document doesn't).
                        var doc = frame.contentDocument;
                        if (current && doc && doc.URL !== url) return;
                        frame.removeEventListener('load', onload);
                        if (current) delete self.loading[ctx];
                        resolve(); // if superseded, ensureContext waits for the newer load
                    });
                });
                self.loading[ctx] = loaded;
                frame[prop] = value;
                return loaded;
            },

            tabId: TAB_ID
        };
    }
    var bus = top.__RLTK_BUS__;

    // Fresh registration for this context (replaces the previous document's).
    bus.contexts[ctx] = [];
    var myListeners = bus.contexts[ctx];

    // ---- Action routing (shared with background.js via utils/routes.js) -------
    var routes = window.RLTK_ROUTES;
    var NOTIFICATION_ACTIONS = {
        selection_state: 1, roots_summary: 1, reading_tutor_dirty: 1,
        reading_tutor_batch_progress: 1, analysis_error: 1, reading_tutor_selection: 1,
        access_granted: 1
    };

    function senderInfo() {
        return { id: RUNTIME_ID, tab: { id: TAB_ID, url: SYNTHETIC_TAB.url }, url: SYNTHETIC_TAB.url };
    }

    function runtimeSendMessage(message) {
        message = message || {};
        var action = message.action;

        // content/sidepanel -> offscreen (WASM). offscreen wraps as {success,data}.
        if (routes.OFFSCREEN_ACTIONS.indexOf(action) !== -1) {
            // Lazily create the offscreen frame (models load on first analysis).
            try { if (typeof top.RLTK_ENSURE_OFFSCREEN === 'function') top.RLTK_ENSURE_OFFSCREEN(); } catch (e) {}
            var fwd = Object.assign({ target: 'offscreen' }, message);
            return bus.ensureContext('offscreen').then(function () {
                return bus.dispatch('offscreen', fwd, senderInfo());
            });
        }

        // sidepanel -> content, with background.js's {success,data} wrapping.
        if (routes.CONTENT_SCRIPT_ACTIONS.indexOf(action) !== -1) {
            return bus.ensureContext('content').then(function () {
                return bus.dispatch('content', message, senderInfo());
            }).then(function (response) {
                if (response && response.success === false) {
                    return { success: false, error: response.error || 'Content script operation failed' };
                }
                return { success: true, data: response };
            }, function (err) {
                return { success: false, error: err.message };
            });
        }

        if (action === 'inject_content_script') {
            return bus.ensureContext('content').then(function () {
                return { success: true, tabId: TAB_ID };
            }, function (err) {
                return { success: false, error: err.message };
            });
        }

        // offscreen -> parent: model download progress / failure (status UI).
        if (action === 'model_progress' || action === 'model_error') {
            bus.dispatch('parent', message, senderInfo());
            return Promise.resolve(undefined);
        }

        // content -> sidepanel notifications (fire-and-forget).
        if (NOTIFICATION_ACTIONS[action]) {
            bus.dispatch('sidepanel', message, senderInfo());
            // The website page also reacts to token selection (it scrolls the
            // reading pane to the top of the page), so deliver this one to the
            // parent context too.
            if (action === 'reading_tutor_selection') {
                bus.dispatch('parent', message, senderInfo());
            }
            return Promise.resolve(undefined);
        }

        // Unknown: best-effort deliver to the sidepanel.
        bus.dispatch('sidepanel', message, senderInfo());
        return Promise.resolve(undefined);
    }

    // tabs.sendMessage always targets the single reading-page iframe, raw (no wrap).
    function tabsSendMessage(tabId, message) {
        return bus.ensureContext('content').then(function () {
            return bus.dispatch('content', message || {}, senderInfo());
        });
    }

    // Chrome APIs answer through a callback when one is given, else a promise.
    // A failure reaches the callback as runtime.lastError, set only while the
    // callback runs (as in Chrome).
    function promiseOrCallback(p, cb) {
        if (typeof cb !== 'function') return p;
        p.then(cb, function (err) {
            chromeShim.runtime.lastError = { message: (err && err.message) || String(err) };
            try { cb(); } finally { chromeShim.runtime.lastError = undefined; }
        });
    }

    // ---- Event-listener helper (supports addListener/removeListener) ---------
    function makeEvent(store) {
        return {
            addListener: function (fn) { if (store.indexOf(fn) === -1) store.push(fn); },
            removeListener: function (fn) {
                var i = store.indexOf(fn);
                if (i !== -1) store.splice(i, 1);
            },
            hasListener: function (fn) { return store.indexOf(fn) !== -1; }
        };
    }

    // ---- storage.local / storage.session (+ onChanged) -----------------------
    // Both store JSON, so reads return copies (as in Chrome). local persists in
    // localStorage; session lives in memory on the top window (shared by all
    // frames, gone on reload). onChanged listeners are shared through the top
    // window too; each window removes its own when it goes away (see pagehide).
    var STORAGE_PREFIX = 'rltk-storage:';
    if (!top.__RLTK_STORAGE_LISTENERS__) top.__RLTK_STORAGE_LISTENERS__ = [];
    var storageChangeListeners = top.__RLTK_STORAGE_LISTENERS__;
    var myStorageListeners = [];
    if (!top.__RLTK_SESSION__) top.__RLTK_SESSION__ = {};
    var sessionStore = top.__RLTK_SESSION__;

    var storageBackends = {
        local: {
            get: function (k) { return localStorage.getItem(STORAGE_PREFIX + k); },
            set: function (k, raw) { localStorage.setItem(STORAGE_PREFIX + k, raw); },
            keys: function () {
                return Object.keys(localStorage)
                    .filter(function (k) { return k.indexOf(STORAGE_PREFIX) === 0; })
                    .map(function (k) { return k.slice(STORAGE_PREFIX.length); });
            }
        },
        session: {
            get: function (k) { return sessionStore.hasOwnProperty(k) ? sessionStore[k] : null; },
            set: function (k, raw) { sessionStore[k] = raw; },
            keys: function () { return Object.keys(sessionStore); }
        }
    };

    function makeStorageArea(areaName) {
        var backend = storageBackends[areaName];
        function readRaw(key) {
            try { return backend.get(key); } catch (e) { return null; }
        }
        function parse(raw) {
            try { return raw === null ? undefined : JSON.parse(raw); } catch (e) { return undefined; }
        }
        function read(key) { return parse(readRaw(key)); }
        // Like Chrome, onChanged fires later (not inside set), and only on a change.
        function write(key, value) {
            var oldRaw = readRaw(key);
            var raw = JSON.stringify(value);
            if (raw === oldRaw) return;
            try { backend.set(key, raw); } catch (e) {}
            var changes = {}; changes[key] = { oldValue: parse(oldRaw), newValue: parse(raw) };
            setTimeout(function () {
                storageChangeListeners.slice().forEach(function (fn) {
                    try { fn(changes, areaName); } catch (e) {}
                });
            });
        }
        function allKeys() {
            try { return backend.keys(); } catch (e) { return []; }
        }
        return {
            get: function (keys, cb) {
                var result = {};
                var list;
                if (keys === null || keys === undefined) {
                    list = allKeys();
                } else if (typeof keys === 'string') {
                    list = [keys];
                } else if (Array.isArray(keys)) {
                    list = keys;
                } else {
                    // object of defaults
                    list = Object.keys(keys);
                    for (var d in keys) { if (keys.hasOwnProperty(d)) result[d] = keys[d]; }
                }
                for (var i = 0; i < list.length; i++) {
                    var v = read(list[i]);
                    if (v !== undefined) result[list[i]] = v;
                }
                return promiseOrCallback(Promise.resolve(result), cb);
            },
            set: function (obj, cb) {
                for (var k in obj) { if (obj.hasOwnProperty(k)) write(k, obj[k]); }
                return promiseOrCallback(Promise.resolve(undefined), cb);
            }
        };
    }

    var storageOnChanged = makeEvent(storageChangeListeners);
    var addStorageListener = storageOnChanged.addListener;
    storageOnChanged.addListener = function (fn) {
        addStorageListener(fn);
        myStorageListeners.push(fn);
    };

    // ---- No-op long-lived port (sidepanel lifecycle tracking) ----------------
    function makePort(name) {
        return {
            name: name,
            postMessage: function () {},
            disconnect: function () {},
            onMessage: makeEvent([]),
            onDisconnect: makeEvent([])
        };
    }

    // ---- Assemble window.chrome ---------------------------------------------
    var runtimeOnMessage = makeEvent(myListeners);

    var chromeShim = {
        runtime: {
            id: RUNTIME_ID,
            lastError: undefined,
            sendMessage: function (message, cb) {
                return promiseOrCallback(runtimeSendMessage(message), cb);
            },
            onMessage: runtimeOnMessage,
            connect: function (info) { return makePort((info && info.name) || 'rltk-web'); },
            getURL: function (path) {
                var p = String(path || '');
                if (p.indexOf('rltk/') === 0) p = p.slice('rltk/'.length);
                if (p.charAt(0) === '/') p = p.slice(1);
                try { return new URL(p, rltkBase).href; } catch (e) { return rltkBase + p; }
            }
        },

        tabs: {
            query: function (queryInfo, cb) { return promiseOrCallback(Promise.resolve([SYNTHETIC_TAB]), cb); },
            get: function (tabId, cb) { return promiseOrCallback(Promise.resolve(SYNTHETIC_TAB), cb); },
            sendMessage: function (tabId, message, opts, cb) {
                var callback = (typeof opts === 'function') ? opts : cb;
                return promiseOrCallback(tabsSendMessage(tabId, message), callback);
            },
            onActivated: makeEvent([]),
            onUpdated: makeEvent([])
        },

        storage: {
            local: makeStorageArea('local'),
            session: makeStorageArea('session'),
            onChanged: storageOnChanged
        },

        permissions: {
            request: function (perms, cb) { return promiseOrCallback(Promise.resolve(true), cb); }
        }
    };

    window.chrome = window.chrome || {};
    // Merge so we don't clobber any real chrome.* that might exist.
    for (var key in chromeShim) {
        if (chromeShim.hasOwnProperty(key)) window.chrome[key] = chromeShim[key];
    }

    // ---- Offscreen-only: tell offscreen.js where to fetch remote models ------
    if (ctx === 'offscreen') {
        var cfg = window.RLTK_WEB_CONFIG || (top.RLTK_WEB_CONFIG) || {};
        var modelUrls = (cfg && cfg.MODEL_URLS) || {};
        self.RLTK_RESOLVE_MODEL = function (basename) {
            if (modelUrls[basename] && modelUrls[basename].length) return modelUrls[basename].slice();
            // Fall back to a local copy under docs/rltk/resources/models/.
            return [chromeShim.runtime.getURL('rltk/resources/models/' + basename)];
        };
    }

    // When this document goes away (e.g. a frame reloads), drop its listeners so
    // nothing routes to it or keeps its realm alive. A page entering the
    // back/forward cache (persisted) may come back, so it keeps them.
    window.addEventListener('pagehide', function (e) {
        if (e.persisted) return;
        if (bus.contexts[ctx] === myListeners) bus.contexts[ctx] = [];
        myStorageListeners.forEach(storageOnChanged.removeListener);
    });

    // Expose context name for debugging.
    window.__RLTK_CTX__ = ctx;
})();

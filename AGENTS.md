All code (especially HTML/CSS/JS) should be as simple and minimal as possible, to optimize readability and maintainability.
When you need to compare how the old version worked, search all of the files listed in `old/russian-specific-files.txt`.
Always ensure that new features are covered by tests, and that existing tests pass.

## E2E tests
Before writing, changing, or debugging any test in `tests/e2e/`, read `tests/e2e/README.md` in full — not just the parts you think you need. In particular:
- Before trying to fix a failing or flaky test, check its "Attempt log" for approaches already ruled out, and add an entry for what you try.
- Never run more than 4 workers (the suite is memory-bound; more crash). Reproduce flakes at the default settings.
- Follow its rules for helpers, settle waits, and timing-sensitive tests (no `waitForTimeout`, no widening timeouts as a fix).

## Keeping this file accurate
This file orients agents to the project. When your change makes anything here inaccurate (a moved file, a renamed contract, a new convention), update this file in the same commit. Record only stable facts that are hard to discover by reading the code: no line numbers, no exhaustive lists, nothing that only matters to one task. Reviews should check that this file still matches the code.

## Architecture
RLTK (Russian Language ToolKit) is a Chrome MV3 extension that also runs as a website (GitHub Pages, served from `docs/`) using the same code.

- **Layout:** `docs/rltk/` holds the canonical shared code. `src/` is the extension root: `src/manifest.json`, plus `src/rltk/`, which is mostly relative symlinks into `docs/rltk/`. Only the extension-only files (`background.js`, `options/`) are real files there. Edit files in `docs/rltk/`, and when you add a top-level entry there, add a matching symlink in `src/rltk/`.
- **No build step:** everything is plain scripts sharing globals. There are no ES modules or bundlers, and script order in the HTML and loader lists matters. The one exception is the vendored hfst-rs runtime (`resources/js/hfst-rs/`, ES modules), which `offscreen.js` loads with `import()`; `scripts/update-hfst-rs.sh` rebuilds it.
- **Contexts:**
  - Service worker: `background.js`. It routes messages and injects content scripts.
  - Content scripts: injected into pages on demand. They enhance the page text, and the topics live here.
  - Side panel: `sidepanel.js` defines `RussianToolsSidePanel`. Feature files in `sidepanel/` add methods with `Object.assign(RussianToolsSidePanel.prototype, {...})` and are loaded by `sidepanel.html`.
  - Offscreen document: `offscreen.js` runs the tokenizer, analyzer and generators with hfst-rs and the CG3 disambiguator with libcg3, both as WASM.
- **Routing:** `utils/routes.js` is the single source for the content-script bundle (in injection order) and for which messages go to the offscreen document or the content script. Both `background.js` and the website load it.
- **Messaging:** callers don't address the offscreen document directly. The background forwards offscreen actions there; it checks once that the document exists, and again (retrying once) only when a forward fails. Replies have the shape `{success, data}` (or `{success: false, error}`). A `morph_analysis` reply's `data.disambigArray` holds the ambiguous analysis when CG3 failed, which `data.warnings` then reports.
- **Memory:** the offscreen document runs in the extension's shared renderer process with the service worker and side panel. Loading the models and analyzing a long page takes that process to about 570 MB (`perf-baseline.spec.js`). hfst-rs copies each model's bytes into its own memory, so `offscreen.js` keeps no reference to them once a model is read.
- **Website:** `docs/web/chrome-shim.js` emulates the `chrome.*` APIs over a message bus between iframes. `web-loader.js` loads the shim first on the website and does nothing in the extension. `bootstrap.js` and `config.js` set up the page. A change to messaging, storage, or tabs usually needs to work in both the extension and the shim.

## Topics
Each grammar topic in `docs/rltk/topics/` registers itself in global tables: `FilterFuncs` (which tokens match), `EnhanceFuncs["topic-activity"]` (activities such as color, click, mc, and cloze), and optionally `SubFilterFuncs`, `TopicInitFuncs` (run once when the activity starts) and `TopicBatchFuncs` (awaited before each batch is highlighted, since filters are synchronous). `activities.js` dispatches to them. A topic's multiple-choice options (correct answer first) come from `McOptionFuncs[topic]`; they are built before each batch is highlighted for every word that matches the filters, and only words with at least two options that differ ignoring case become targets, so a word that can't be asked about never takes a target's place. The `-mc` enhancer gets them as its fifth argument. Every topic and activity needs an entry in `sidepanel/activity-guide.js`, the "How it works" box under the menus (instructions, a tip, and a color legend). Colors that RLTK puts on a page are CSS variables (`--rltk-…`) in `content.css`, which the side panel also loads so the legend shows the same colors; code that sets a color inline uses `var(--rltk-…)`, never a literal. Elements added where the page's text is light (a dark background) get the class `ʁ-dark`, which switches the variables to a dark palette, so every color needs a value in both. Green and red mean right and wrong, so topic highlights use other colors. Many fonts can't place a stress mark over a Cyrillic vowel, so text with combining marks goes on the page through `RLTKUtils.setMarkedText`, which switches the word to `--rltk-mark-font` (installed fonts that can) when the page's font fails a canvas check; multiple-choice menus always use that font, and open in the page (`appearance: base-select`) because a native menu uses the system font. A topic that needs a large JSON map fetches only its batch's entries with `RLTKUtils.loadModelEntries` (a `get_model_data` request with `keys`) instead of copying the whole map into every tab. Shared helpers for building multiple-choice and cloze items, choosing readings, and stripping stress are on `RLTKUtils` in `utils/misc.js`; use those rather than writing per-topic copies.

Long pages are analyzed in batches of about 2 KB that end at the first block boundary past that length (paragraphs are independent for CG; split points don't depend on how text is divided into nodes, so annotating a page doesn't change its batches, which Resume relies on), nearest the viewport first. The next batch is requested before the current one is highlighted, so at most two are in flight. Batch i's cohort indices start at i × 1,000,000, so they are unique whatever the order, and exercise spacing (`TokenSelector`) restarts in each batch.

In content scripts, generate forms with `window.generateForms` (in `content.js`), not your own `generate` messages: it batches all requests made in the same task into a few messages and caches results per page. Start independent requests together (e.g. `Promise.all`), not one `await` at a time, so they share a batch. Reading Tutor computes stress lazily, only for spans near the viewport while a stress mode is on. Reading Tutor keeps each span's cohort (readings, and those CG removed) in `RLTKUtils.spanCohorts`, a WeakMap, and handles clicks with one window-level listener; only in dev mode (sent with each `enhance` request) do spans also carry them as `data-readings` and `data-removed-readings`, for inspection, so code must not read those attributes.

## Russian data conventions
- The analyzer's lemmas are unstressed. Tense tags are `Prs`, `Pst`, and `Fut`.
- Match tags as exact elements of a reading's tag array, not as substrings.
- To generate a form, copy the reading's tags and change only the tag that differs.
- The imperfective future is analytic: generate быть (Fut) and the infinitive.
- Passive participles need the transitive (TV) tag.
- Stress marks are U+0301 and U+0300. Stripping stress keeps ё, but `removeAccents` also folds ё to е.

## Scripts, packaging, and CI
- `scripts/preflight-offscreen-resources.sh` downloads the language models, which are not committed. The exception is the tokenizer, a 13 MB DHFST file converted from GiellaLT's `.pmhfst`, which is committed; `scripts/update-hfst-rs.sh` regenerates it.
- `docs/rltk/fonts/` holds the Shinel cursive font, built in its own repository (reynoldsnlp/shinel-font); to update it, copy that repository's `fonts/Shinel-Regular.woff2` and `OFL.txt` here. It is a web-accessible resource for every site, so pages RLTK annotates can load it. Reading Tutor's font menu (`setReadingTutorFont`) puts it on each element with Reading Tutor words directly inside, so the page's other text and icon fonts are untouched.
- `scripts/package_files.py` lists exactly what goes into the store zip. `scripts/package_extension.sh` builds the zip and fails if anything the extension loads is missing. `build_zip.sh` wraps both for releases, but it contacts the Chrome Web Store, so don't run it end to end.
- CI (`.github/workflows/playwright.yml`) runs the tests in shards inside a prebuilt container image on ghcr.io. The image is rebuilt only when its inputs change (`scripts/ci-image-tag.sh`). If you add a tool or dependency that the tests need, update `.github/ci/Dockerfile`.
- Releases: bumping `version` in `src/manifest.json` on main makes `.github/workflows/release.yml` publish a GitHub release `v<version>` with the store zip. It is built from the committed files (it does not run `sync-explanations.sh`) and does not upload to the Chrome Web Store.
- Run tests with `npm test`; see `tests/e2e/README.md`. Only one test run at a time: they share a server port.

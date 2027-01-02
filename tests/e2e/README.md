# E2E Tests — Strategy, Conventions & Flakiness Notes

A living document for the Playwright e2e suite. The goal is to **unify how tests
set up and wait**, and to record what's been tried so we don't re-litigate dead
ends. Update it whenever you change a shared strategy, fix a class of flake, or
rule something out.

> **How to use this file:** before adding/altering a test or chasing a flake,
> skim "Core principles" and "Deterministic signals". When you try a strategy,
> add a dated entry under "Attempt log" (✅ worked / ❌ failed / 🔬 untried) with
> the *reason*, not just the outcome.

---

## How to run

- From the repo root: `npm test` (runs `scripts/run-playwright.sh`).
- Parallelism is governed by `playwright.config.js`, **not** by the script:
  - **Local:** `workers: 4`, `retries: 0` (fail fast / surface flakes).
  - **CI:** `workers: 1`, `retries: 2` (memory-safe on the single runner).
  - Global `timeout: 60000`.
- `"$@"` passes through, so you can override locally, e.g.
  `npm run test -- --workers=2` or `npm run test -- reading-tutor-stress.spec.js`.

---

## Companion-website tests (the exception to everything below)

Most of the suite drives the **extension** (unpacked `src/`, `chrome-extension://`
pages). Five specs instead test the **companion website** (`docs/index.html` +
`docs/web/*`), which runs the same code on a plain page via `chrome-shim.js`:

- `website-model-loading.spec.js` — the model-download status UI. Intercepts
  model URLs with `page.route()` to simulate failure/fallback **without** any
  real download, so it's fast and deterministic.
- `website-functional.spec.js` — one non-trivial end-to-end check (paste Russian
  → Analyze → the reading tutor annotates + stress-marks the text). Serves the
  **real** on-disk models from the same-origin test server (see
  `website-helpers.js`); piping a 148 MB body through `route.fulfill` is far too
  slow, so it rewrites `web/config.js` to local `/rltk/resources/models/` paths.
- `offscreen-resources.spec.js` — opens `rltk/offscreen.html` directly as a
  plain page (same shim, real local models) and sends messages to its handler
  over the shim bus (`window.__RLTK_BUS__.dispatch('offscreen', …)`). Covers CG3
  applicator reuse, recovery after a CG3 memory trap, and model-load retry
  (a `page.route()` that fails one model fetch once). Fast: no extension, no UI.
- `website-dev-mode.spec.js` — `?dev=true` shows the side panel's dev-only
  features, and there is no Options link (models failed on purpose).
- `website-shim.spec.js` — the shim itself (models failed on purpose): no
  listeners survive from replaced frames, messages sent while a frame reloads
  (or after "Refresh models") reach the new document, `storage.session`
  semantics, and fast "Receiving end does not exist" failures with
  `runtime.lastError`. To tell documents apart, compare a listener against a
  frame realm's `Function` captured *before* navigation: `contentWindow` is a
  WindowProxy that follows navigation, so `fn instanceof old.contentWindow.Function`
  checks against the *new* document.
- `website-helpers.js` — shared setup (`openWebsite`, `analyze`,
  `serveLocalModels`, `failAllModels`).

These do **not** load the extension — they use the default `@playwright/test`
`page`/`baseURL`, so they run headless and don't need the extension fixtures.
The config gives that `page` the full Chromium build too (`channel: 'chromium'`):
on Linux, Playwright's default headless shell crashes on a WASM memory trap.

### Packaging (`packaging.spec.js`)

No browser: checks the store zip's file list (`scripts/package_files.py`): only
tracked files plus the runtime models, and every file the extension loads by
name (manifest, page scripts/styles, `importScripts`, content scripts). It
fails while such a file is untracked. Also runs `scripts/prepare_store_manifest.py`
on a copy of the manifest. Never run `build_zip.sh` from a test: it queries
the Chrome Web Store.

### Other extension specs worth knowing

- `perf-baseline.spec.js` — a benchmark, not a test: skipped unless
  `RLTK_PERF=1`. Run it alone (`--workers=1`). It takes the extension id from
  the service worker's URL because the `extensionId` fixture's warm-up loads the
  models, which would make the "cold" run warm. It measures the extension
  renderer process's RSS, not the whole browser.
- `background-offscreen.spec.js` — the background checks for the offscreen
  document once, and checks again and retries when a forward fails. Requests
  are sent from an extension page (`rltk/background.js` opened as a page).
- `reading-tutor-stress.spec.js` — Reading Tutor stress is lazy: only spans
  within about a screen of the viewport get it (`data-stress-status`), and only
  while a stress mode is on. A test that checks stress on text far down a page
  must scroll to it first. The spec records the generate requests the service
  worker forwards (wrapping `chrome.runtime.sendMessage`, restored in `finally`)
  to check they are batched and never repeat an input.
- `token-selector-storage.spec.js` — the density setting never touches the
  page's localStorage, and activities work on a sandboxed page where it throws.
- `mark-font.spec.js` — stress marks in a font that can't place them. Its
  fixture uses two subsets of Noto Sans (`docs/tests/fixtures/fonts/`), one
  without the combining marks, so the result doesn't depend on which fonts the
  platform has. Wait for `document.fonts.ready` before analysis: a web font
  still loading counts as fitting.
- `web-accessible-resources.spec.js` — a local page can fetch a model from the
  extension, another site (a `page.route`-served `https://example.com`) can't.

### Topic logic without the extension (`topic-logic.spec.js`)

Loads `utils/misc.js` and topic files into a plain page with
`chrome.runtime.sendMessage` and `generateForms` stubbed, and calls
`FilterFuncs`/`EnhanceFuncs`/`TopicInitFuncs` directly. Use it for topic logic
the real models can't pin down: random distractors, or results never shown on
the page. The stubs resolve at once, so one `setTimeout(0)` in the page (a
macrotask flush, not a sleep) means every async item is built.

---

## Environment & constraints (the hard facts)

These shape every decision below (they apply to the extension suite):

- **Chromium "new" headless mode.** Extensions don't load in Playwright's default
  headless *shell*, so `launch-context.js` uses `channel: 'chromium'` (the full
  Chromium build in its new headless mode, which does load extensions). Nothing
  opens on screen and no Xvfb is needed. Set `HEADED=1` to watch the browser.
- **Each Playwright worker runs its own persistent Chrome context** (worker-scoped
  `browserContext`/`extensionId`/`serviceWorker` fixtures in `fixtures.js`) that
  loads the HFST/CG3 WASM models (about 570 MB of renderer memory) in an offscreen document. The suite is
  therefore **memory-bound, not CPU-bound.**
- **Analysis is genuinely slow on CI.** The single GitHub runner analyzes far
  slower than a dev machine; the 30 s Playwright default is too tight.
- **Long single-worker runs degrade the shared context.** After dozens of tests in
  one worker, a heavy late test can stall or crash
  (`Target page, context or browser has been closed`). More workers = shorter-lived
  contexts = less degradation (but more memory).
- **`fullyParallel: true`**; parallelism is governed by `playwright.config.js`
  (see "How to run").
- **`scripts/run-playwright.sh` no longer hardcodes `--workers`/`--retries`** — the
  config governs.

---

## Core principles (rules for writing tests)

1. **Wait on one canonical "settled" signal, never bare "spans exist."**
   `.ʁ-*` spans stream in *during* analysis, so `querySelectorAll('.ʁ-…').length > 0`
   is true mid-stream and anything after it races. Use the right settle helper:
   - Reading **tutor** tab → `waitForReadingTutorSettled(page, sidePanelPage)`
   - Reading **activities** → `waitForActivitySettled(page, sidePanelPage, { spanSelector })`
2. **Never `page.waitForTimeout(N)`.** Replace every fixed sleep with a wait on a
   DOM/attribute/event signal. (For "verify X does *not* happen" assertions, anchor
   on a deterministic precondition instead of sleeping — see the *"changes detected
   highlights refresh button with tooltip, manual click re-analyzes"* test in
   `reading-tutor-refresh.spec.js`.)
3. **Wait for actionability before acting; wait for settled before asserting a
   resting state.** (The *"non-cyrillic or analyzed changes do not trigger auto
   refresh"* lesson in `reading-tutor-refresh.spec.js` — don't assert the final
   button/dirty state while processing is still running.)
4. **Make transient-state tests deterministic — don't race analysis speed.** Use the
   `injectSlowEnhance` hook + data-attribute anchors (`data-rltkBatch*`, `data-dirty`),
   not real timing. (The *"pause shows resume during analysis"* lesson in
   `reading-tutor-refresh.spec.js`.)
5. **Poll atomically.** When polling for a condition then asserting on related
   mutable state, capture the snapshot *inside* the poll; don't `expect.poll(...)`
   then separately re-read state that can change between. (The `batch-processing`
   lesson.)
6. **Don't over-apply settle waits.** If a test only needs the *first* element
   (e.g. roots-MC asserts only the first container), wait on that element directly.
   Forcing full-enhancement settle on a heavy activity is needlessly slow and can
   tip a degraded context over the timeout. (The roots-MC lesson.)
7. **Dedupe setup through the shared helpers** so a fix lands once, not in N
   divergent copies.

---

## Setup conventions

- **Let the side panel drive injection.** Opening the side panel or clicking Enhance
  triggers the extension's background injection — never call
  `chrome.scripting.executeScript` (or custom injection loops) from a test.
- **Isolate each test.** Clear `chrome.storage.local` and close leftover pages in
  `beforeEach`/`afterEach`; the worker-scoped context is reused across tests.
- **Target the fixture tab explicitly** with the `debugTabId` query param when opening
  the side panel (the `openSidePanel` helper does this for you).
- **Keep fixtures small and fast** — prefer minimal HTML pages in
  `docs/tests/fixtures/`, served by `tests/e2e/server.js`.

---

## Shared helpers (`test-helpers.js`)

Prefer these over inline setup:

| Helper | Use for |
|---|---|
| `openFixture(page, browserContext, testInfo, fixtureName)` | `goto` + resolve the tab id → `{ fixtureUrl, tabId }` |
| `openSidePanel(browserContext, extensionId, tabId, opts)` | open the side panel + `waitForSidePanelReady`; `opts.waitForReadingTutor: false` to skip the RT-ready wait |
| `startActivity(sidePanelPage, topic, activity, { minDistance })` | Reading activities tab → pick topic/activity → set min words between exercises (default 0 = every token) → click Enhance |
| `waitForReadingTutorSettled(page, sidePanelPage)` | reading-tutor "safe to interact": spans **and** `#reading-tutor-refresh-wrapper` visible |
| `waitForActivitySettled(page, sidePanelPage, { spanSelector })` | reading-activities "enhancement done": spans **and** `#restore-button` enabled **and** enhance button not `Processing…` |
| `injectSlowEnhance(page, { delayMs, paragraphs, paragraphText })` | slow each analysis batch for deterministic pause/progress windows |
| `waitForFixtureTabId`, `waitForSidePanelReady` | lower-level building blocks |

---

## Deterministic signals reference

The DOM signals the helpers rely on (use these directly only if a helper doesn't fit):

- **Reading-tutor processing finished:** `#reading-tutor-refresh-wrapper` is visible.
  It is `display:none` while processing, restored on completion.
- **Reading-activities enhancement finished:** `#restore-button` is **enabled**. It is
  disabled both initially *and* while processing; `setCompletedState()` enables it.
  The enhance button label also leaves `Processing…`.
- **Batch progress:** `document.documentElement.dataset.rltkBatch{Run,Total,Processed,Failed,Completed,Aborted}`.
  Read all of them in **one** `page.evaluate` inside the poll (they mutate during processing).
  `Run` increments when each batched run starts (only the newest run publishes), so wait
  for it to change to know *your* run began. An aborted run reports `Completed=false`,
  `Aborted=true`.
- **Batch order:** batches run nearest the viewport first (document order on a tie), so
  a test that relies on which batch runs first or last must control the scroll position.
  Scrolled to the top, the order is document order. `Processed` counts finished batches,
  not a prefix.
- **Page changed / needs re-analysis:** `#reading-tutor-refresh[data-dirty="true"]`.
- **Reading-tutor spans:** `.ʁ-reading-tutor`. **Activity spans:** `.ʁ-noun-mc`,
  `.ʁ-click-green`, `.ʁ-stress`, `.ʁ-root-mc`, etc. Roots *color* fragments are
  `.rltk-root-fragment` (a deliberately separate, non-`.ʁ` highlight — see attempt log).

---

## Attempt log

Newest first. Mark each ✅ worked / ❌ failed / 🔬 untried, and say **why**.

### ✅ *"a message sent while the reading frame reloads reaches the new page"* (`website-shim`): counted messages sent before the reload
Failed in full runs (2026-12-30 and 2026-12-31): `staleDispatches` began with
12 `true`s, then only `false`s. The test marked the reading frame's page stale
and started recording, then clicked Analyze in a later `page.evaluate`. The
first Analyze also loads the side panel, whose startup messages to the reading
frame could land in that gap. They went to the page that was still live
(correct), but were recorded as stale. Not a product bug: `loadFrame` clears
the old listeners synchronously on the click. Fix: reset `staleDispatches`
right after the click, in the same synchronous step. The test still fails at
once if `loadFrame` stops clearing the old listeners, and passed 40/40 with
`--repeat-each=40`.

### 🔬 *"adds words to an export list and exports them"* (`reading-tutor-vocabulary`)
Failed once in a full run (2026-12-30, just after the translations file became
smaller and faster to load): `boundingBox()` of the first vocabulary row returned
null, so the row was replaced between the poll and the measurement. It passed
35/35 with the spec alone (`--repeat-each=5`). Unconfirmed guess: two
`updateVocabularyTable` calls overlap (the sub-tab click and the "processing
finished" status), so the table renders twice. Not investigated further.

### ✅ *"resuming after a failed batch does not reuse cohort indices"*: batches changed once the page was annotated (product bug)
Failed every time after batches shrank from ~10 KB to ~2 KB (2026-12-30): one
batch's 400 words got the same cohort indices twice. Resume keeps finished batches
by index, so it needs the resumed run to split the page the same way. It didn't:
a batch ended when adding the *next text node* would pass the threshold, and
annotating a paragraph turns its one text node into hundreds of spans, so the
first node of the next paragraph became tiny and two paragraphs merged. At 10 KB
the test passed only because just the last batch was left. Fix: batches end at the
first block boundary once they reach the threshold (or, inside one huge block, at
a `<br>` past twice it), which doesn't depend on node boundaries.

### 🔬 *"shows analyzed text and error details literally, not as HTML"* (`writing-tutor-l2`)
Failed once in a full run (2026-12-29): `#writing-results` stayed empty for 5 s.
It passed in the previous full run and 15/15 alone (`--repeat-each=5`). The test
replaces the side panel's `analyze_l2` reply, so the offscreen models play no part.
Not investigated.

### ✅ *"Reading Tutor sub-tabs restore state correctly"*: expected the word libhfst didn't lose
Failed every time after the switch from libhfst to hfst-rs: the side panel showed
"Nouns", not the expected "MC". The fixture's text starts `\n    Nouns MC/…`, and
libhfst's tokenizer returned `\n    Nouns ` as a blank, losing the word; hfst-rs
tokenizes it. The test now expects the word it clicked.

### ✅ *"word analysis lemma groups add words to the export list"*: scroll only once there is something to scroll
Failed once in a full run (2026-12-15) with `scrollTop` 0 in the sticky-navigation
check. The test scrolled `.sidepanel-main` as soon as the lemma group appeared, but
the verb's paradigm tables render after that, and until they do the panel is too
short to scroll. Fix: scroll and measure in one `page.evaluate` inside an
`expect.poll` until `scrollTop > 0`, then assert on that same snapshot. Note: the
test can't make the panel shorter than 520 px to force scrolling, because below
that the short-viewport media query makes the whole page scroll instead of
`.sidepanel-main`.

### ✅ *"enhancing a tab that has closed ends quietly…"*: the access modal blocked Enhance (product bug)
Failed on CI after 60 s. Not reproduced in the CI container: about 30 runs alone, the
whole spec ×5 at 1 CPU, the target ×10 at 0.5 CPU, CI shard 1 at 2 CPUs, and the full
suite. It failed once in a macOS full run (4 workers, a loaded machine): the
click on Enhance timed out because `#access-modal` intercepted it. With
`waitForReadingTutor: false` the test doesn't wait for the panel's first
`checkAccess()`. If that check is still injecting when the tab closes, the injection
fails and the panel asked for access to a tab that no longer exists. Fix:
`checkAccess()` returns quietly when the tab is gone (unless the error names a
`chrome://` page). The test now holds that injection in the service worker
(`ensureContentScriptLoaded`) until the tab has closed. It waits for the panel's
tab lookup plus one `setTimeout(0)`, then asserts no modal. Without the fix it fails
every time on the modal assertion.

### ✅ *"a CG3 memory trap does not corrupt later analyses"* hung on Linux CI: headless shell crashes on WASM traps
On Linux it ran to the 240 s timeout (×3 attempts on CI); on macOS it passed in ~2 s.
Instrumented in the CI container: CG3 traps on the same input after ~40 ms on both
platforms (same models, heap still 21 MB, no recursion), but on Linux the renderer
dies with SIGSEGV instead of throwing, and `page.evaluate` never settles on a
crashed page. Not CG3: a 1-instruction module that loads from address `-16` also
crashes it. ❌ `--js-flags=--no-wasm-trap-handler`, `--liftoff-only`, `--no-liftoff`,
seccomp unconfined, and the host's older models all still crash. Only Playwright's
`chromium-headless-shell` build is affected; the full Chromium build
(`channel: 'chromium'`, already used for the extension) throws `RuntimeError`.
Fix: the default project in `playwright.config.js` uses `channel: 'chromium'` too,
so the website specs run on the same build as the extension. Not a product bug
(Chrome is not the headless shell).

### ✅ Website shim lifecycle and packaging fixes (2026-12-14)
New specs `website-shim`, `token-selector-storage`, `web-accessible-resources`,
`packaging`; each test failed with the product change reverted. Gotchas:
- Playwright empties `test-results/` at the start of every run, so don't keep
  anything there (e.g. backups of files reverted to check a test fails without
  its fix).
- A sandboxed page (`Content-Security-Policy: sandbox allow-scripts`, served
  via `page.route`) has an opaque origin, so `localStorage` throws in content
  scripts too. Overriding `localStorage` from the page doesn't reach the
  content scripts' isolated world.

### 🔬 *"cloze rejects a wrong answer, and a right one moves to the next blank"* (`mc-cloze`)
Failed once in a full-suite run (1 of 4 runs on 2026-12-14), during the topic-filter
fixes. It passed 20/20 alone with `--repeat-each=20` and in every other run. Not
investigated. Unconfirmed guess: the snapshot taken right after Enter must land
inside the 1.5 s reveal, which a loaded machine may miss.

### 🔬 *"verbs paradigms"* (`paradigms-shared.js`): wait for the previous word's lemma groups to go (unconfirmed)
Intermittent hang: `toggleButton.click()` waited until the 120 s test timeout even
though `isVisible` had just returned true. Not reproduced (about 100 runs by one
agent, plus `--repeat-each=5` on every paradigm spec). Suspected mechanism: the
selection wait passed as soon as *any* `.lemma-group` existed, including the
previous word's. The loop could then grab the previous word's unexpanded toggle
just as the new render replaced it; the click re-resolves the locator, and if
the new word has no unexpanded toggle it waits forever. Fix:
`clickAndWaitForSelection` marks the existing lemma groups `data-previous-word`
before each click and only accepts a selection once they are gone (the
service-worker re-send fallback waits for an unmarked group). Clicking the
selected word again (toggle off) clears the panel, so that still falls through
to the re-send. Whether this was the cause is unconfirmed; if the hang recurs,
note it here.

### ✅ Lifecycle races made deterministic (`lifecycle-races.spec.js` and others)
Product fixes for several races, each with a test that failed before the fix. None
of them waits on timing. Each holds one step instead:
- **Gate a background message:** wrap `chrome.runtime.sendMessage` in the service
  worker (`serviceWorker.evaluate`) to fail or hold a `morph_analysis`, and restore
  it in `finally`. The worker is shared by the whole Playwright worker, so a leaked
  wrapper would break later tests.
- **Gate a side-panel message:** wrap `chrome.runtime.sendMessage` in the side panel
  page to hold the first word's `generate` replies (`reading-tutor-click-switch`).
- **Fake the debounce timer:** an init script captures `setTimeout(fn, 200)` so the
  test decides when the tab-state save fires (`a pending debounced save…`).
- **Slow-enhance hook:** a 3 s single-batch delay keeps a superseded reading tutor
  activation in flight while the next one starts.
Two rapid word clicks used to render both words (first word last). That is the
likely cause of the leftover second table in the pronoun `Prep` test below, which is
now fixed in the product. Enhance on a tab that has closed now ends quietly instead
of `alert()`ing. That alert was the dialog in the batch-processing teardown race below.

### ✅ *"switches to Translations and tables from any other sub-tab"* (`reading-tutor-click-switch`): a stale clear (product bug)
Failed about 1 run in 10: `big` was not `ʁ-highlighted` after it was clicked.
The hypothesis held. Switching to Grammar highlighter sends
`clear_reading_tutor_selection` only after three awaited requests, so a word
clicked in that window was highlighted and then cleared. Fix (2027-01-01): the
switch notes the selected word's index when it starts and sends it with the
clear; the page ignores a clear for a word that is no longer selected. New
test *"a word clicked while switching to Grammar highlighter stays highlighted"*
holds the switch's `get_reading_tutor_status` request in the side panel until
after the click, and waits for the clear's reply before asserting. Without the
fix it failed 3/3 (and the original test failed once in the same run); with
it, the spec passed 120/120 (`--repeat-each=40`).

### ✅ *"pronoun paradigms label the prepositional case "Prep""*: read only this lemma's group, atomically
Failed ~1 in 4 combined runs with 2 `Prep` tooltips instead of 1. It read the
*first* `.lemma-group .paradigm-table` in the panel and counted tooltips panel-wide,
so a second table (likely a stale reading-tutor selection render; that product race
is not fixed here) broke the count, and a noun table (same row labels) could pass in
place of the pronoun's. Now, like the adjective test above it, one poll requires
exactly one `.lemma-group` whose `h4` lemma is `я`, and reads its rows and `Prep`
count from that group only. 40/40 with `--repeat-each=10` on the whole spec file.

### ✅ Offscreen WASM leak: CG3 grammar compiled per analysis (product bug)
`vislcg3()` compiled the grammar and created an applicator on every call and never
freed them: ~1 MB of renderer memory per analysis, for the life of the offscreen
document (a likely contributor to "context degradation" below). Now one shared
applicator; measured flat memory over 900 analyses and ~30% faster analysis.
Gotcha: after a CG3 "memory access out of bounds" trap the applicator replays stale
input into the next run, so offscreen.js replaces it after any error;
`offscreen-resources.spec.js` catches that (the trap test fails without it).

### ✅ *"enhances long page without crashing"*: teardown closed the tab mid-Enhance (test race)
Intermittent `Protocol error (Page.handleJavaScriptDialog): ... session closed`.
`waitForBatchProgress` accepts progress from *any* batched run, including the reading
tutor's auto-run, so the test could end before the side panel's Enhance returned.
Teardown closes the fixture tab first; the pending Enhance then fails ("Script injection
failed: No tab with id"), the side panel `alert()`s, and closing it with the dialog open
throws. Reproduced deterministically (close the tab right after clicking Enhance)
both with and without the 2026-12-13 bug-fix batch, so it was pre-existing. Fix: after
the progress wait, also wait for `#restore-button` to be enabled (Enhance finished).

### ✅ *"pause shows resume during analysis"*: pause the initial run of a multi-batch page
The test paused a run started by clicking Refresh (two analyses), inside a single
slowed batch. When it gained "an aborted run reports `Aborted=true`, `Completed=false`"
assertions, it failed intermittently on a loaded machine: the aborted report never
arrived. ❌ Widening the per-batch delay 2000 → 5000 ms did **not** fix it (the
two-analysis dead end below, again). Redesigned like *"spinner reserves space when
hidden"*: `injectSlowEnhance` with several paragraphs, open the panel, pause the
**initial** auto-enhancement once `#reading-tutor-batch-progress` is visible, then
poll the aborted/completed attributes atomically. The exact stall in the old design
was not pinned down. Note: stress-testing with more than 4 workers says little,
because more than 4 crash from memory contention (see "Cap local workers at 4").

### ✅ Startup race: tab click before `checkAccess()` left the tutor idle (product bug)
Symptom: ~1 in 15 runs of tests that open the side panel and immediately click the
Reading tutor tab (`reading-tutor-oov`, `token-selector-selection`'s full-page
case) timed out with **no** `.ʁ-reading-tutor` spans. The "Target page, context or
browser has been closed" text was a red herring — it's the teardown after the 60 s
test timeout, not a crash. At the hang the content script, offscreen document, and
side panel all responded, but the content script reported 0 batches: analysis was
never requested. Cause: the click ran `ensureReadingTutorActive()` while access was
still unknown (so it skipped), and set `userHasInteracted`, which made `init()`
skip its own final `switchTab()` after `checkAccess()` resolved. Fixed in `init()`;
regression test in `reading-tutor-activation.spec.js` delays the access ping so the
click always lands in that window (fails 3/3 without the fix).

### ✅ Chromium new headless mode
Tests used to launch headed (and Xvfb on Linux), stealing focus on dev machines.
`channel: 'chromium'` + `headless: true` loads the extension fine; full suite passes.

### ✅ Annotator hardening for non-canonical DOM (`annotator-edge-cases.spec.js`)
Pages don't always lay text out canonically, and the annotator made only two
node-eligibility assumptions (skip `<script>`/`<style>`; exact `indexOf` of the
analyzer token in the extracted text). Two product fixes in `content.js`:
- **Skip what can't/shouldn't be annotated** in `shouldSkipNode`: foreign
  namespaces (SVG/MathML — an HTML `<span>` won't render there), untaggable
  elements (`textarea`, `select`/`option`, `title`, …), `contenteditable`
  regions, and elements hidden via `display:none` or the `hidden` attribute.
  `aria-hidden` is deliberately **not** skipped — that content is still visible
  (e.g. Duolingo's lesson words). This also stops hidden *duplicate* copies from
  being annotated.
- **Normalize invisible in-word characters** (soft hyphen, zero-width
  space/joiner, word joiner, BOM) out of the text the analyzer sees, so
  `ча`+`U+00AD`+`сто` is recognized as "часто". The chars stay in the DOM, uncovered
  between fragment spans (same mechanism as a word split across multiple nodes),
  so layout/line-break hints are preserved and the position map stays aligned.

### ✅ Whole-word handling for words split across nodes (`reading-tutor-stress.spec.js`)
Sites that wrap each character in its own element (Duolingo) make one token span
many text nodes. Stress display now shows each fragment its *slice* of the
stressed form (not the whole word per fragment — which duplicated it), clicking
any fragment highlights/selects the whole word (fragments share the
`ʁ<cohortIndex>` class, which is globally unique across batches), and the side
panel receives the whole word via `data-token-text`.

### ✅ Global timeout floor (60 s)
30 s default was too tight for cold-WASM analysis on CI; it was the proximate cause
of the *"pause shows resume during analysis"* timeout (`reading-tutor-refresh.spec.js`).
`timeout: 60000` in config; tests still raise further with `test.setTimeout()`.

### ✅ Canonical settle helpers + suite-wide rollout
Replaced ~15 ad-hoc "analysis complete" expressions with `waitForReadingTutorSettled`
(tutor) and `waitForActivitySettled` (activities). Killed every `page.waitForTimeout`
in specs.

### ✅ Product fixes that were really product bugs (not test bugs)
- **Pause race** (`pauseReadingTutorProcessing`): set the paused state *synchronously*
  before awaiting the abort round-trip, so a batch completion racing in doesn't clear
  the paused UI ("abort wins").
- **Spurious dirty after re-analysis:** the dirty observer re-flagged the page after a
  clean full re-analysis. Guarded the debounced check with `hasUnanalyzedCyrillicText`
  — "dirty" now means real unanalyzed Cyrillic remains. (Fixed the *"non-cyrillic or
  analyzed changes do not trigger auto refresh"* failure at the root.)
- **`generate` 5 s blind race** (sidepanel): a `Promise.race` returned empty data when a
  cold WASM load ran past 5 s, producing missing paradigm forms. Now awaits the real
  response (the offscreen `initWasmTools()` handshake guarantees one).
- **Per-batch `slowEnhance`:** extended the test-only delay hook into the multi-batch
  loop so pause/progress tests get a deterministic window.

### ✅ Atomic poll for batch progress
`batch-processing` polled `rltkBatchProcessed > 0` then *re-read* the dataset
separately; the re-read landed on a reset-to-0 at a new cycle's start. Fixed by
capturing the snapshot inside the poll.

### ✅ Remove `serial` mode + let config govern workers
All ~20 files were `mode: 'serial'` (defensive, from when the suite was flaky). Removed
it: on CI (1 worker) it only changes retry semantics (a failure no longer skips/retries
the whole describe — smaller blast radius); locally it enables parallelism. Verified the
two largest files (stress 16, selection 5) and the full suite pass in parallel.

### ✅ Cap local workers at 4
Default (~8 on a 16-core box) **crashed** tests with context-closed errors — memory
contention from too many 570 MB WASM contexts. Measured: 8 → crashes (33 s), **4 → stable
& fastest (~20 s)**, 2 → stable (32 s). CI stays at 1.

### ❌ Fixing *"pause shows resume during analysis"* with bigger timeouts / a "batch-2" pause anchor alone
Didn't hold on CI. Real causes were (a) the 30 s default and (b) the test doing **two**
full analyses (waited for initial auto-enhance to settle, then re-analyzed) + pause.
Fixed by **redesigning** the test to pause the *initial* auto-enhancement (one analysis)
and the global 60 s timeout.

### ❌ Fixing *"non-cyrillic or analyzed changes do not trigger auto refresh"* with a test-side settle wait alone
Reduced but didn't eliminate it — the cause was the product dirty-detection race (above),
not a missing wait.

### ❌ Default (8) workers
Context-closed crashes from memory contention. See "Cap local workers at 4".

### ❌ Giving roots fragments the `.ʁ` class (for a uniform `.ʁ` settle selector)
`.ʁ` is wired into restore (`content.js` removes all `.ʁ` spans), a click guard, and
hover CSS — root fragments would wrongly inherit all three, and a namespaced
`.ʁ-root-fragment` wouldn't match the bare `.ʁ` selector anyway. Kept roots' separate
`.rltk-root-fragment` rendering; pass `spanSelector` instead.

### ❌ `waitForActivitySettled` on the roots tests
roots is the heaviest activity (MC at max density). Full-settle (`#restore-button`
enabled = *all* MC generated) is far slower than what the tests need (they assert only
the first container/summary, which have their own waits) and tipped a degraded
single-worker context past the timeout. Reverted roots to direct element waits.

---

## Known remaining issues / not yet attempted

- 🔬 **Annotator: word split by *non-word* inline content.** `сло<sup>2</sup>во`
  (footnote/citation markers, inline badges) concatenates to `сло2во`, which
  mis-tokenizes. The invisible-char and per-character-span fixes don't help when a
  *visible* foreign character is injected mid-word. Not yet handled.
- 🔬 **Annotator: word split by a *block* element.** `shouldAddNewlineBefore`
  injects `\n` before block elements, so a word straddling a block boundary becomes
  two tokens and isn't recognized. Rare; not handled.
- 🔬 **Annotator: `visibility:hidden` and clip-based `.sr-only`.** `shouldSkipNode`
  prunes `display:none`/`hidden`, but not `visibility:hidden` (overridable by a
  visible descendant, so pruning the subtree would be wrong) nor the
  `clip:rect(0,0,0,0)` screen-reader technique (no reliable cheap signal). Hidden
  duplicate text using these still gets annotated.
- 🔬 **Context degradation over long single-worker runs.** Heavy late tests can crash on
  CI (1 worker). Parallelism mitigates locally; CI stays serial-in-one-worker for memory.
  A CG3 per-analysis leak was fixed (see Attempt log); whether that was the whole
  cause is not yet confirmed on CI.
- 🔬 **Per-worker memory.** 570 MB WASM × workers is the scaling limit. Sharing/reusing the
  offscreen across workers, or trimming model memory, would raise the safe worker count.
- 🔬 **Activity completion signal is indirect.** `waitForActivitySettled` keys off
  `#restore-button` being enabled. A dedicated content-script "enhance complete" attribute
  (like `data-rltkBatchCompleted`, but for non-batched activities) would be cleaner.
- 🔬 **`paradigm-batch.spec.js` is skipped.** If re-enabled, its `expect.poll` on progress
  text needs the atomic-snapshot pattern.
- 🔬 **Mock-setup duplication.** `openSidepanelWithMocks`-style `addInitScript` blocks are
  duplicated across `sidepanel-access-flow`, `sidepanel-reset`, `chrome-pages`. Extract a
  shared helper (deferred — the mocks differ subtly).
- 🔬 **`run-playwright.sh` browser-cache check uses the Linux path** (`~/.cache/ms-playwright`).
  On macOS browsers live in `~/Library/Caches/ms-playwright`, so the check always thinks
  they're missing and shells out to `npx playwright install`. Harmless if browsers exist,
  but worth fixing.

---

## Checklist for a new e2e test

- [ ] Open via `openFixture` / `openSidePanel` (don't inline `newPage`+`goto`+`waitForSidePanelReady`).
- [ ] Let the side panel drive injection — no manual `chrome.scripting.executeScript`.
- [ ] After enhancing, wait on the right settle helper before interacting — not bare span existence, not a sleep.
- [ ] If you only need the first element, wait on *that element* (don't force full settle on heavy activities).
- [ ] No `page.waitForTimeout`.
- [ ] If polling then asserting related state, read it atomically inside the poll.
- [ ] Clear `chrome.storage.local` in `beforeEach`; only use `mode: 'serial'` if tests genuinely depend on order/shared state (almost never).
- [ ] If it's timing-sensitive (pause/progress), use `injectSlowEnhance` + attribute anchors, not real timing.
- [ ] Keep new fixtures small and in `docs/tests/fixtures/`.
- [ ] Run it a few times locally (`workers: 4`, `retries: 0`) to shake out flakes before pushing.

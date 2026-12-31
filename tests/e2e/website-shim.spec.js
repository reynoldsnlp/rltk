// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// The companion website's chrome.* shim (docs/web/chrome-shim.js): listeners of
// frames that went away, routing while a frame reloads, storage semantics, and
// errors. Models are failed on purpose: none of this needs them.
const { test, expect } = require('@playwright/test');
const { openWebsite, analyze, failAllModels } = require('./website-helpers');

const SAMPLE = 'Москва — столица России.';

// Analyze, then wait until the reading frame has reloaded (the button is
// disabled until then).
async function analyzeAndWait(page, text) {
  await analyze(page, text);
  await expect(page.locator('#rltk-analyze')).toBeEnabled();
}

// Mark the current document in a `ctx` frame as stale. Capture its realm's
// Function: contentWindow is a proxy that follows navigation, Function isn't.
function markStale(page, ctx) {
  return page.evaluate((ctx) => {
    window.StaleFunction = document.getElementById({ content: 'rltk-reading-frame', offscreen: 'rltk-offscreen-frame' }[ctx]).contentWindow.Function;
  }, ctx);
}

// From now on, record for each message the bus dispatches to `ctx` whether it
// reaches a listener of a stale document: the marked one, or any that isn't
// the frame's live document.
function recordStaleDispatches(page, ctx) {
  return page.evaluate((ctx) => {
    const bus = window.__RLTK_BUS__;
    const frame = document.getElementById({ content: 'rltk-reading-frame', offscreen: 'rltk-offscreen-frame' }[ctx]);
    const dispatch = bus.dispatch;
    window.staleDispatches = [];
    bus.dispatch = function (target) {
      if (target === ctx) {
        window.staleDispatches.push(this.contexts[ctx].some(fn =>
          fn instanceof window.StaleFunction || !(fn instanceof frame.contentWindow.Function)));
      }
      return dispatch.apply(this, arguments);
    };
  }, ctx);
}

test.describe('Website chrome.* shim', () => {
  test('repeated Analyze leaves no listeners from old reading frames', async ({ page, baseURL }) => {
    await failAllModels(page);
    await openWebsite(page, baseURL);
    for (let i = 0; i < 4; i++) await analyzeAndWait(page, SAMPLE);

    const counts = await page.evaluate(() => {
      const frames = ['rltk-reading-frame', 'rltk-sidepanel-frame', 'rltk-offscreen-frame']
        .map(id => document.getElementById(id).contentWindow);
      const reading = frames[0];
      const isLive = fn => [window, ...frames].some(w => w && fn instanceof w.Function);
      const storage = window.__RLTK_STORAGE_LISTENERS__;
      const messages = Object.values(window.__RLTK_BUS__.contexts).flat();
      return {
        stale: [...storage, ...messages].filter(fn => !isLive(fn)).length,
        readingStorage: storage.filter(fn => fn instanceof reading.Function).length,
      };
    });
    // tokenSelector.js adds one storage listener per reading page.
    expect(counts).toEqual({ stale: 0, readingStorage: 1 });
  });

  test('a message sent while the reading frame reloads reaches the new page', async ({ page, baseURL }) => {
    await failAllModels(page);
    await openWebsite(page, baseURL);
    await analyzeAndWait(page, SAMPLE);

    await markStale(page, 'content');
    await recordStaleDispatches(page, 'content');
    const reply = await page.evaluate(() => {
      document.getElementById('rltk-paste').value = 'Другой текст.';
      document.getElementById('rltk-analyze').click();
      // Count only what's dispatched once the reload has begun: until the
      // click, the old page was the live one, and the side panel (loaded by
      // the first Analyze) may still be sending it its startup messages.
      window.staleDispatches = [];
      return chrome.tabs.sendMessage(window.__RLTK_BUS__.tabId, { action: 'ping' });
    });
    expect(reply).toEqual({ loaded: true });
    expect(await page.evaluate(() => window.staleDispatches)).not.toContain(true);
  });

  test('after Refresh models, requests go to the new offscreen frame', async ({ page, baseURL }) => {
    // A model-data request creates the offscreen frame without the side panel,
    // so nothing else sends requests (or status) meanwhile.
    const getModelData = () => page.evaluate(() => chrome.runtime.sendMessage({
      action: 'get_model_data', modelName: 'adjectivesToExcludeFromParticiples', key: 'all'
    }));
    await openWebsite(page, baseURL);
    expect((await getModelData()).success).toBe(true);
    await markStale(page, 'offscreen');

    await page.click('#rltk-menu-btn');
    await page.click('#rltk-refresh-models');
    await expect(page.locator('#rltk-model-status')).toContainText('Model cache cleared');

    await recordStaleDispatches(page, 'offscreen');
    expect((await getModelData()).success).toBe(true);
    const dispatches = await page.evaluate(() => window.staleDispatches);
    expect(dispatches.length).toBeGreaterThan(0);
    expect(dispatches).not.toContain(true);
  });

  test('a load event from an earlier navigation does not count as the new page loading', async ({ page, baseURL }) => {
    await openWebsite(page, baseURL);
    const reply = await page.evaluate(() => {
      const bus = window.__RLTK_BUS__;
      const frame = document.getElementById('rltk-offscreen-frame');
      bus.loadFrame(frame, 'offscreen', 'src', 'about:blank');
      bus.loadFrame(frame, 'offscreen', 'src', new URL('rltk/offscreen.html', location.href).href);
      // As if the about:blank load (Refresh models) arrived after the next
      // navigation (Analyze) began. Chrome hasn't been seen to do this; the
      // synthetic event makes the case deterministic.
      frame.dispatchEvent(new Event('load'));
      return bus.ensureContext('offscreen').then(() => 'ready', e => e.message);
    });
    expect(reply).toBe('ready');
  });

  test('storage.session returns copies and fires onChanged, after set and only on a change', async ({ page, baseURL }) => {
    await openWebsite(page, baseURL);
    const result = await page.evaluate(async () => {
      const changes = [];
      chrome.storage.onChanged.addListener((change, area) => changes.push({ area, change }));
      await chrome.storage.session.set({ state: { a: 1 } });
      const firedInsideSet = changes.length > 0;
      await chrome.storage.session.set({ state: { a: 1 } }); // unchanged: no event
      (await chrome.storage.session.get('state')).state.a = 2;
      await chrome.storage.session.set({ other: 1 }); // events arrive in order, so wait for this one
      await new Promise(resolve => chrome.storage.onChanged.addListener(c => { if (c.other) resolve(); }));
      return { stored: (await chrome.storage.session.get('state')).state, changes, firedInsideSet };
    });
    expect(result.stored).toEqual({ a: 1 });
    expect(result.firedInsideSet).toBe(false);
    expect(result.changes).toEqual([
      { area: 'session', change: { state: { newValue: { a: 1 } } } },
      { area: 'session', change: { other: { newValue: 1 } } },
    ]);
  });

  test('a message with no receiver fails at once, with runtime.lastError in callbacks', async ({ page, baseURL }) => {
    // The standalone offscreen page has the shim but no reading frame.
    await page.goto(`${baseURL}/rltk/offscreen.html`);
    const NO_RECEIVER = 'Could not establish connection. Receiving end does not exist.';

    const viaCallback = await page.evaluate(() => new Promise(resolve => {
      chrome.tabs.sendMessage(1, { action: 'ping' }, (response) => {
        const lastError = chrome.runtime.lastError && chrome.runtime.lastError.message;
        setTimeout(() => resolve({ response, lastError, after: chrome.runtime.lastError }));
      });
    }));
    expect(viaCallback).toEqual({ response: undefined, lastError: NO_RECEIVER, after: undefined });

    const viaPromise = await page.evaluate(() =>
      chrome.tabs.sendMessage(1, { action: 'ping' }).then(() => 'resolved', e => e.message));
    expect(viaPromise).toBe(NO_RECEIVER);
  });
});

// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Performance benchmark, not a test: skipped unless RLTK_PERF=1. Run it alone,
// in a fresh browser, so the cold run includes loading the models and the
// memory figures are this browser's only:
//   RLTK_PERF=1 npx playwright test perf-baseline.spec.js --workers=1
// It doesn't use the extensionId fixture, whose warm-up would load the models
// first. Memory is the RSS of the extension renderer process (`ps`), which hosts
// the offscreen document (with the service worker and side panel).
const { execSync } = require('child_process');
const { test, expect } = require('./fixtures');
const { openFixture, openSidePanel } = require('./test-helpers');

test.skip(!process.env.RLTK_PERF, 'benchmark: set RLTK_PERF=1 to run');

const extensionRssMb = () => execSync('ps -axo rss=,command=').toString().split('\n')
  .filter(line => line.includes('ms-playwright') && line.includes('--extension-process'))
  .reduce((sum, line) => sum + Number(line.trim().split(/\s+/)[0] || 0), 0) / 1024;

// Samples the extension process's RSS every 100 ms until stop() is called; returns { peak, last }.
function sampleRss() {
  let peak = 0;
  let last = 0;
  const timer = setInterval(() => { last = extensionRssMb(); peak = Math.max(peak, last); }, 100);
  return () => { clearInterval(timer); last = extensionRssMb(); return { peak: Math.round(Math.max(peak, last)), last: Math.round(last) }; };
}

// In the page: the time (page clock) when the first new Reading Tutor span on
// screen appears, and when the next batched run completes. A new run keeps the
// previous run's Completed=true until it publishes progress, so wait for false first.
async function watchRun(page) {
  await page.evaluate(() => {
    const t = window.__rltkPerf = { start: performance.now(), firstOnScreen: null, done: null };
    const old = new Set(document.querySelectorAll('.ʁ-reading-tutor'));
    const runBefore = document.documentElement.dataset.rltkBatchRun;
    let started = false;
    const check = () => {
      if (t.firstOnScreen === null && Array.from(document.querySelectorAll('.ʁ-reading-tutor'))
        .some(s => { const r = s.getBoundingClientRect(); return !old.has(s) && r.bottom > 0 && r.top < innerHeight; })) {
        t.firstOnScreen = performance.now() - t.start;
      }
      const d = document.documentElement.dataset;
      if (d.rltkBatchRun !== runBefore && d.rltkBatchCompleted === 'false') started = true;
      if (t.done === null && started && d.rltkBatchCompleted === 'true') {
        t.done = performance.now() - t.start;
      }
    };
    new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  });
}

async function runResult(page) {
  await expect.poll(() => page.evaluate(() => window.__rltkPerf.done !== null), { timeout: 240000 }).toBe(true);
  return page.evaluate(() => ({
    firstOnScreenMs: Math.round(window.__rltkPerf.firstOnScreen),
    completeMs: Math.round(window.__rltkPerf.done),
    batches: Number(document.documentElement.dataset.rltkBatchTotal),
    spans: document.querySelectorAll('.ʁ-reading-tutor').length
  }));
}

// Records, in the service worker, the messages it sends to the offscreen document
// for `url` and the offscreen-document checks (getContexts, ping) it makes.
async function recordMessages(serviceWorker, url) {
  await serviceWorker.evaluate((url) => {
    const send = chrome.runtime.sendMessage;
    const getContexts = chrome.runtime.getContexts;
    const s = self.__rltkPerf = { analysis: 0, analysisReplyKB: 0, analysisMs: 0, generate: 0, generateInputs: 0, getContexts: 0, ping: 0 };
    self.__rltkPerfRestore = () => { chrome.runtime.sendMessage = send; chrome.runtime.getContexts = getContexts; };
    chrome.runtime.getContexts = (...args) => { s.getContexts++; return getContexts.apply(chrome.runtime, args); };
    chrome.runtime.sendMessage = async (message, ...rest) => {
      if (message?.action === 'ping') s.ping++;
      const start = performance.now();
      const reply = await send.call(chrome.runtime, message, ...rest);
      if (message?.target === 'offscreen' && message.sourceUrl === url) {
        if (message.action === 'morph_analysis') {
          s.analysis++;
          s.analysisMs += performance.now() - start;
          s.analysisReplyKB += JSON.stringify(reply).length / 1024;
        } else if (message.action === 'generate') {
          s.generate++;
          s.generateInputs += message.requests ? message.requests.length : 1;
        }
      }
      return reply;
    };
  }, url);
  return async () => {
    const s = await serviceWorker.evaluate(() => { self.__rltkPerfRestore(); return self.__rltkPerf; });
    return { ...s, analysisReplyKB: Math.round(s.analysisReplyKB), analysisMs: Math.round(s.analysisMs) };
  };
}

test('performance baseline', async ({ browserContext, serviceWorker }, testInfo) => {
  test.setTimeout(600000);
  const extensionId = new URL(serviceWorker.url()).host;
  const page = await browserContext.newPage();
  const { fixtureUrl, tabId } = await openFixture(page, browserContext, testInfo, 'batch-processing.html');
  await page.bringToFront();
  expect(await serviceWorker.evaluate(async () =>
    (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length)).toBe(0);
  const rssBefore = Math.round(extensionRssMb());

  // Cold: the first Reading Tutor run loads the models.
  let stopRss = sampleRss();
  await watchRun(page);
  const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
  const cold = await runResult(page);
  const coldRss = stopRss();

  // Warm: re-analyze with the models loaded.
  await expect(sidePanelPage.locator('#reading-tutor-refresh')).toBeVisible();
  const stopMessages = await recordMessages(serviceWorker, fixtureUrl);
  stopRss = sampleRss();
  await watchRun(page);
  await sidePanelPage.locator('#reading-tutor-refresh').click();
  const warm = await runResult(page);
  const warmRss = stopRss();
  const messages = await stopMessages();

  // Round trip of a small request: side panel -> background -> offscreen.
  const ipc = await sidePanelPage.evaluate(async () => {
    const times = [];
    for (let i = 0; i < 200; i++) {
      const start = performance.now();
      await chrome.runtime.sendMessage({ action: 'generate', input: 'книга+N+Fem+Inan+Sg+Gen' });
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return { medianMs: +times[100].toFixed(2), p90Ms: +times[180].toFixed(2) };
  });

  const result = {
    cold: { ...cold, rssPeakMB: coldRss.peak, rssAfterMB: coldRss.last },
    warm: { ...warm, rssPeakMB: warmRss.peak, rssAfterMB: warmRss.last },
    rssBeforeMB: rssBefore,
    warmMessages: messages,
    smallRequestRoundTrip: ipc
  };
  console.log(JSON.stringify(result, null, 2));
  await testInfo.attach('perf.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
});

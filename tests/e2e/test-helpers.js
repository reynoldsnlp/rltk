const { expect } = require('@playwright/test');

async function waitForFixtureTabId(browserContext, fixtureUrl, options = {}) {
  const timeout = options.timeout ?? 15000;
  const pollInterval = options.pollInterval ?? 200;
  const serviceWorker = browserContext.serviceWorkers()[0] || await browserContext.waitForEvent('serviceworker');
  const start = Date.now();

  while (Date.now() - start < timeout) {
    const tabId = await serviceWorker.evaluate(async (targetUrl) => {
      const exact = await chrome.tabs.query({ url: targetUrl });
      return exact.length > 0 ? exact[0].id : null;
    }, fixtureUrl);

    if (tabId) {
      return tabId;
    }
    await new Promise(resolve => setTimeout(resolve, pollInterval));
  }

  throw new Error(`Timed out waiting for tab with URL: ${fixtureUrl}`);
}

async function waitForSidePanelReady(sidePanelPage, options = {}) {
  const waitForReadingTutor = options.waitForReadingTutor !== false;
  await sidePanelPage.waitForLoadState('domcontentloaded');
  await sidePanelPage.waitForSelector('.tab-button[data-tab="reading-tutor"]', { timeout: 10000 });
  await sidePanelPage.waitForSelector('#topic-menu', { timeout: 10000, state: 'attached' });
  await sidePanelPage.waitForSelector('#activity-menu', { timeout: 10000, state: 'attached' });
  await sidePanelPage.waitForSelector('#enhance-button', { timeout: 10000, state: 'attached' });
  if (waitForReadingTutor) {
    await sidePanelPage.waitForFunction(() => {
      const loading = document.getElementById('loading');
      const loadingHidden = !loading || getComputedStyle(loading).display === 'none';
      const container = document.getElementById('reading-tutor-results');
      const prepDone = !container || !container.textContent.includes('Preparing text...');
      return loadingHidden && prepDone;
    }, { timeout: 20000 });
  }
}

// Open a fixture page in the current tab and return its URL + the tab id the
// extension assigned it. Collapses the goto + waitForFixtureTabId pair that
// ~25 specs duplicate, each slightly differently.
async function openFixture(page, browserContext, testInfo, fixtureName) {
  const baseURL = testInfo.project.use.baseURL;
  const fixtureUrl = `${baseURL}/tests/fixtures/${fixtureName}`;
  await page.goto(fixtureUrl);
  const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);
  return { fixtureUrl, tabId };
}

// Open the side panel bound to a given tab and wait for it to be ready.
// `dev: true` opens it in dev mode, so Reading Tutor spans carry their readings
// as data-readings and data-removed-readings.
async function openSidePanel(browserContext, extensionId, tabId, options = {}) {
  const sidePanelPage = await browserContext.newPage();
  const dev = options.dev ? '&dev=true' : '';
  await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}${dev}`);
  await waitForSidePanelReady(sidePanelPage, options);
  return sidePanelPage;
}

// On an open side panel: switch to Reading activities, pick a topic and
// activity, set the minimum words between exercises (0 = every eligible
// token), and click Enhance.
async function startActivity(sidePanelPage, topic, activity, { minDistance = 0 } = {}) {
  await sidePanelPage.click('.tab-button[data-tab="reading-activities"]');
  await sidePanelPage.selectOption('#topic-menu', topic);
  await sidePanelPage.waitForFunction(() => {
    const select = document.querySelector('#activity-menu');
    return select && select.options.length > 1;
  }, { timeout: 5000 });
  await sidePanelPage.selectOption('#activity-menu', activity);
  await sidePanelPage.$eval('#density-slider', (el, value) => {
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, minDistance);
  await sidePanelPage.click('#enhance-button');
}

// Open a fixture, open its side panel, and start a reading activity on it
// (every eligible token). Returns the side panel page.
async function startFixtureActivity({ page, browserContext, extensionId, testInfo }, fixtureName, topic, activity) {
  const { tabId } = await openFixture(page, browserContext, testInfo, fixtureName);
  const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
  await startActivity(sidePanelPage, topic, activity);
  return sidePanelPage;
}

// Distractors are generated asynchronously after the MC containers render, so
// poll (atomically, in one wait that fits the test timeout) until the select in
// each `#paragraphId` is populated. Returns { paragraphId: sortedOptions }.
// With `withCorrect`, each option is [value, isCorrect].
// A container whose select was replaced by plain text (distractor generation
// failed) deliberately returns a string, so the caller's toEqual fails with a
// readable message instead of the poll timing out.
async function mcOptions(page, containerClass, paragraphIds, { withCorrect = false } = {}) {
  let options = null;
  await expect.poll(() => page.evaluate(([cls, ids, withCorrect]) => {
    const result = {};
    for (const id of ids) {
      const container = document.querySelector(`#${id} .${cls}`);
      if (!container) return null;
      const select = container.querySelector('select');
      const values = select ? Array.from(select.options).slice(1)
        .map(o => (withCorrect ? [o.value, o.dataset.isCorrect === 'true'] : o.value)) : null;
      if (select && !values.length) return null;
      result[id] = values ? values.sort() : 'fell back to plain text';
    }
    return result;
  }, [containerClass, paragraphIds, withCorrect]).then(r => (options = r)), { timeout: 45000 }).toBeTruthy();
  return options;
}

// Canonical "reading tutor analysis has settled" wait. The two weak signals
// specs use today each race: ".ʁ-reading-tutor spans exist" is true mid-analysis
// (spans stream in), and the refresh button is hidden while processing. Waiting
// for BOTH — spans present AND #reading-tutor-refresh-wrapper visible (it is
// display:none during processing, restored when done) — is the one signal that
// reliably means "safe to interact." Prefer this over either half alone.
async function waitForReadingTutorSettled(page, sidePanelPage, options = {}) {
  const timeout = options.timeout ?? 60000;
  await page.waitForFunction(
    () => document.querySelectorAll('.ʁ-reading-tutor').length > 0,
    { timeout }
  );
  if (sidePanelPage) {
    await expect(sidePanelPage.locator('#reading-tutor-refresh-wrapper'))
      .toBeVisible({ timeout: 15000 });
  }
}

// Canonical "reading-activities enhancement has settled" wait — the activity
// analog of waitForReadingTutorSettled. Reading activities have no refresh
// wrapper, but after a successful enhance the side panel's setCompletedState()
// enables #restore-button (it is disabled both initially and while processing)
// and drops the enhance button's 'Processing...' label. Waiting on those — plus
// the activity's spans existing — means all spans are rendered, not streaming.
//
// Pass spanSelector to assert a specific activity rendered (e.g. '.ʁ-noun-mc');
// it defaults to '.ʁ' (any enhanced span). Intended for the small, non-batched
// fixtures activity tests use; batched pages should poll rltkBatch* instead.
async function waitForActivitySettled(page, sidePanelPage, options = {}) {
  const { spanSelector = '.ʁ', timeout = 60000 } = options;
  await page.waitForFunction(
    (sel) => document.querySelectorAll(sel).length > 0,
    spanSelector,
    { timeout }
  );
  if (sidePanelPage) {
    await expect(sidePanelPage.locator('#restore-button')).toBeEnabled({ timeout: 15000 });
    await expect(sidePanelPage.locator('#enhance-button')).not.toHaveText('Processing...', { timeout: 15000 });
  }
}

// Test-only hook: slow each analysis batch so timing-dependent flows (pausing
// mid-analysis, observing batch progress) get a deterministic window instead of
// racing real analysis speed. Optionally replace #target with `paragraphs`
// copies of `paragraphText` to control how many batches the page splits into
// (a paragraph of 2,000 characters or more is a batch of its own).
async function injectSlowEnhance(page, { delayMs = 1500, paragraphs = null, paragraphText = null } = {}) {
  await page.evaluate(({ delay, count, text }) => {
    document.documentElement.dataset.rltkTestSlowEnhance = String(delay);
    if (count && text) {
      const target = document.getElementById('target');
      if (target) {
        target.innerHTML = Array.from({ length: count }, () => `<p>${text}</p>`).join('');
      }
    }
  }, { delay: delayMs, count: paragraphs, text: paragraphText });
}

module.exports = {
  waitForFixtureTabId,
  waitForSidePanelReady,
  openFixture,
  openSidePanel,
  startActivity,
  startFixtureActivity,
  mcOptions,
  waitForReadingTutorSettled,
  waitForActivitySettled,
  injectSlowEnhance,
};

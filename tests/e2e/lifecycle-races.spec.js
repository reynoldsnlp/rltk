// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Lifecycle and race-condition regressions. Each race is made deterministic by
// holding one step (a gated message, a fake debounce timer, or the slow-enhance
// hook) instead of relying on timing.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { openFixture, openSidePanel, waitForReadingTutorSettled, waitForSidePanelReady, injectSlowEnhance } = require('./test-helpers');

test.describe('Lifecycle races', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('simultaneous injection requests for a fresh tab inject once', async ({ page, browserContext, serviceWorker }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');

    // ensureContentScriptLoaded is the function under test, so call it directly
    // (not via the side panel) to make two requests race; count its injections.
    const injections = await serviceWorker.evaluate(async (id) => {
      const executeScript = chrome.scripting.executeScript;
      let count = 0;
      chrome.scripting.executeScript = (...args) => {
        count++;
        return executeScript.apply(chrome.scripting, args);
      };
      try {
        await Promise.all([ensureContentScriptLoaded(id), ensureContentScriptLoaded(id)]);
      } finally {
        chrome.scripting.executeScript = executeScript;
      }
      return count;
    }, tabId);

    expect(injections).toBe(1);
  });

  test('resuming after a failed batch does not reuse cohort indices', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    test.setTimeout(120000);
    const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-mutation.html');
    await page.bringToFront();

    // Several ~10 KB batches: the first contains "Первый", the last "Последний".
    await page.evaluate(() => {
      const paragraph = (word) => `<p>${`${word} тестовый текст. `.repeat(100)}</p>`;
      document.getElementById('target').innerHTML =
        paragraph('Первый') + paragraph('Это').repeat(13) + paragraph('Последний');
    });

    // In the background: fail the first batch's analysis, and hold the last
    // batch's result until the test has aborted the run.
    await serviceWorker.evaluate(() => {
      const original = chrome.runtime.sendMessage;
      const send = original.bind(chrome.runtime);
      let releaseLast;
      const lastGate = new Promise(resolve => { releaseLast = resolve; });
      self.__rltkTestLastHeld = false;
      self.__rltkTestRestore = () => {
        releaseLast();
        chrome.runtime.sendMessage = original;
      };
      self.__rltkTestReleaseLast = releaseLast;
      chrome.runtime.sendMessage = async (message, ...rest) => {
        if (message?.target === 'offscreen' && message.action === 'morph_analysis') {
          if (message.text.includes('Первый')) return { success: false, error: 'Test batch failure' };
          if (message.text.includes('Последний') && !self.__rltkTestLastHeld) {
            self.__rltkTestLastHeld = true;
            const response = await send(message, ...rest);
            await lastGate;
            return response;
          }
        }
        return send(message, ...rest);
      };
    });

    try {
      await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
      const dataset = () => page.evaluate(() => ({ ...document.documentElement.dataset }));

      // Abort the initial run (as Pause does) while its last batch is held,
      // then let that batch return: the run stops just before it.
      await expect.poll(() => serviceWorker.evaluate(() => self.__rltkTestLastHeld), { timeout: 60000 }).toBe(true);
      await serviceWorker.evaluate((id) => chrome.tabs.sendMessage(id, { action: 'abort' }), tabId);
      await serviceWorker.evaluate(() => self.__rltkTestReleaseLast());
      let aborted;
      await expect.poll(async () => (aborted = await dataset()).rltkBatchAborted, { timeout: 30000 }).toBe('true');
      expect(Number(aborted.rltkBatchFailed)).toBe(1);

      // Resume from where it stopped (as Resume does).
      await serviceWorker.evaluate(({ id, from }) => chrome.tabs.sendMessage(id, {
        action: 'enhance',
        selections: { topic: 'reading-tutor', filter: 'all', activity: 'explore' },
        resumeFromBatch: from
      }), { id: tabId, from: Number(aborted.rltkBatchProcessed) });
      await expect.poll(async () => {
        const d = await dataset();
        return `run=${d.rltkBatchRun} completed=${d.rltkBatchCompleted}`;
      }, { timeout: 60000 }).toBe(`run=${Number(aborted.rltkBatchRun) + 1} completed=true`);

      // Every word has its own global cohort index.
      const indices = await page.evaluate(() => Array.from(document.querySelectorAll('.ʁ-reading-tutor'))
        .map(span => Array.from(span.classList).find(c => /^ʁ\d+$/.test(c))));
      expect(indices.length).toBeGreaterThan(0);
      expect(new Set(indices).size).toBe(indices.length);
    } finally {
      await serviceWorker.evaluate(() => self.__rltkTestRestore());
    }
  });

  test('a superseded reading tutor activation does not end the newer one', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-mutation.html');
    await page.bringToFront();
    // Hold each (single-batch) analysis for 3 s, so the first activation is
    // still in flight when the second starts.
    await injectSlowEnhance(page, { delayMs: 3000 });
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
    await expect(sidePanelPage.locator('#reading-tutor-spinner')).toBeVisible();

    // Record the results panel each time the refresh button reappears (processing ended).
    await sidePanelPage.evaluate(() => {
      const wrapper = document.getElementById('reading-tutor-refresh-wrapper');
      window.__shownWith = [];
      new MutationObserver(() => {
        if (wrapper.style.display !== 'none') {
          window.__shownWith.push(document.getElementById('reading-tutor-results').innerHTML);
        }
      }).observe(wrapper, { attributes: true, attributeFilter: ['style'] });
    });

    // Leave and re-enter the tutor: the first activation goes stale, a second starts.
    await sidePanelPage.click('.tab-button[data-tab="reading-activities"]');
    await sidePanelPage.click('.tab-button[data-tab="reading-tutor"]');
    await sidePanelPage.evaluate(() => { window.__shownWith = []; });
    await waitForReadingTutorSettled(page, sidePanelPage);

    // Processing ended only once the second activation had its result (the
    // first one's late "aborted" reply must neither show an error nor end it).
    const shownWith = await sidePanelPage.evaluate(() => window.__shownWith);
    expect(shownWith.length).toBeGreaterThan(0);
    for (const html of shownWith) expect(html).toBe('<div class="info"></div>');
  });

  test('a pending debounced save does not write into the next tab', async ({ browserContext, extensionId }) => {
    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.addInitScript(() => {
      const TAB_A = 101;
      const TAB_B = 202;
      // Two accessible tabs; A is active. No debugTabId, so saves target the current tab.
      chrome.tabs.query = async () => [{ id: TAB_A }];
      chrome.tabs.get = async (id) => ({ id, url: 'https://example.com/' });
      chrome.tabs.sendMessage = async () => ({ success: true, loaded: true, hasSelection: false });
      chrome.tabs.onActivated.addListener = (listener) => { window.__onActivated = listener; };
      chrome.runtime.sendMessage = async (message) => (message?.action === 'get_reading_tutor_status'
        ? { success: true, data: { count: 1 } }
        : { success: true, data: {} });
      window.__runtimeListeners = [];
      const addListener = chrome.runtime.onMessage.addListener.bind(chrome.runtime.onMessage);
      chrome.runtime.onMessage.addListener = (listener) => {
        window.__runtimeListeners.push(listener);
        return addListener(listener);
      };

      // In-memory session storage; loading tab B's state waits on a gate.
      const session = {};
      window.__savedKeys = [];
      window.__loadingB = false;
      const gateB = new Promise(resolve => { window.__releaseB = resolve; });
      chrome.storage.session.get = async (key) => {
        if (key === `tabState_${TAB_B}`) {
          window.__loadingB = true;
          await gateB;
        }
        return key in session ? { [key]: session[key] } : {};
      };
      chrome.storage.session.set = async (items) => {
        window.__savedKeys.push(...Object.keys(items));
        Object.assign(session, items);
      };

      // Fake the tab-state debounce timer (scheduleTabStateSave's callback) so the
      // test decides when it fires.
      const realSetTimeout = window.setTimeout;
      const realClearTimeout = window.clearTimeout;
      const debounced = new Map();
      let nextId = 0;
      window.setTimeout = (fn, ms, ...args) => {
        if (!String(fn).includes('saveTabState')) return realSetTimeout(fn, ms, ...args);
        const id = `debounced-${++nextId}`;
        debounced.set(id, fn);
        return id;
      };
      window.clearTimeout = (id) => debounced.delete(id) || realClearTimeout(id);
      window.__fireDebounced = async () => {
        const fns = Array.from(debounced.values());
        debounced.clear();
        fns.forEach(fn => fn());
        // Let the async save finish (it only awaits promise jobs here).
        await new Promise(resolve => realSetTimeout(resolve, 0));
      };
    });
    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html`);
    await waitForSidePanelReady(sidePanelPage);
    await sidePanelPage.waitForFunction(() => typeof window.__onActivated === 'function');

    // A selection change on tab A schedules a save; the user switches to B first.
    await sidePanelPage.evaluate(() => {
      window.__savedKeys = [];
      window.__runtimeListeners.forEach(l => l({ action: 'selection_state', hasSelection: true }, { tab: { id: 101 } }, () => {}));
      window.__onActivated({ tabId: 202 });
    });
    await sidePanelPage.waitForFunction(() => window.__loadingB);

    // While B's state is loading, the pending timer fires, and a late change
    // schedules another save, which fires too.
    const savedKeys = await sidePanelPage.evaluate(async () => {
      await window.__fireDebounced();
      window.__runtimeListeners.forEach(l => l({ action: 'selection_state', hasSelection: false }, { tab: { id: 202 } }, () => {}));
      await window.__fireDebounced();
      window.__releaseB();
      return window.__savedKeys;
    });
    expect(savedKeys).toEqual(['tabState_101']);
  });

  test('enhancing a tab that has closed ends quietly, without an alert or access modal', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    // Hold the side panel's first access check (its content script injection)
    // until the tab has closed, as on a slow machine.
    await serviceWorker.evaluate((id) => {
      const original = ensureContentScriptLoaded;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      self.__rltkTestInjectHeld = false;
      self.__rltkTestRestore = () => {
        release();
        self.ensureContentScriptLoaded = original;
      };
      self.ensureContentScriptLoaded = async (tabId) => {
        if (tabId === id && !self.__rltkTestInjectHeld) {
          self.__rltkTestInjectHeld = true;
          await gate;
        }
        return original(tabId);
      };
    }, tabId);

    try {
      const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
      await expect.poll(() => serviceWorker.evaluate(() => self.__rltkTestInjectHeld)).toBe(true);
      await sidePanelPage.click('.tab-button[data-tab="reading-activities"]');
      await sidePanelPage.selectOption('#topic-menu', 'nouns');
      await sidePanelPage.waitForFunction(() => document.querySelector('#activity-menu').options.length > 1);
      await sidePanelPage.selectOption('#activity-menu', 'mc');

      const dialogs = [];
      const dialogShown = new Promise(resolve => sidePanelPage.on('dialog', (dialog) => {
        dialogs.push(dialog.message());
        dialog.dismiss().catch(() => {});
        resolve();
      }));
      const quietEnd = sidePanelPage.waitForEvent('console', {
        predicate: (message) => message.text().includes(`tab ${tabId} was closed`)
      });

      await page.close();
      // The access check looks the tab up once its injection fails; resolve
      // after that lookup (and not another caller's) and what the check does with it.
      await sidePanelPage.evaluate((id) => {
        const get = chrome.tabs.get.bind(chrome.tabs);
        window.__rltkTabLookedUp = new Promise(resolve => {
          chrome.tabs.get = (tabId) => {
            const result = get(tabId);
            if (tabId === id && new Error().stack.includes('checkAccess')) result.catch(() => {}).then(() => setTimeout(resolve, 0));
            return result;
          };
        });
      }, tabId);
      await serviceWorker.evaluate(() => self.__rltkTestRestore());
      await sidePanelPage.evaluate(() => window.__rltkTabLookedUp);
      await expect(sidePanelPage.locator('#access-modal')).toBeHidden();

      await sidePanelPage.click('#enhance-button');
      await Promise.race([dialogShown, quietEnd]);

      expect(dialogs).toEqual([]);
      await expect(sidePanelPage.locator('#enhance-button')).toHaveText('Enhance');
    } finally {
      await serviceWorker.evaluate(() => self.__rltkTestRestore());
    }
  });
});

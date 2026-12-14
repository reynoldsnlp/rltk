// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { waitForSidePanelReady } = require('./test-helpers');


test.describe('Sidepanel access and reset flow', () => {
  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  async function openSidepanelWithMocks(browserContext, extensionId, {
    debugTabId,
    tabUrl,
    allowAccess = false,
    sessionState = {},
    localState = {},
    readingTutorProcessedCount = 1
  } = {}) {
    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.addInitScript((args) => {
      const {
        debugTabId,
        tabUrl,
        allowAccess,
        sessionState,
        localState,
        readingTutorProcessedCount
      } = args;

      window.__allowAccess = allowAccess;
      window.__runtimeMessages = [];
      window.__dispatchRuntimeMessage = (payload) => {
        (window.__runtimeMessageListeners || []).forEach((listener) => listener(payload, {}, () => {}));
      };

      window.__tabUpdatedListeners = [];
      const originalTabUpdatedAdd = chrome.tabs.onUpdated.addListener.bind(chrome.tabs.onUpdated);
      chrome.tabs.onUpdated.addListener = (listener) => {
        window.__tabUpdatedListeners.push(listener);
        return originalTabUpdatedAdd(listener);
      };

      const originalOnMessageAdd = chrome.runtime.onMessage.addListener.bind(chrome.runtime.onMessage);
      chrome.runtime.onMessage.addListener = (listener) => {
        window.__runtimeMessageListeners = window.__runtimeMessageListeners || [];
        window.__runtimeMessageListeners.push(listener);
        return originalOnMessageAdd(listener);
      };

      const originalTabsGet = chrome.tabs.get.bind(chrome.tabs);
      chrome.tabs.get = (tabId) => {
        if (tabId === debugTabId) {
          return Promise.resolve({ id: tabId, url: tabUrl });
        }
        return originalTabsGet(tabId);
      };

      const originalTabsSendMessage = chrome.tabs.sendMessage.bind(chrome.tabs);
      chrome.tabs.sendMessage = (tabId, message) => {
        if (tabId === debugTabId && !window.__allowAccess) {
          return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
        }
        if (message && message.action === 'get_reading_tutor_status') {
          return Promise.resolve({ success: true, count: readingTutorProcessedCount });
        }
        return originalTabsSendMessage(tabId, message);
      };

      const originalRuntimeSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message) => {
        window.__runtimeMessages.push(message);
        if (message && message.action === 'inject_content_script') {
          return Promise.resolve({ success: window.__allowAccess });
        }
        if (message && message.action === 'enhance') {
          return Promise.resolve({ success: true });
        }
        // Background wraps content-script replies as { success, data }. The page
        // has reading-tutor spans only once it has been enhanced.
        if (message && message.action === 'get_reading_tutor_status') {
          const enhanced = window.__runtimeMessages.some((m) => m && m.action === 'enhance');
          return Promise.resolve({ success: true, data: { count: enhanced ? readingTutorProcessedCount : 0 } });
        }
        if (message && message.action === 'get_text_hash') {
          return Promise.resolve({ success: true, data: { hash: 'hash' } });
        }
        return originalRuntimeSendMessage(message);
      };

      if (chrome.storage && chrome.storage.session) {
        chrome.storage.session.get = (keys, callback) => {
          const result = {};
          const keyList = Array.isArray(keys) ? keys : [keys];
          keyList.forEach((key) => {
            if (sessionState && Object.prototype.hasOwnProperty.call(sessionState, key)) {
              result[key] = sessionState[key];
            }
          });
          if (typeof callback === 'function') {
            callback(result);
            return undefined;
          }
          return Promise.resolve(result);
        };
        chrome.storage.session.set = (items, callback) => {
          if (typeof callback === 'function') {
            callback();
            return undefined;
          }
          return Promise.resolve();
        };
      }

      if (chrome.storage && chrome.storage.local) {
        chrome.storage.local.get = (keys, callback) => {
          const result = {};
          const keyList = Array.isArray(keys) ? keys : [keys];
          keyList.forEach((key) => {
            if (localState && Object.prototype.hasOwnProperty.call(localState, key)) {
              result[key] = localState[key];
            }
          });
          if (typeof callback === 'function') {
            callback(result);
            return undefined;
          }
          return Promise.resolve(result);
        };
        chrome.storage.local.set = (items, callback) => {
          if (typeof callback === 'function') {
            callback();
            return undefined;
          }
          return Promise.resolve();
        };
      }
    }, { debugTabId, tabUrl, allowAccess, sessionState, localState, readingTutorProcessedCount });

    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${debugTabId}`);
    await waitForSidePanelReady(sidePanelPage, { waitForReadingTutor: false });
    return sidePanelPage;
  }

  test('denied access clears reading tutor UI and shows Access Required modal', async ({ browserContext, extensionId }) => {
    const sidePanelPage = await openSidepanelWithMocks(browserContext, extensionId, {
      debugTabId: 1,
      tabUrl: 'https://example.com',
      allowAccess: false
    });

    const accessModal = sidePanelPage.locator('#access-modal');
    const chromeModal = sidePanelPage.locator('#chrome-access-modal');
    const readingTutorResults = sidePanelPage.locator('#reading-tutor-results');
    const readingTutorInstructions = sidePanelPage.locator('#reading-tutor-instructions');

    await expect(accessModal).toBeVisible();
    await expect(chromeModal).toBeHidden();
    await expect(readingTutorResults).toBeEmpty();
    // Vocabulary is the default sub-tab, so the Translations panel (which holds
    // the instructions) starts hidden. Switch to it to confirm it was reset —
    // dispatched programmatically since the access modal overlays the buttons.
    await sidePanelPage.evaluate(() =>
      document.querySelector('.sub-tab-button[data-subtab="translations-and-tables"]').click()
    );
    await expect(readingTutorInstructions).toBeVisible();
  });

  test('chrome pages show chrome modal', async ({ browserContext, extensionId }) => {
    const sidePanelPage = await openSidepanelWithMocks(browserContext, extensionId, {
      debugTabId: 2,
      tabUrl: 'chrome://version',
      allowAccess: true
    });

    await expect(sidePanelPage.locator('#chrome-access-modal')).toBeVisible();
    await expect(sidePanelPage.locator('#access-modal')).toBeHidden();
  });

  test('chrome injection errors show chrome modal', async ({ browserContext, extensionId }) => {
    const sidePanelPage = await openSidepanelWithMocks(browserContext, extensionId, {
      debugTabId: 4,
      tabUrl: 'chrome://extensions',
      allowAccess: false
    });

    await sidePanelPage.evaluate(() => {
      chrome.runtime.sendMessage = () => Promise.resolve({
        success: false,
        error: 'Cannot access this page. Script injection failed: Cannot access a chrome:// URL'
      });
      chrome.tabs.get = () => Promise.reject(new Error('tabs.get failed'));
    });

    await sidePanelPage.evaluate(() => {
      const listeners = window.__runtimeMessageListeners || [];
      listeners.forEach((listener) => listener({ action: 'access_granted', tabId: 4 }, {}, () => {}));
    });

    await expect(sidePanelPage.locator('#chrome-access-modal')).toBeVisible();
    await expect(sidePanelPage.locator('#access-modal')).toBeHidden();
  });

  test('a tab that became a chrome page after a failed injection also clears the reading tutor', async ({ browserContext, extensionId }) => {
    const debugTabId = 6;
    const sidePanelPage = await openSidepanelWithMocks(browserContext, extensionId, {
      debugTabId,
      tabUrl: 'https://example.com',
      allowAccess: false
    });
    await expect(sidePanelPage.locator('#access-modal')).toBeVisible();

    // The first URL check passes, the ping and the injection fail with a generic
    // error, and by the second URL check the tab shows a chrome:// page.
    await sidePanelPage.evaluate((tabId) => {
      let urlChecks = 0;
      chrome.tabs.get = () => Promise.resolve({ id: tabId, url: urlChecks++ ? 'chrome://newtab' : 'https://example.com' });
      window.__tabMessages = [];
      chrome.tabs.sendMessage = (id, message) => {
        window.__tabMessages.push(message.action);
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      };
      chrome.runtime.sendMessage = () => Promise.resolve({ success: false, error: 'Script injection failed' });
      window.__dispatchRuntimeMessage({ action: 'access_granted', tabId });
    }, debugTabId);

    await expect(sidePanelPage.locator('#chrome-access-modal')).toBeVisible();
    await expect(sidePanelPage.locator('#access-modal')).toBeHidden();
    expect(await sidePanelPage.evaluate(() => window.__tabMessages)).toContain('clear_reading_tutor_selection');
  });

  test('chrome modal clears after navigation to regular URL', async ({ browserContext, extensionId }) => {
    const debugTabId = 5;
    const sidePanelPage = await openSidepanelWithMocks(browserContext, extensionId, {
      debugTabId,
      tabUrl: 'chrome://newtab',
      allowAccess: false
    });

    await expect(sidePanelPage.locator('#chrome-access-modal')).toBeVisible();

    await sidePanelPage.evaluate((tabId) => {
      chrome.tabs.get = () => Promise.resolve({ id: tabId, url: 'https://example.com' });
      const listeners = window.__tabUpdatedListeners || [];
      listeners.forEach((listener) => listener(tabId, { status: 'complete' }, { id: tabId, active: true }));
    }, debugTabId);

    await expect(sidePanelPage.locator('#chrome-access-modal')).toBeHidden();
    await expect(sidePanelPage.locator('#access-modal')).toBeVisible();
  });

  test('access granted triggers reading tutor processing on the new tab', async ({ browserContext, extensionId }) => {
    const debugTabId = 3;
    const sidePanelPage = await openSidepanelWithMocks(browserContext, extensionId, {
      debugTabId,
      tabUrl: 'https://example.com',
      allowAccess: false,
      readingTutorProcessedCount: 1
    });

    await expect(sidePanelPage.locator('#access-modal')).toBeVisible();

    await sidePanelPage.evaluate((tabId) => {
      window.__allowAccess = true;
      window.__dispatchRuntimeMessage({ action: 'access_granted', tabId });
    }, debugTabId);

    await expect.poll(async () => {
      return sidePanelPage.evaluate(() => {
        return window.__runtimeMessages.some((message) => message && message.action === 'enhance');
      });
    }).toBe(true);
  });
});

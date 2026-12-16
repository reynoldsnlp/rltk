// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// How background.js forwards requests to the offscreen document.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');

test.describe('Background offscreen forwarding', () => {
  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  // An extension page to send requests from, as the side panel would.
  async function openExtensionPage(browserContext, extensionId) {
    const page = await browserContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/rltk/background.js`);
    return page;
  }

  const generate = (page) => page.evaluate(() =>
    chrome.runtime.sendMessage({ action: 'generate', input: 'книга+N+Fem+Inan+Sg+Gen' }));

  // In the service worker: count offscreen checks (getContexts, ping), and make
  // the first `failForwards` forwarded requests fail as if the document were gone.
  async function instrument(serviceWorker, failForwards = 0) {
    await serviceWorker.evaluate((failForwards) => {
      const send = chrome.runtime.sendMessage;
      const getContexts = chrome.runtime.getContexts;
      const s = self.__rltkTest = { getContexts: 0, ping: 0, failForwards };
      self.__rltkTestRestore = () => { chrome.runtime.sendMessage = send; chrome.runtime.getContexts = getContexts; };
      chrome.runtime.getContexts = (...args) => { s.getContexts++; return getContexts.apply(chrome.runtime, args); };
      chrome.runtime.sendMessage = (message, ...rest) => {
        if (message?.action === 'ping') s.ping++;
        if (message?.target === 'offscreen' && message.action === 'generate' && s.failForwards > 0) {
          s.failForwards--;
          return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
        }
        return send.call(chrome.runtime, message, ...rest);
      };
    }, failForwards);
    return () => serviceWorker.evaluate(() => { self.__rltkTestRestore(); return self.__rltkTest; });
  }

  test('checks for the offscreen document once, not on every request', async ({ browserContext, extensionId, serviceWorker }) => {
    const page = await openExtensionPage(browserContext, extensionId);
    expect((await generate(page)).success).toBe(true); // the document exists and was checked
    const restore = await instrument(serviceWorker);
    let counts;
    try {
      for (let i = 0; i < 5; i++) expect(await generate(page)).toEqual({ success: true, data: ['книги'] });
    } finally {
      counts = await restore();
    }
    expect(counts.getContexts).toBe(0);
    expect(counts.ping).toBe(0);
  });

  test('a request the offscreen document cannot receive is retried after checking again', async ({ browserContext, extensionId, serviceWorker }) => {
    const page = await openExtensionPage(browserContext, extensionId);
    expect((await generate(page)).success).toBe(true);
    const restore = await instrument(serviceWorker, 1);
    let counts;
    try {
      expect(await generate(page)).toEqual({ success: true, data: ['книги'] });
    } finally {
      counts = await restore();
    }
    expect(counts.failForwards).toBe(0); // the failure happened
    expect(counts.getContexts).toBe(1); // then it checked again
  });
});

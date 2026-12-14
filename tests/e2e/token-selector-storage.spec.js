// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// The token selector (utils/tokenSelector.js) keeps the density setting in
// extension storage only: it never writes the host page's localStorage, and it
// works on pages where localStorage throws.
const fs = require('fs');
const path = require('path');
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { openFixture, openSidePanel, startActivity, waitForActivitySettled } = require('./test-helpers');

const KEY = 'rltk_token_selector_minDistance';

test.describe('Token selector storage', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => chrome.storage.local.clear());
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  async function runNounsMc({ page, browserContext, extensionId }, testInfo) {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
    await startActivity(sidePanelPage, 'nouns', 'mc');
    await waitForActivitySettled(page, sidePanelPage, { spanSelector: '.ʁ-noun-mc' });
  }

  test('does not write the page\'s localStorage', async ({ page, browserContext, extensionId }, testInfo) => {
    await runNounsMc({ page, browserContext, extensionId }, testInfo);
    expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBeNull();
  });

  test('works on a page whose localStorage throws', async ({ page, browserContext, extensionId }, testInfo) => {
    // A sandboxed page has an opaque origin, so localStorage throws
    // SecurityError in every world, the content scripts' included.
    const html = fs.readFileSync(path.join(__dirname, '../../docs/tests/fixtures/nouns.html'));
    await page.route('**/tests/fixtures/nouns.html', (route) => route.fulfill({
      body: html,
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': 'sandbox allow-scripts' },
    }));
    await runNounsMc({ page, browserContext, extensionId }, testInfo);
  });
});

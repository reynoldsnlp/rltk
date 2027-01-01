// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { openFixture, openSidePanel, waitForReadingTutorSettled } = require('./test-helpers');

test.describe('Reading Tutor token click', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('switches to Translations and tables from any other sub-tab', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'comprehensive-pos.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);

    const translationsButton = sidePanelPage.locator('.sub-tab-button[data-subtab="translations-and-tables"]');
    // Match on English glosses: the Russian forms are shown with stress marks.
    const results = sidePanelPage.locator('#reading-tutor-results');
    const book = page.locator('#noun-book .ʁ-reading-tutor').first();
    const big = page.locator('#adj-big .ʁ-reading-tutor').first();

    // From Vocabulary (the default sub-tab).
    await expect(sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]')).toHaveClass(/active/);
    await book.click();
    await expect(translationsButton).toHaveClass(/active/);
    await expect(sidePanelPage.locator('#translations-and-tables-subtab')).toBeVisible();
    await expect(results).toContainText('book, volume', { timeout: 20000 });

    // From Grammar highlighter: the new word is shown and highlighted, not the
    // previously selected one restored over it.
    await sidePanelPage.click('.sub-tab-button[data-subtab="grammar-highlighter"]');
    await big.click();
    await expect(translationsButton).toHaveClass(/active/);
    await expect(results).toContainText('big, large', { timeout: 20000 });
    await expect(results).not.toContainText('book, volume');
    await expect(big).toHaveClass(/ʁ-highlighted/);
    await expect(book).not.toHaveClass(/ʁ-highlighted/);
  });

  test('a word clicked while switching to Grammar highlighter stays highlighted', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'comprehensive-pos.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);
    const results = sidePanelPage.locator('#reading-tutor-results');
    const book = page.locator('#noun-book .ʁ-reading-tutor').first();
    const big = page.locator('#adj-big .ʁ-reading-tutor').first();
    await book.click();
    await expect(results).toContainText('book, volume', { timeout: 20000 });

    // Hold the Grammar highlighter switch at its status request, before it
    // sends its clear, and record the clears it sends to the page.
    await sidePanelPage.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      window.__held = false;
      window.__release = release;
      chrome.runtime.sendMessage = (message, ...rest) => {
        const response = send(message, ...rest);
        if (window.__held || message?.action !== 'get_reading_tutor_status') return response;
        window.__held = true;
        return response.then(value => gate.then(() => value));
      };
      const sendToTab = chrome.tabs.sendMessage.bind(chrome.tabs);
      window.__clears = [];
      chrome.tabs.sendMessage = (id, message, ...rest) => {
        const response = sendToTab(id, message, ...rest);
        if (message?.action === 'clear_reading_tutor_selection') window.__clears.push(response);
        return response;
      };
    });
    await sidePanelPage.click('.sub-tab-button[data-subtab="grammar-highlighter"]');
    await sidePanelPage.waitForFunction(() => window.__held);

    // Click a word while the switch is held, then let it finish: its clear
    // reaches the page after the click.
    await big.click();
    await expect(results).toContainText('big, large', { timeout: 20000 });
    await sidePanelPage.evaluate(() => window.__release());
    await sidePanelPage.waitForFunction(() => window.__clears.length > 0);
    await sidePanelPage.evaluate(() => Promise.all(window.__clears));
    await expect(big).toHaveClass(/ʁ-highlighted/);
    await expect(book).not.toHaveClass(/ʁ-highlighted/);
  });

  test('a newer word click supersedes a slower earlier one', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'comprehensive-pos.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);
    await sidePanelPage.click('.sub-tab-button[data-subtab="translations-and-tables"]');
    const results = sidePanelPage.locator('#reading-tutor-results');

    // Hold the stressed-lemma lookups of the first word until the test releases them.
    await sidePanelPage.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      window.__hold = true;
      window.__held = [];
      window.__release = async () => {
        await Promise.all(window.__held);
        release();
        // The held word's rendering continues in promise jobs only; let it run.
        await new Promise(resolve => setTimeout(resolve, 0));
      };
      chrome.runtime.sendMessage = (message, ...rest) => {
        const response = send(message, ...rest);
        if (!window.__hold || message?.action !== 'generate' || !message.useStress) return response;
        window.__held.push(response);
        return response.then(value => gate.then(() => value));
      };
    });

    await page.locator('#noun-book .ʁ-reading-tutor').first().click();
    await sidePanelPage.waitForFunction(() => window.__held.length > 0);
    await sidePanelPage.evaluate(() => { window.__hold = false; });
    await page.locator('#adj-big .ʁ-reading-tutor').first().click();
    await expect(results).toContainText('big, large', { timeout: 20000 });

    await sidePanelPage.evaluate(() => window.__release());
    expect(await results.locator('.word-analysis').count()).toBe(1);
    await expect(results).not.toContainText('book, volume');
  });
});

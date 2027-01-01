// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { openFixture, openSidePanel, waitForReadingTutorSettled, startActivity, waitForActivitySettled } = require('./test-helpers');

test.describe('Dev mode option', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('options toggle shows dev-only side panel features live', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);

    // Assert the label's own display: whether its sub-tab is showing is irrelevant here.
    const labelDisplay = () => sidePanelPage.locator('label:has(#highlight-ambiguity)')
      .evaluate(el => getComputedStyle(el).display);
    expect(await labelDisplay()).toBe('none');

    const optionsPage = await browserContext.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/rltk/options/options.html`);
    const devMode = optionsPage.locator('#dev-mode');
    await expect(devMode).not.toBeChecked();

    await devMode.check();
    await expect.poll(() => serviceWorker.evaluate(() => new Promise(resolve =>
      chrome.storage.local.get(['rltk_dev_mode'], res => resolve(res.rltk_dev_mode))))).toBe(true);
    await expect.poll(labelDisplay).toBe('block');

    // Reloaded options page reflects the saved value.
    await optionsPage.reload();
    await expect(optionsPage.locator('#dev-mode')).toBeChecked();

    await optionsPage.locator('#dev-mode').uncheck();
    await expect.poll(labelDisplay).toBe('none');
  });

  test('side panel Options link opens the options page', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });

    // options_ui (not open_in_tab) opens in a dialog on the chrome://extensions page.
    const optionsPage = browserContext.waitForEvent('page');
    await sidePanelPage.locator('#rltk-options-link').click();
    expect((await optionsPage).url()).toBe(`chrome://extensions/?options=${extensionId}`);
  });

  test('highlights tokens with more than one reading', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.set({ rltk_dev_mode: true }, resolve)));
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);

    // The class marks exactly the tokens CG left with >1 reading.
    const marks = await page.$$eval('.ʁ-reading-tutor', spans => spans.map(s => ({
      ambiguous: s.classList.contains('rltk-ambiguous'),
      readings: JSON.parse(s.getAttribute('data-readings') || '[]').length
    })));
    expect(marks.some(m => m.ambiguous)).toBe(true);
    for (const m of marks) expect(m.ambiguous).toBe(m.readings > 1);

    const styleText = () => page.evaluate(() =>
      document.getElementById('rltk-grammar-highlighter-styles')?.textContent || '');

    // The toggle lives in the reading tutor header, so it works on every sub-tab.
    await sidePanelPage.locator('#highlight-ambiguity').check();
    await expect.poll(styleText).toContain('.rltk-ambiguous');
    const decoration = await page.locator('.rltk-ambiguous').first().evaluate(el => {
      const style = getComputedStyle(el);
      return { line: style.textDecorationLine, style: style.textDecorationStyle, outline: style.outlineStyle };
    });
    expect(decoration).toEqual({ line: 'underline', style: 'dotted', outline: 'none' });

    for (const subtab of ['translations-and-tables', 'grammar-highlighter', 'vocabulary']) {
      await sidePanelPage.click(`.sub-tab-button[data-subtab="${subtab}"]`);
      await expect(sidePanelPage.locator('#highlight-ambiguity')).toBeVisible();
      await expect.poll(styleText).toContain('.rltk-ambiguous');
    }

    await sidePanelPage.locator('#highlight-ambiguity').uncheck();
    await expect.poll(styleText).not.toContain('.rltk-ambiguous');
  });

  test('ambiguity info button explains low-confidence words', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await sidePanelPage.click('.sub-tab-button[data-subtab="grammar-highlighter"]');

    await expect(sidePanelPage.locator('label:has(#ignore-ambiguity)')).toHaveText('Exclude ambiguous/low-confidence words');
    const modal = sidePanelPage.locator('#ambiguity-info-modal');
    await expect(modal).toBeHidden();
    await sidePanelPage.locator('#ambiguity-info').click();
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('constraint grammar');
    await sidePanelPage.locator('#ambiguity-info-close').click();
    await expect(modal).toBeHidden();
    await expect(sidePanelPage.locator('#ignore-ambiguity')).not.toBeChecked();
  });

  // Activity spans, like Reading Tutor ones, carry their readings only in dev mode.
  for (const dev of [false, true]) {
    test(`activity spans carry readings only in dev mode (dev: ${dev})`, async ({ page, browserContext, extensionId }, testInfo) => {
      for (const [fixture, topic, activity, selector] of [
        ['nouns.html', 'nouns', 'color', '.ʁ-noun'],
        ['roots.html', 'roots', 'color', '.ʁ-root-word'],
        ['roots.html', 'roots', 'mc', '.ʁ-root-mc'],
      ]) {
        const { tabId } = await openFixture(page, browserContext, testInfo, fixture);
        const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false, dev });
        await startActivity(sidePanelPage, topic, activity);
        await waitForActivitySettled(page, sidePanelPage, { spanSelector: selector });
        const withReadings = await page.$$eval(selector, els => els.filter(el => el.hasAttribute('data-readings')).length);
        expect(withReadings > 0, `${topic} ${activity}`).toBe(dev);
        await sidePanelPage.close();
      }
    });
  }
});

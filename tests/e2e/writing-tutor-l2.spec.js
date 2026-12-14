// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Verifies the Writing tutor works end-to-end. This is the only flow that uses
// the L2 analyser, which is loaded on demand (ensureL2Analyser) rather than with
// the primary model batch — so this test also guards that lazy-load path.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { waitForFixtureTabId, openSidePanel } = require('./test-helpers');

test.describe('Writing Tutor (L2)', () => {
  test.setTimeout(60000);

  test.beforeEach(async ({ serviceWorker }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('analyzes pasted text via the on-demand L2 model', async ({ page, browserContext, extensionId }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/nouns.html`;
    await page.goto(fixtureUrl);
    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);
    expect(tabId).not.toBeNull();

    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);

    await sidePanelPage.click('.tab-button[data-tab="writing"]');
    await sidePanelPage.fill('#writing-input', 'Я читаю книгу.');
    await sidePanelPage.click('#writing-analyze-button');

    // Analysis must finish (this requires the L2 analyser to have loaded on demand).
    await expect(sidePanelPage.locator('#writing-container')).toBeVisible({ timeout: 40000 });
    await sidePanelPage.waitForFunction(() => {
      const r = document.getElementById('writing-results');
      return r && r.textContent.trim().length > 0;
    }, { timeout: 40000 });

    // The rendered tokens should reflect the input, and there must be no failure message.
    const results = sidePanelPage.locator('#writing-results');
    await expect(results).toContainText('книгу');
    await expect(results.locator('.error')).toHaveCount(0);
  });

  test('loads the bundled explanation for an L2 error tag', async ({ page, browserContext, extensionId }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/nouns.html`;
    await page.goto(fixtureUrl);
    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);

    // Explanations must come from the extension package, never the network.
    const remoteRequests = [];
    sidePanelPage.on('request', req => {
      if (req.url().includes('rus_grammar_explanations')) remoteRequests.push(req.url());
    });

    await sidePanelPage.click('.tab-button[data-tab="writing"]');
    await sidePanelPage.fill('#writing-input', 'Я вижу сабаку.');
    await sidePanelPage.click('#writing-analyze-button');

    const errToken = sidePanelPage.locator('#writing-results .err').first();
    await expect(errToken).toBeVisible({ timeout: 40000 });
    await errToken.click();

    const tag = sidePanelPage.locator('#writing-details .L2_err_tag').first();
    await tag.click();

    const explanation = sidePanelPage.locator('#explanation-content');
    await expect(explanation).not.toContainText('Loading explanation');
    await expect(explanation).not.toContainText('not available');
    await expect(explanation).not.toContainText('Error loading');
    expect((await explanation.textContent()).trim().length).toBeGreaterThan(50);
    expect(remoteRequests).toEqual([]);
  });

  test('shows analyzed text and error details literally, not as HTML', async ({ page, browserContext, extensionId }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/nouns.html`;
    await page.goto(fixtureUrl);
    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);

    // Return a fixed analysis whose tokens and error details contain markup.
    await sidePanelPage.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message, ...rest) => (message?.action === 'analyze_l2'
        ? Promise.resolve({
          success: true,
          data: [
            { text: '<b>x</b>', isError: true, errorData: [{ lemma: '<i>y</i>', L2_error_tags: ['a2o', 'NoSS'], corrected: '<u>z</u>' }] },
            { text: '<b>w</b>', isError: false }
          ]
        })
        : send(message, ...rest));
    });

    await sidePanelPage.click('.tab-button[data-tab="writing"]');
    await sidePanelPage.fill('#writing-input', '<b>x</b> <b>w</b>');
    await sidePanelPage.click('#writing-analyze-button');

    const results = sidePanelPage.locator('#writing-results');
    await expect(results).toHaveText('<b>x</b> <b>w</b>');
    await expect(results.locator('b')).toHaveCount(0);

    await results.locator('.err').click();
    const details = sidePanelPage.locator('#writing-details');
    await expect(details).toContainText('<b>x</b>');
    await expect(details).toContainText('<i>y</i>');
    await expect(details).toContainText('<u>z</u>');
    await expect(details.locator('b, i:not(.fas), u')).toHaveCount(0);
  });
});

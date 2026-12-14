// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { waitForReadingTutorSettled, openFixture, openSidePanel, startActivity } = require('./test-helpers');


test.describe('Token selector respects layout heuristics and selection override', () => {
  test.setTimeout(20000);

  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  // Open a fixture, open the side panel, and run Nouns → MC on every eligible noun.
  async function runNounsMc({ page, browserContext, extensionId, testInfo, fixture, prepare }) {
    const { tabId } = await openFixture(page, browserContext, testInfo, fixture);
    await page.bringToFront();
    if (prepare) await prepare();
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
    const runBefore = await page.evaluate(() => Number(document.documentElement.dataset.rltkBatchRun || 0));
    await startActivity(sidePanelPage, 'nouns', 'mc');
    return { sidePanelPage, runBefore };
  }

  const count = (page, selector) => page.locator(selector).count();

  test('skips header/footer/nav unless user selection overrides', async ({ page, browserContext, extensionId }, testInfo) => {
    const { sidePanelPage } = await runNounsMc({ page, browserContext, extensionId, testInfo, fixture: 'selection-targeting.html' });

    await page.waitForFunction(() => document.querySelectorAll('.ʁ-noun-mc').length > 0, { timeout: 8000 });
    expect(await count(page, 'header .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'nav .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'footer .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'main .ʁ-noun-mc')).toBeGreaterThan(0);

    // Restore to clear previous spans
    await sidePanelPage.click('#restore-button');
    await page.waitForFunction(() => document.querySelectorAll('.ʁ').length === 0, { timeout: 8000 });

    // Select only the header content
    await page.$eval('header', (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });

    // Wait for side panel to reflect selection state
    await expect(sidePanelPage.locator('#enhance-button')).toHaveText('Enhance selected text');
    await sidePanelPage.click('#enhance-button');

    await page.waitForFunction(() => document.querySelectorAll('header .ʁ-noun-mc').length > 0, { timeout: 8000 });
    expect(await count(page, 'header .ʁ-noun-mc')).toBeGreaterThan(0);
    expect(await count(page, 'nav .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'footer .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'main .ʁ-noun-mc')).toBe(0);
  });

  test('falls back outside main/article when main/article yields almost nothing', async ({ page, browserContext, extensionId }, testInfo) => {
    await runNounsMc({ page, browserContext, extensionId, testInfo, fixture: 'selection-targeting-fallback.html' });

    // The fallback should allow highlighting in #post-content despite <main> existing.
    await page.waitForFunction(() => document.querySelectorAll('#post-content .ʁ-noun-mc').length > 0, { timeout: 8000 });
    expect(await count(page, 'header .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'nav .ʁ-noun-mc')).toBe(0);
    expect(await count(page, 'footer .ʁ-noun-mc')).toBe(0);
  });

  test('chrome-like class names and non-Russian text do not misdirect targeting', async ({ page, browserContext, extensionId }, testInfo) => {
    await runNounsMc({ page, browserContext, extensionId, testInfo, fixture: 'selection-targeting-chrome-classes.html' });

    // <main class="with-sidebar"> inside <div class="nav-content"> is content
    // (biblegateway.com), as is a "headerless" wrapper inside it.
    await page.waitForFunction(() => document.querySelectorAll('main .ʁ-noun-mc').length > 0, { timeout: 8000 });
    expect(await count(page, 'nav .ʁ-noun-mc')).toBe(0);
    expect(await count(page, '.breadcrumbNav .ʁ-noun-mc')).toBe(0);
    // <main> holds most of the Russian text; the English block must not tip the
    // ratio into the whole-page fallback.
    expect(await count(page, '#related .ʁ-noun-mc')).toBe(0);
  });

  test('long (batched) pages apply the same activity filter', async ({ page, browserContext, extensionId }, testInfo) => {
    test.setTimeout(120000);
    const { runBefore } = await runNounsMc({
      page, browserContext, extensionId, testInfo,
      fixture: 'selection-targeting-chrome-classes.html',
      // Push the page past the 10K-character batching threshold.
      prepare: async () => {
        await page.$eval('main .passage-text', (el) => {
          el.innerHTML = el.querySelector('p').outerHTML.repeat(200);
        });
        expect(await page.evaluate(() => document.body.textContent.length)).toBeGreaterThan(12000);
      }
    });

    // Batch progress attributes are only set on the batched path. Wait for a
    // run newer than any started before the activity (e.g. the Reading Tutor
    // run from opening the side panel) to complete, with noun spans present.
    let snapshot;
    await expect.poll(async () => {
      snapshot = await page.evaluate(() => ({
        run: Number(document.documentElement.dataset.rltkBatchRun || 0),
        completed: document.documentElement.dataset.rltkBatchCompleted === 'true',
        total: Number(document.documentElement.dataset.rltkBatchTotal || 0),
        main: document.querySelectorAll('main .ʁ-noun-mc').length,
        nav: document.querySelectorAll('nav .ʁ-noun-mc').length,
        related: document.querySelectorAll('#related .ʁ-noun-mc').length,
        breadcrumb: document.querySelectorAll('.breadcrumbNav .ʁ-noun-mc').length
      }));
      return snapshot.run > runBefore && snapshot.completed && snapshot.main > 0;
    }, { timeout: 100000 }).toBe(true);
    expect(snapshot.total).toBeGreaterThan(1);
    expect(snapshot.nav).toBe(0);
    expect(snapshot.related).toBe(0);
    expect(snapshot.breadcrumb).toBe(0);
  });

  // Reading Tutor intentionally processes the ENTIRE page (including header/nav/footer)
  // so users can click on any word to see translations and grammar tables.
  // This is different from Reading Activities which focus on main content.
  test('reading tutor annotates across the full page when main/article is insufficient', async ({ page, browserContext, extensionId }, testInfo) => {
    // Unlike the other cases in this block, this fixture forces whole-page
    // annotation, which is far slower — raise past the block's 20s cap to the
    // suite's documented 60s cold-WASM floor (see README).
    test.setTimeout(60000);
    const { tabId } = await openFixture(page, browserContext, testInfo, 'selection-targeting-fallback.html');
    await page.bringToFront();
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);

    await sidePanelPage.click('.tab-button[data-tab="reading-tutor"]');

    // Wait for the reading tutor to finish analyzing the whole page before
    // counting spans per region, instead of a fixed delay.
    await waitForReadingTutorSettled(page, sidePanelPage);

    await page.waitForFunction(() => document.querySelectorAll('#post-content .ʁ-reading-tutor').length > 0, { timeout: 8000 });

    expect(await count(page, 'header .ʁ-reading-tutor')).toBeGreaterThan(0);
    expect(await count(page, 'nav .ʁ-reading-tutor')).toBeGreaterThan(0);
    expect(await count(page, 'footer .ʁ-reading-tutor')).toBeGreaterThan(0);
    expect(await count(page, '#post-content .ʁ-reading-tutor')).toBeGreaterThan(0);
  });
});

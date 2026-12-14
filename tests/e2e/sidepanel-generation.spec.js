// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { openFixture, openSidePanel, waitForReadingTutorSettled } = require('./test-helpers');

// Show a synthetic cohort in the Translations & tables sub-tab.
async function selectCohort(serviceWorker, cohort) {
  await serviceWorker.evaluate((message) => chrome.runtime.sendMessage(message), {
    action: 'reading_tutor_selection', text: cohort.w, cohort, index: 0
  });
}

test.describe('Side panel generation', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('background forwards the generate mode to the offscreen document', async ({ browserContext, extensionId }) => {
    const panel = await browserContext.newPage();
    await panel.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html`);
    const results = await panel.evaluate(async () => {
      const gen = async (extra) => (await chrome.runtime.sendMessage({
        action: 'generate', input: 'книга+N+Fem+Inan+Sg+Nom', ...extra
      })).data[0];
      return {
        stress: await gen({ mode: 'stress' }),
        legacyUseStress: await gen({ useStress: true }),
        plain: await gen({}),
      };
    });
    expect(results).toEqual({ stress: 'кни́га', legacyUseStress: 'кни́га', plain: 'книга' });
  });

  test('lemmas are sorted by frequency', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);
    // The vocabulary table renders only after the frequency dictionary has loaded.
    await expect(sidePanelPage.locator('#vocabulary-table tbody tr').first()).toBeVisible({ timeout: 20000 });
    await sidePanelPage.click('.sub-tab-button[data-subtab="translations-and-tables"]');

    // Rarer lemma first: сталь (steel) vs. far more frequent стать (become).
    await selectCohort(serviceWorker, {
      w: 'стали',
      rs: [
        { l: 'сталь', ts: ['N', 'Fem', 'Inan', 'Sg', 'Gen'] },
        { l: 'стать', ts: ['V', 'Perf', 'IV', 'Pst', 'MFN', 'Pl'] }
      ]
    });
    const groups = sidePanelPage.locator('.lemma-group');
    await expect(groups).toHaveCount(2, { timeout: 20000 });
    const first = (await groups.first().innerText()).replace(/́/g, '');
    expect(first).toContain('стать');
  });

  test('adjective paradigm omits Short and Comparative rows only when generation fails', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    test.setTimeout(90000);
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);
    await sidePanelPage.click('.sub-tab-button[data-subtab="translations-and-tables"]');

    // A single lemma group auto-expands its paradigm; read the row labels once
    // this lemma's table has rendered (atomically, inside the poll).
    const paradigmRows = async (lemma) => {
      await selectCohort(serviceWorker, { w: lemma, rs: [{ l: lemma, ts: ['A', 'Msc', 'AnIn', 'Sg', 'Nom'] }] });
      let rows = null;
      await expect.poll(() => sidePanelPage.evaluate((expected) => {
        const groups = document.querySelectorAll('.lemma-group');
        const table = groups[0] && groups[0].querySelector('.paradigm-table');
        if (groups.length !== 1 || !table) return false;
        if (!groups[0].textContent.replace(/\u0301/g, '').includes(expected)) return false;
        return Array.from(table.querySelectorAll('tbody tr td:first-child'), td => td.textContent.trim());
      }, lemma).then(r => (rows = r)), { timeout: 60000 }).toBeTruthy();
      return rows;
    };

    expect(await paradigmRows('новый')).toEqual(expect.arrayContaining(['Short', 'Comparative']));

    // A lemma the generator doesn't know: every form fails (em dash).
    const unknownRows = await paradigmRows('фывапрый');
    expect(unknownRows).not.toContain('Short');
    expect(unknownRows).not.toContain('Comparative');
  });

  test('pronoun paradigms label the prepositional case "Prep", like other tables', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    test.setTimeout(90000);
    const { tabId } = await openFixture(page, browserContext, testInfo, 'nouns.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);
    await sidePanelPage.click('.sub-tab-button[data-subtab="translations-and-tables"]');

    // A single lemma group auto-expands its paradigm. Read this lemma's table
    // atomically, inside the poll (a noun table has the same row labels).
    await selectCohort(serviceWorker, { w: 'я', rs: [{ l: 'я', ts: ['Pron', 'Pers', 'Sg1', 'Nom'] }] });
    let snapshot = null;
    await expect.poll(() => sidePanelPage.evaluate(() => {
      const groups = document.querySelectorAll('.lemma-group');
      const table = groups[0] && groups[0].querySelector('.paradigm-table');
      if (groups.length !== 1 || !table) return false;
      const lemma = groups[0].querySelector('h4 span');
      if (!lemma || lemma.textContent.replace(/\u0301/g, '').trim() !== 'я') return false;
      return {
        rows: Array.from(table.querySelectorAll('tbody tr td:first-child'), td => td.textContent.trim()),
        prepTooltips: Array.from(groups[0].querySelectorAll('.case-tooltip')).filter(el => el.textContent.includes('Prep')).length
      };
    }).then(r => (snapshot = r)), { timeout: 60000 }).toBeTruthy();
    expect(snapshot.rows).toEqual(['Nom', 'Acc', 'Gen', 'Prep', 'Dat', 'Inst']);
    expect(snapshot.prepTooltips).toBe(1);
  });
});

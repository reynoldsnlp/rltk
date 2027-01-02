// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Stress marks in a font that can't place them (#128), and the Reading Tutor
// font menu (#83). The fixture's two paragraphs have the same text in two
// subsets of one font: one with the combining marks, one without, so the check
// gives the same result on every platform.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { openFixture, openSidePanel, startActivity, waitForReadingTutorSettled } = require('./test-helpers');

const FALLBACK = 'var(--rltk-mark-font)';

test.describe('Stress mark font', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  async function open(page, browserContext, extensionId, testInfo, options) {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'mark-font.html');
    await page.evaluate(() => document.fonts.ready);
    return openSidePanel(browserContext, extensionId, tabId, options);
  }

  test('Reading Tutor shows stressed words in a fallback font only where the page font cannot place the mark', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await open(page, browserContext, extensionId, testInfo);
    await waitForReadingTutorSettled(page, sidePanelPage);

    // Mark stress is the default. Snapshot both paragraphs in one poll.
    const fonts = id => Array.from(document.querySelectorAll(`#${id} .ʁ-reading-tutor`))
      .filter(s => s.textContent.includes('́'))
      .map(s => s.style.fontFamily);
    let snapshot;
    await expect.poll(async () => {
      snapshot = await page.evaluate(`({ marks: (${fonts})('marks'), noMarks: (${fonts})('no-marks') })`);
      return snapshot.marks.length >= 3 && snapshot.noMarks.length >= 3;
    }, { timeout: 30000 }).toBe(true);
    expect(snapshot.marks.every(f => f === '')).toBe(true);
    expect(snapshot.noMarks.every(f => f === FALLBACK)).toBe(true);

    // Without stress the words are back in the page's font.
    await sidePanelPage.selectOption('#reading-tutor-stress', 'none');
    await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('.ʁ-reading-tutor'))
      .filter(s => s.textContent.includes('́') || s.style.fontFamily).length)).toBe(0);
  });

  test('the Reading Tutor font menu puts the words in Shinel, which places the marks itself (#83)', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await open(page, browserContext, extensionId, testInfo);
    await waitForReadingTutorSettled(page, sidePanelPage);
    const state = () => page.evaluate(() => ({
      font: getComputedStyle(document.getElementById('no-marks')).fontFamily,
      body: getComputedStyle(document.body).fontFamily,
      stressed: Array.from(document.querySelectorAll('#no-marks .ʁ-reading-tutor'))
        .filter(s => s.textContent.includes('́')).map(s => s.style.fontFamily),
    }));
    await expect.poll(async () => (await state()).stressed.length, { timeout: 30000 }).toBeGreaterThanOrEqual(3);
    const before = await state();

    await sidePanelPage.selectOption('#reading-tutor-font', 'shinel');
    await expect.poll(async () => {
      const s = await state();
      return s.font.startsWith('Shinel') && s.stressed.every(f => f === '');
    }).toBe(true);
    expect((await state()).body).toBe(before.body); // text without words keeps its font
    expect(await page.evaluate(() => document.fonts.check('20px Shinel', 'а́'))).toBe(true);
    // Latin letters come from another font, even the few Shinel has.
    expect(await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      const width = font => { ctx.font = font; return ctx.measureText('is').width; };
      return width('40px Shinel, monospace') === width('40px monospace');
    })).toBe(true);

    // Hovering a word shows it in an ordinary font.
    const word = page.locator('#no-marks .ʁ-reading-tutor').filter({ hasText: '́' }).first();
    const tip = page.locator('.ʁ-font-tip');
    await word.hover();
    await expect(tip).toHaveText(await word.textContent());
    expect(await tip.evaluate(el => getComputedStyle(el).fontFamily)).toContain('Arial');
    await page.mouse.move(0, 0);
    await expect(tip).not.toBeAttached();

    await sidePanelPage.selectOption('#reading-tutor-font', 'orig');
    await expect.poll(state).toEqual(before);
  });

  test('multiple-choice menus use the mark font, and a right answer falls back like page text', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await open(page, browserContext, extensionId, testInfo, { waitForReadingTutor: false });
    await startActivity(sidePanelPage, 'word-stress', 'mc');

    const select = page.locator('#no-marks .ʁ-stress-mc select').first();
    await expect(select).toBeAttached({ timeout: 30000 });
    const style = await select.evaluate(el => {
      const s = getComputedStyle(el);
      return { font: s.fontFamily, appearance: s.appearance };
    });
    expect(style.font).toContain('Arial');
    expect(style.appearance).toBe('base-select');

    // Answer one item in each paragraph.
    for (const id of ['marks', 'no-marks']) {
      const item = page.locator(`#${id} .ʁ-stress-mc`).first();
      await expect(item.locator('option[data-is-correct="true"]')).toBeAttached({ timeout: 30000 });
      const value = await item.locator('option[data-is-correct="true"]').getAttribute('value');
      await item.locator('select').selectOption(value);
    }
    const answered = id => page.locator(`#${id} .ʁ-correct`).first();
    await expect(answered('marks')).toContainText('́');
    await expect(answered('no-marks')).toContainText('́');
    expect(await answered('marks').evaluate(el => el.style.fontFamily)).toBe('');
    expect(await answered('no-marks').evaluate(el => el.style.fontFamily)).toBe(FALLBACK);
  });
});

// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { startFixtureActivity, mcOptions, waitForActivitySettled } = require('./test-helpers');

test.describe('Multiple-choice and cloze items', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  // Start an activity on the fixture. Cloze items render synchronously, so
  // waiting for settle means every blank is in place.
  async function start(fixtures, topic, activity, spanSelector) {
    const sidePanelPage = await startFixtureActivity(fixtures, 'mc-cloze.html', topic, activity);
    await waitForActivitySettled(fixtures.page, sidePanelPage, { spanSelector });
  }

  // Type an answer into the noun cloze blank in #id and press Enter. A
  // correct answer replaces the blank with the original word.
  async function answerNoun(page, id, text) {
    const input = page.locator(`#${id} .ʁ-noun-cloze input`);
    await input.fill(text);
    await input.press('Enter');
  }

  async function expectAccepted(page, id, word) {
    await expect(page.locator(`#${id} input`)).toHaveCount(0);
    await expect(page.locator(`#${id} .ʁ-correct`)).toHaveText(word);
  }

  test('cloze accepts answers that differ only in ё/е', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'nouns', 'cloze', '.ʁ-noun-cloze');
    await answerNoun(page, 'yo', 'елку');
    await answerNoun(page, 'ye', 'ёлка');
    await expectAccepted(page, 'yo', 'ёлку');
    await expectAccepted(page, 'ye', 'елка');
  });

  test('cloze accepts an unstressed answer for a stressed word', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'nouns', 'cloze', '.ʁ-noun-cloze');
    await answerNoun(page, 'stressed', 'Молоко');
    await expectAccepted(page, 'stressed', 'молоко́');
  });

  test('cloze rejects a wrong answer, and a right one moves to the next blank', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'nouns', 'cloze', '.ʁ-noun-cloze');
    const input = page.locator('#plain .ʁ-noun-cloze input');
    await input.fill('дома');
    await expect(input).toHaveAttribute('data-state', 'incorrect');

    // Enter on a wrong answer shows the right one (snapshot taken at once,
    // inside the 1.5 s reveal), then gives the blank back.
    await input.press('Enter');
    expect(await input.evaluate(el => [el.value, el.disabled])).toEqual(['дом', true]);
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('дома');

    await input.fill('дом');
    await expect(input).toHaveAttribute('data-state', 'correct');
    await input.press('Enter');
    await expectAccepted(page, 'plain', 'дом');
    await expect(page.locator('#stressed-verb .ʁ-noun-cloze input')).toBeFocused();
  });

  test('adjective multiple choice marks wrong and right picks', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'adjectives', 'mc', '.ʁ-adjective-mc');
    const { adjective: values } = await mcOptions(page, 'ʁ-adjective-mc', ['adjective']);
    expect(values).toContain('новом');
    expect(new Set(values).size).toBe(values.length);

    const select = page.locator('#adjective .ʁ-adjective-mc select');
    // A wrong pick flashes and resets to the placeholder; the right one is accepted.
    await select.selectOption(values.find(v => v !== 'новом'));
    await expect(select).toHaveValue('');
    await select.selectOption('новом');
    await expectAccepted(page, 'adjective', 'новом');
    await expect(page.locator('#adjective select')).toHaveCount(0);
  });

  test('multiple choice on a stressed text shows no stress marks to give the answer away', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'verbs', 'mc', '.ʁ-verb-mc');
    const { 'stressed-verb': values } = await mcOptions(page, 'ʁ-verb-mc', ['stressed-verb']);
    expect(values.filter(v => v.normalize('NFD').includes('\u0301'))).toEqual([]);
    expect(values).toContain('читаю');

    // The page's stressed token comes back on success.
    await page.locator('#stressed-verb .ʁ-verb-mc select').selectOption('читаю');
    await expectAccepted(page, 'stressed-verb', 'чита́ю');
  });

  test('multiple-choice options keep ё only when the answer and a distractor both have it', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'nouns', 'mc', '.ʁ-noun-mc');
    const { yo, ye } = await mcOptions(page, 'ʁ-noun-mc', ['yo', 'ye']);
    // "ёлку": every case of ёлка has ё, so ё survives.
    expect(yo).toContain('ёлку');
    expect(yo.every(o => o.includes('ё'))).toBe(true);
    // "елка" is written without ё but the generated forms have it, so every
    // option is written with е; otherwise the one without ё would be the answer.
    expect(ye).toContain('елка');
    expect(ye.some(o => o.includes('ё'))).toBe(false);
  });

  test('multiple-choice options match a one-letter capital in title case', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'prepositions', 'mc', '.ʁ-preposition-mc');
    // "В субботу": options are "На", "Для", ..., not "НА", "ДЛЯ".
    const { 'sentence-start': options } = await mcOptions(page, 'ʁ-preposition-mc', ['sentence-start']);
    expect(options).toContain('В');
    expect(options.filter(o => o !== o[0] + o.slice(1).toLowerCase())).toEqual([]);
  });

  test('multiple-choice options copy the case of each part of a proper noun', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'nouns', 'mc', '.ʁ-noun-mc');
    const { proper, hyphenated, 'all-caps': caps } = await mcOptions(page, 'ʁ-noun-mc', ['proper', 'hyphenated', 'all-caps']);
    expect(proper).toContain('Москве');
    expect(proper.filter(o => !o.startsWith('Москв'))).toEqual([]);
    // "Тель-Авив": each part keeps its capital, and the answer appears once.
    expect(hyphenated).toContain('Тель-Авив');
    expect(hyphenated.filter(o => !o.startsWith('Тель-Авив'))).toEqual([]);
    expect(new Set(hyphenated.map(o => o.toLowerCase())).size).toBe(hyphenated.length);
    expect(caps).toContain('НОВОСТИ');
    expect(caps.filter(o => o !== o.toUpperCase())).toEqual([]);
  });

  test('multiple-choice menus name the dictionary form, and hovering one does not underline it', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'nouns', 'mc', '.ʁ-noun-mc');
    await mcOptions(page, 'ʁ-noun-mc', ['proper']);
    const item = page.locator('#proper .ʁ-noun-mc');
    await expect(item.locator('option').first()).toHaveText('? (Москва)');
    await item.hover();
    expect(await item.evaluate(el => getComputedStyle(el).boxShadow)).toBe('none');
  });

  test('adjective cloze prompts with the lemma and accepts the right form', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'adjectives', 'cloze', '.ʁ-adjective-cloze');
    const item = page.locator('#adjective .ʁ-adjective-cloze');
    await expect(item).toContainText('(новый)');
    await item.locator('input').fill('новом');
    await item.locator('input').press('Enter');
    await expectAccepted(page, 'adjective', 'новом');
  });

  // #131: using an item inside a link must not follow the link.
  for (const [activity, selector] of [['mc', '#linked select'], ['cloze', '#linked input']]) {
    test(`clicking a ${activity} item inside a link does not follow the link`, async ({ page, browserContext, extensionId }, testInfo) => {
      await start({ page, browserContext, extensionId, testInfo }, 'nouns', activity, `.ʁ-noun-${activity}`);
      await page.locator(selector).click();
      expect(await page.evaluate(() => location.hash)).toBe('');
    });
  }
});

// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { startFixtureActivity, mcOptions } = require('./test-helpers');

test.describe('Verb activities', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  const start = (fixtures, topic, activity) => startFixtureActivity(fixtures, 'verbs.html', topic, activity);

  test('verb MC offers the other persons, or past-tense genders, of the same verb', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'verbs', 'mc');
    expect(await mcOptions(page, 'ʁ-verb-mc', ['present', 'past'])).toEqual({
      present: ['читаем', 'читает', 'читаете', 'читаешь', 'читаю', 'читают'],
      past: ['решал', 'решала', 'решали', 'решало'],
    });
  });

  test('participle MC offers other participles of the same verb, including passives', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'participles', 'mc');
    // Passives need TV, which is swapped in whether CG keeps the TV or the IV reading.
    expect(await mcOptions(page, 'ʁ-participle-mc', ['participle'])).toEqual({
      participle: ['Читавший', 'Читаемый', 'Читающий'],
    });
  });

  test('aspect pairs are found for unstressed analyzer lemmas', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'verb-aspect-pairs', 'mc');
    expect(await mcOptions(page, 'ʁ-aspect-mc', ['perfective', 'past', 'unstressed-key'])).toEqual({
      // The maps key these lemmas as прочита́ть and реша́ть.
      perfective: ['прочитал', 'прочитывал'],
      past: ['решала', 'решила'],
      // нахмурить → хмурить must beat the stressed duplicate нахму́рить → нахму́ривать.
      'unstressed-key': ['нахмурил', 'хмурил'],
    });
  });

  test('verb tense MC offers the same verb in the other tenses', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'verb-tense', 'mc');
    expect(await mcOptions(page, 'ʁ-tense-mc', ['present', 'perfective', 'analytic-future'])).toEqual({
      // Imperfective future is analytic: быть's future + the infinitive.
      present: ['буду читать', 'читал', 'читаю'],
      perfective: ['прочитает', 'прочитал'],
      // On the page, "будем читать": the auxiliary is the item.
      'analytic-future': ['будем', 'были', 'есть'],
    });
    // ...and the infinitive is not.
    await expect(page.locator('#analytic-future .ʁ-tense-mc')).toHaveCount(1);
  });

  test('verb tense cloze shows a lemma prompt and an input', async ({ page, browserContext, extensionId }, testInfo) => {
    await start({ page, browserContext, extensionId, testInfo }, 'verb-tense', 'cloze');
    const item = page.locator('#past .ʁ-tense-cloze');
    await expect(item).toContainText('(решать)', { timeout: 45000 });
    const input = item.locator('input');
    await input.fill('решала');
    await input.press('Enter');
    await expect(page.locator('#past .ʁ-tense-cloze')).toHaveCount(0);
    await expect(page.locator('#past')).toContainText('решала');
  });
});

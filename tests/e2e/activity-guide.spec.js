// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// The "How it works" box under the Reading activities menus
// (sidepanel/activity-guide.js), and the fixes its wording relies on.
const { test, expect } = require('./fixtures');
const { openFixture, openSidePanel, startActivity, waitForActivitySettled } = require('./test-helpers');

async function openActivities({ page, browserContext, extensionId }, testInfo, fixture) {
  const { tabId } = await openFixture(page, browserContext, testInfo, fixture);
  const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
  await sidePanelPage.click('.tab-button[data-tab="reading-activities"]');
  return sidePanelPage;
}

async function choose(sidePanelPage, topic, activity, filter) {
  await sidePanelPage.selectOption('#topic-menu', topic);
  if (filter) await sidePanelPage.selectOption('#filter-menu', filter);
  await sidePanelPage.selectOption('#activity-menu', activity);
  return sidePanelPage.locator('#activity-guide .activity-guide-task').textContent();
}

test.describe('Activity guide', () => {
  test('every topic and activity has instructions', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await openActivities({ page, browserContext, extensionId }, testInfo, 'verbs.html');
    const guide = sidePanelPage.locator('#activity-guide');
    await expect(guide).toBeHidden();

    const topics = await sidePanelPage.$$eval('#topic-menu option', os => os.map(o => o.value).filter(v => v !== 'unselected'));
    const missing = [];
    for (const topic of topics) {
      await sidePanelPage.selectOption('#topic-menu', topic);
      const activities = await sidePanelPage.$$eval('#activity-menu option', os => os.map(o => o.value).filter(v => v !== 'unselected'));
      for (const activity of activities) {
        await sidePanelPage.selectOption('#activity-menu', activity);
        const text = await guide.evaluate(el => el.hidden ? '' : el.querySelector('.activity-guide-task').textContent);
        if (!text || /\{f\}|undefined/.test(text)) missing.push(`${topic}/${activity}: ${text}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('instructions follow the chosen filter', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await openActivities({ page, browserContext, extensionId }, testInfo, 'verbs.html');
    expect(await choose(sidePanelPage, 'nouns', 'click', 'Pl')).toBe('Click every plural noun.');
    expect(await choose(sidePanelPage, 'adjectives', 'color', 'MFN')).toBe('Plural adjectives are highlighted.');
    // Without a tense, every verb counts, so the guide asks for one first.
    expect(await choose(sidePanelPage, 'verb-tense', 'click', 'all')).toContain('Choose a tense under Filter');
    expect(await choose(sidePanelPage, 'verb-tense', 'click', 'Pst')).toBe('Click every past-tense verb.');
  });

  test('the legend shows the colors used on the page', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await openActivities({ page, browserContext, extensionId }, testInfo, 'verbs.html');
    await startActivity(sidePanelPage, 'verb-aspect-pairs', 'color');
    await waitForActivitySettled(page, sidePanelPage, { spanSelector: '.ʁ-aspect' });

    const background = (p, selector) => p.locator(selector).first().evaluate(el => getComputedStyle(el).backgroundColor);
    const legend = {
      perfective: await background(sidePanelPage, '#activity-guide .ʁ-perfective'),
      imperfective: await background(sidePanelPage, '#activity-guide .ʁ-imperfective'),
    };
    expect(legend.perfective).not.toBe(legend.imperfective);
    expect({
      perfective: await background(page, '#perfective .ʁ-perfective'),
      imperfective: await background(page, '#past .ʁ-imperfective'),
    }).toEqual(legend);
  });

  test('an unstressed word has no vowel to click, and a one-vowel word is not a target', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await openActivities({ page, browserContext, extensionId }, testInfo, 'stress.html');
    await startActivity(sidePanelPage, 'word-stress', 'click');
    const obo = page.locator('.ʁ-stress-click', { hasText: /^обо$/ });
    await expect(obo).toHaveClass(/ʁ-inert/);
    await obo.locator('.letter').first().click();
    expect(await obo.locator('.letter').first().evaluate(el => el.style.backgroundColor)).toBe('');
    await expect(page.locator('.ʁ-stress-click', { hasText: /^муку$/ })).toHaveCount(1);
    await expect(page.locator('.ʁ-stress-click', { hasText: /^(за|дом)$/ })).toHaveCount(0);
  });
});

// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Where a page's text is light (a dark background), what RLTK adds gets the
// class ʁ-dark, which switches content.css to its dark palette.
const { test, expect } = require('./fixtures');
const { startFixtureActivity, waitForActivitySettled } = require('./test-helpers');

const lightness = color => {
  const [r, g, b] = color.match(/[\d.]+/g).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test.describe('Dark backgrounds', () => {
  test('highlights on a dark background use the dark palette', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await startFixtureActivity({ page, browserContext, extensionId, testInfo }, 'dark-background.html', 'nouns', 'color');
    await waitForActivitySettled(page, sidePanelPage, { spanSelector: '.ʁ-noun' });

    const light = page.locator('#light .ʁ-noun', { hasText: 'книгу' });
    const dark = page.locator('#dark .ʁ-noun', { hasText: 'книгу' });
    await expect(light).not.toHaveClass(/ʁ-dark/);
    await expect(dark).toHaveClass(/ʁ-dark/);
    const background = l => l.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(await background(dark)).not.toBe(await background(light));
  });

  test('a menu on a dark background has light text, and keeps the dark palette once answered', async ({ page, browserContext, extensionId }, testInfo) => {
    const sidePanelPage = await startFixtureActivity({ page, browserContext, extensionId, testInfo }, 'dark-background.html', 'nouns', 'mc');
    await waitForActivitySettled(page, sidePanelPage, { spanSelector: '.ʁ-noun-mc' });

    const select = page.locator('#dark .ʁ-noun-mc select').first();
    await expect(select.locator('option[data-is-correct="true"]')).toHaveCount(1);
    expect(lightness(await select.evaluate(el => getComputedStyle(el).color))).toBeGreaterThan(128);
    expect(lightness(await page.locator('#light .ʁ-noun-mc select').first().evaluate(el => getComputedStyle(el).color))).toBeLessThan(128);

    await select.selectOption(await select.locator('option[data-is-correct="true"]').getAttribute('value'));
    await expect(page.locator('#dark .ʁ-correct').first()).toHaveClass(/ʁ-dark/);
  });
});

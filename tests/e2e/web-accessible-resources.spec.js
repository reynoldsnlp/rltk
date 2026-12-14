// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// The extension exposes its models (web_accessible_resources) only to the
// companion website, so other sites can't probe them to detect the extension.
// The dev manifest also allows local origins, like this test server's.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');

const MODEL = 'rltk/resources/models/disambiguator.cg3';

function canFetch(page, url) {
  return page.evaluate((u) => fetch(u).then(r => r.ok, () => false), url);
}

test.describe('Web-accessible models', () => {
  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('a local page can load a model; another site cannot', async ({ page, extensionId }, testInfo) => {
    const url = `chrome-extension://${extensionId}/${MODEL}`;

    await page.goto(`${testInfo.project.use.baseURL}/tests/fixtures/nouns.html`);
    expect(await canFetch(page, url)).toBe(true);

    await page.route('https://example.com/', (route) => route.fulfill({ body: '<p>other site</p>', contentType: 'text/html' }));
    await page.goto('https://example.com/');
    expect(await canFetch(page, url)).toBe(false);
  });
});

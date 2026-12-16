// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { waitForFixtureTabId, waitForSidePanelReady, openFixture, openSidePanel } = require('./test-helpers');

test.describe.configure({ timeout: 180000 });

/**
 * Tests for batch processing of long pages.
 * The batch-processing.html fixture contains ~67KB of Russian text,
 * which exceeds the 50KB threshold and triggers multi-batch processing.
 */
test.describe('Batch Processing for Long Pages', () => {
    test.beforeEach(async ({ serviceWorker, browserContext }) => {
        await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
        await closeNonKeepAlivePages(browserContext);
    });

    test.afterEach(async ({ browserContext }) => {
        await closeNonKeepAlivePages(browserContext);
    });

    async function openSidePanelForActivity(browserContext, extensionId, tabId, activityValue) {
        const sidePanelPage = await browserContext.newPage();
        await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}`);
        await waitForSidePanelReady(sidePanelPage, { waitForReadingTutor: false });

        await sidePanelPage.click('.tab-button[data-tab="reading-activities"]');
        await sidePanelPage.selectOption('#topic-menu', 'word-stress');
        await sidePanelPage.waitForFunction(() => {
            const select = document.querySelector('#activity-menu');
            return select && select.options.length > 1;
        }, { timeout: 5000 });
        await sidePanelPage.selectOption('#activity-menu', activityValue);
        await sidePanelPage.click('#enhance-button');
        return sidePanelPage;
    }

    async function seedLongStressContent(pageToSeed, { sections = 120 } = {}) {
        await pageToSeed.evaluate((sectionCount) => {
            const main = document.querySelector('main');
            if (!main) return;
            main.innerHTML = '';
            for (let i = 0; i < sectionCount; i++) {
                const section = document.createElement('section');
                section.id = `section-${i + 1}`;
                section.innerHTML = `
                    <h2>Раздел ${i + 1}</h2>
                    <p>Это мой дом. Я вижу книгу. У нас нет тела. Я плачу за муку.</p>
                    <p>Это мой дом. Я вижу книгу. У нас нет тела. Я плачу за муку.</p>
                `;
                main.appendChild(section);
            }
        }, sections);
    }

    async function waitForBatchProgress(pageToCheck, { timeout = 150000 } = {}) {
        // Capture the full progress snapshot inside the poll. A separate re-read
        // after polling can land on a moment where rltkBatchProcessed was just
        // republished as 0 at the start of a (re)processing cycle, so the value
        // we assert on must be the same atomic read the poll succeeded on.
        let progress = { total: 0, processed: 0, failed: 0, completed: false, lastError: '' };
        await expect
            .poll(async () => {
                progress = await pageToCheck.evaluate(() => ({
                    total: Number(document.documentElement.dataset.rltkBatchTotal || 0),
                    processed: Number(document.documentElement.dataset.rltkBatchProcessed || 0),
                    failed: Number(document.documentElement.dataset.rltkBatchFailed || 0),
                    completed: document.documentElement.dataset.rltkBatchCompleted === 'true',
                    lastError: document.documentElement.dataset.rltkBatchLastError || ''
                }));
                return progress.processed;
            }, { timeout })
            .toBeGreaterThan(0);

        expect(progress.failed).toBe(0);
        return progress;
    }

    test('can load long fixture page', async ({ page }, testInfo) => {
        const baseURL = testInfo.project.use.baseURL;
        const fixtureUrl = `${baseURL}/tests/fixtures/batch-processing.html`;
        await page.goto(fixtureUrl);

        await seedLongStressContent(page);

        // Verify the page has multiple sections
        const sections = page.locator('section');
        const sectionCount = await sections.count();
        expect(sectionCount).toBeGreaterThan(100);

        // Verify it has substantial Russian content
        const mainContent = await page.locator('main').textContent();
        expect(mainContent.length).toBeGreaterThan(20000);
    });

    test('enhances long page without crashing', async ({ page, browserContext, extensionId }, testInfo) => {
        const baseURL = testInfo.project.use.baseURL;
        const fixtureUrl = `${baseURL}/tests/fixtures/batch-processing.html`;
        await page.goto(fixtureUrl);

        await seedLongStressContent(page);

        const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);
        expect(tabId).not.toBeNull();

        // First verify the page content exceeds threshold
        const textLength = await page.evaluate(() => document.body.textContent.length);
        expect(textLength).toBeGreaterThan(20000);

        // This is the main test - ensure batch processing starts and progresses
        const sidePanelPage = await openSidePanelForActivity(browserContext, extensionId, tabId, 'color');

        await waitForBatchProgress(page, { timeout: 150000 });
        // Progress can come from the reading tutor's auto-run before the side panel's
        // Enhance has returned. Wait for Enhance to finish (restore enabled) so teardown
        // doesn't close the tab mid-Enhance, which makes the side panel alert().
        await expect(sidePanelPage.locator('#restore-button')).toBeEnabled({ timeout: 15000 });
    });

    test('splits one huge block of <br>-separated lines into batches', async ({ page, browserContext, extensionId }, testInfo) => {
        const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-mutation.html');
        // ~25 KB in a single block element: over twice the ~10 KB batch size.
        await page.evaluate(() => {
            document.getElementById('target').innerHTML = Array(1250).fill('Это тестовый текст.').join('<br>');
        });
        await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });

        let progress;
        await expect.poll(async () => {
            progress = await page.evaluate(() => ({ ...document.documentElement.dataset }));
            return progress.rltkBatchCompleted;
        }, { timeout: 120000 }).toBe('true');
        expect(Number(progress.rltkBatchTotal)).toBeGreaterThan(1);
        expect(Number(progress.rltkBatchFailed)).toBe(0);
    });

    test('analyzes the batch on screen first, then the rest', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
        const { fixtureUrl, tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-mutation.html');
        await page.bringToFront();
        // Several ~10 KB batches: the first contains "Первый", the last "Последний".
        // The last paragraph (its own batch) is taller than the viewport, so
        // scrolled to the end, only the last batch is on screen.
        await page.evaluate(() => {
            const paragraph = (word, n = 100) => `<p>${`${word} тестовый текст. `.repeat(n)}</p>`;
            document.getElementById('target').innerHTML =
                paragraph('Первый') + paragraph('Это').repeat(13) + paragraph('Последний', 350);
            window.scrollTo(0, document.body.scrollHeight);
        });
        expect(await page.evaluate(() => document.querySelector('#target p:last-child').getBoundingClientRect().top)).toBeLessThanOrEqual(0);

        // Record the order in which the page's batches are sent for analysis.
        await serviceWorker.evaluate((url) => {
            const original = chrome.runtime.sendMessage;
            self.__rltkTestAnalyzed = [];
            self.__rltkTestRestore = () => { chrome.runtime.sendMessage = original; };
            chrome.runtime.sendMessage = (message, ...rest) => {
                if (message?.target === 'offscreen' && message.action === 'morph_analysis' && message.sourceUrl === url) {
                    self.__rltkTestAnalyzed.push(message.text.includes('Первый') ? 'first'
                        : message.text.includes('Последний') ? 'last' : 'middle');
                }
                return original.call(chrome.runtime, message, ...rest);
            };
        }, fixtureUrl);

        try {
            await openSidePanel(browserContext, extensionId, tabId, { waitForReadingTutor: false });
            let progress;
            await expect.poll(async () => {
                progress = await page.evaluate(() => ({ ...document.documentElement.dataset }));
                return progress.rltkBatchCompleted;
            }, { timeout: 60000 }).toBe('true');
            expect(Number(progress.rltkBatchFailed)).toBe(0);

            const analyzed = await serviceWorker.evaluate(() => self.__rltkTestAnalyzed);
            expect(analyzed.length).toBe(Number(progress.rltkBatchTotal));
            expect(analyzed.length).toBeGreaterThan(2);
            expect(analyzed[0]).toBe('last');
            expect(analyzed[analyzed.length - 1]).toBe('first'); // farthest from the screen

            // Every word has its own global cohort index, and the whole page is annotated.
            const { indices, unannotated } = await page.evaluate(() => ({
                indices: Array.from(document.querySelectorAll('.ʁ-reading-tutor'))
                    .map(span => Array.from(span.classList).find(c => /^ʁ\d+$/.test(c))),
                unannotated: Array.from(document.querySelectorAll('#target p')).filter(p => !p.querySelector('.ʁ-reading-tutor')).length
            }));
            expect(new Set(indices).size).toBe(indices.length);
            expect(unannotated).toBe(0);
        } finally {
            await serviceWorker.evaluate(() => self.__rltkTestRestore());
        }
    });
});

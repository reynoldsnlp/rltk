// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
const { test, expect, closeNonKeepAlivePages } = require('./fixtures');
const { waitForFixtureTabId, waitForSidePanelReady, waitForReadingTutorSettled, openFixture, openSidePanel } = require('./test-helpers');

// Size only: clicking may scroll the panel, which moves elements without resizing them.
const boxSize = async (locator) => {
  const { width, height } = await locator.boundingBox();
  return { width, height };
};

// Add Reading Tutor spans for [text, readings] pairs. A span's readings live in
// the content scripts' store (RLTKUtils.spanCohorts), so this runs in their
// isolated world rather than the page's.
async function addReadingTutorSpans(serviceWorker, tabId, spans) {
  await serviceWorker.evaluate(({ tabId, spans }) => chrome.scripting.executeScript({
    target: { tabId },
    args: [spans],
    func: (spans) => {
      for (const [text, readings] of spans) {
        const span = document.createElement('span');
        span.className = 'ʁ ʁ-reading-tutor';
        span.textContent = text;
        document.body.appendChild(span);
        window.RLTKUtils.spanCohorts.set(span, { w: text, rs: readings });
      }
    }
  }), { tabId, spans });
}

test.describe('Reading Tutor vocabulary', () => {
  test.beforeEach(async ({ serviceWorker, browserContext }) => {
    await serviceWorker.evaluate(() => new Promise(resolve => chrome.storage.local.clear(resolve)));
    await closeNonKeepAlivePages(browserContext);
  });

  test.afterEach(async ({ browserContext }) => {
    await closeNonKeepAlivePages(browserContext);
  });

  test('renders and sorts vocabulary rows', async ({ page, browserContext, extensionId }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/reading-tutor-mutation.html`;

    await page.goto(fixtureUrl);
    await page.bringToFront();

    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);

    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}`);
    await waitForSidePanelReady(sidePanelPage);

    await waitForReadingTutorSettled(page, sidePanelPage);

    const vocabButton = sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]');
    await vocabButton.click();

    await expect.poll(async () => {
      return sidePanelPage.locator('#vocabulary-table tbody tr').count();
    }, { timeout: 20000 }).toBeGreaterThan(0);

    const summary = sidePanelPage.locator('#vocabulary-summary');
    await expect(summary).toContainText('Document length');

    const functionWordsButton = sidePanelPage.locator('#vocab-function-filter');
    await expect(functionWordsButton).toHaveText('Hide function words');
    await functionWordsButton.click();
    await expect(functionWordsButton).toHaveText('Show function words');
    await expect(functionWordsButton).toHaveAttribute('aria-pressed', 'true');
    await functionWordsButton.click();
    await expect(functionWordsButton).toHaveText('Hide function words');
    await expect(functionWordsButton).toHaveAttribute('aria-pressed', 'false');

    await expect(sidePanelPage.locator('.vocab-sort-button[data-sort="logRatio"]')).toHaveCount(0);
    await expect(sidePanelPage.locator('#vocabulary-table thead')).not.toContainText('Keyword score');
    const significanceHeader = sidePanelPage.locator('th[data-sort-key="ll"]');
    await expect(significanceHeader.locator('.vocab-sort-label')).toHaveText('Significance');
    await expect(significanceHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(sidePanelPage.locator('.vocab-below-threshold')).toHaveCount(0);
    const significanceStars = await sidePanelPage.locator('.vocab-significance-cell').evaluateAll(cells =>
      cells.map(cell => cell.textContent.trim()));
    expect(significanceStars.length).toBeGreaterThan(0);
    significanceStars.forEach(text => {
      expect(text).toMatch(/^★{1,5}☆{0,4}$/);
      expect(text.length).toBe(5);
    });

    const significanceValues = await sidePanelPage.locator('.vocab-significance-cell').evaluateAll(cells =>
      cells.map(cell => Number(cell.dataset.ll)));
    expect(significanceValues.length).toBeGreaterThan(0);
    significanceValues.forEach(value => expect(Number.isFinite(value)).toBe(true));
    for (let i = 1; i < significanceValues.length; i++) {
      expect(significanceValues[i - 1]).toBeGreaterThanOrEqual(significanceValues[i]);
    }

    const copiedTable = await sidePanelPage.locator('#vocabulary-table').evaluate(table => {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNode(table);
      selection.removeAllRanges();
      selection.addRange(range);

      const clipboardData = new DataTransfer();
      const event = new Event('copy', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: clipboardData });
      document.dispatchEvent(event);
      selection.removeAllRanges();

      return {
        defaultPrevented: event.defaultPrevented,
        text: clipboardData.getData('text/plain')
      };
    });
    expect(copiedTable.defaultPrevented).toBe(true);
    expect(copiedTable.text).not.toMatch(/[★☆]/);
    const copiedCells = copiedTable.text.split('\n').map(line => line.split('\t'));
    expect(copiedCells.some(cells => cells[4] === String(significanceValues[0]))).toBe(true);

    const significanceButton = significanceHeader.locator('.vocab-sort-button');
    await significanceButton.click();
    await expect(significanceHeader).toHaveAttribute('aria-sort', 'ascending');
    const ascendingSignificanceValues = await sidePanelPage.locator('.vocab-significance-cell').evaluateAll(cells =>
      cells.map(cell => Number(cell.dataset.ll)));
    for (let i = 1; i < ascendingSignificanceValues.length; i++) {
      expect(ascendingSignificanceValues[i - 1]).toBeLessThanOrEqual(ascendingSignificanceValues[i]);
    }

    const frequencyHeader = sidePanelPage.locator('th[data-sort-key="count"]');
    const frequencyButton = frequencyHeader.locator('.vocab-sort-button');

    await frequencyButton.click();
    await expect(frequencyHeader).toHaveAttribute('aria-sort', 'descending');

    await frequencyButton.click();
    await expect(frequencyHeader).toHaveAttribute('aria-sort', 'ascending');
  });

  test('hides function-word rows by part of speech', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/reading-tutor-mutation.html`;

    await page.goto(fixtureUrl);
    await page.bringToFront();

    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);

    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}`);
    await waitForSidePanelReady(sidePanelPage);

    await waitForReadingTutorSettled(page, sidePanelPage);

    await addReadingTutorSpans(serviceWorker, tabId, [
      ['книга', [{ l: 'книга', ts: ['N'] }]],
      ['читать', [{ l: 'читать', ts: ['V'] }]],
      ['в', [{ l: 'в', ts: ['Pr'] }]],
      ['и', [{ l: 'и', ts: ['CC'] }]],
    ]);

    const vocabButton = sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]');
    await vocabButton.click();

    const readRows = async () => {
      return sidePanelPage.locator('#vocabulary-table tbody tr').evaluateAll(rows => {
        return rows.map(row => Array.from(row.cells).map(cell => cell.textContent.trim()));
      });
    };
    const hasRow = (rows, lemma, pos) => rows.some(cells => cells[1] === lemma && cells[2] === pos);

    await expect.poll(async () => {
      const rows = await readRows();
      return hasRow(rows, 'книга', 'noun')
        && hasRow(rows, 'читать', 'verb')
        && hasRow(rows, 'в', 'preposition')
        && hasRow(rows, 'и', 'conjunction');
    }, { timeout: 15000 }).toBe(true);

    const functionWordsButton = sidePanelPage.locator('#vocab-function-filter');
    await functionWordsButton.click();
    await expect(functionWordsButton).toHaveText('Show function words');

    const filteredRows = await readRows();
    expect(hasRow(filteredRows, 'книга', 'noun')).toBe(true);
    expect(hasRow(filteredRows, 'читать', 'verb')).toBe(true);
    expect(hasRow(filteredRows, 'в', 'preposition')).toBe(false);
    expect(hasRow(filteredRows, 'и', 'conjunction')).toBe(false);

    // Hidden function words stay selected but are excluded from the export.
    const exportCount = sidePanelPage.locator('#vocab-export-count');
    await functionWordsButton.click();
    await expect(functionWordsButton).toHaveText('Hide function words');
    const allCount = (await readRows()).length;
    await sidePanelPage.locator('#vocab-add-all').click();
    await expect(exportCount).toHaveText(String(allCount));

    await functionWordsButton.click();
    const contentCount = (await readRows()).length;
    expect(contentCount).toBeLessThan(allCount);
    await expect(exportCount).toHaveText(String(contentCount));
    await expect(sidePanelPage.locator('#vocab-add-all')).toHaveAttribute('aria-pressed', 'true');

    await sidePanelPage.locator('#vocab-export-button').click();
    const [download] = await Promise.all([
      sidePanelPage.waitForEvent('download'),
      sidePanelPage.locator('#vocab-export-modal [data-format="csv"]').click()
    ]);
    const csvWords = require('fs').readFileSync(await download.path(), 'utf8')
      .trim().split('\r\n').slice(1).map(line => line.split(',')[0]);
    expect(csvWords).toHaveLength(contentCount);
    expect(csvWords).toContain('книга');
    expect(csvWords).not.toContain('в');
    await sidePanelPage.locator('#vocab-export-close').click();

    await functionWordsButton.click();
    await expect(exportCount).toHaveText(String(allCount));
  });

  // OpenRussian lists мочь as a verb ("be able to") and a noun ("power, might").
  test('a row shows the translation for its own part of speech', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-mutation.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);

    await addReadingTutorSpans(serviceWorker, tabId, [['могу', [{ l: 'мочь', ts: ['V', 'Impf', 'IV', 'Prs', 'Sg1'] }]]]);
    await sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]').click();

    const row = sidePanelPage.locator('#vocabulary-table tbody tr', { has: sidePanelPage.locator('td', { hasText: /^мочь$/ }) });
    await expect(row).toContainText('be able to', { timeout: 15000 });
    await expect(row).not.toContainText('power');
  });

  test('uses larger star buckets for lower significance rows', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/reading-tutor-mutation.html`;

    await page.goto(fixtureUrl);
    await page.bringToFront();

    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);

    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}`);
    await waitForSidePanelReady(sidePanelPage);

    await waitForReadingTutorSettled(page, sidePanelPage);

    const letters = 'абвгдежзиклмнопрстуфхцчшэюя';
    await addReadingTutorSpans(serviceWorker, tabId, letters.split('').flatMap((letter, i) => {
      const lemma = `лемма${letter}`;
      return Array.from({ length: letters.length - i }, () => [lemma, [{ l: lemma, ts: ['N'] }]]);
    }));

    const vocabButton = sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]');
    await vocabButton.click();

    await expect.poll(async () => {
      return sidePanelPage.locator('.vocab-significance-cell').count();
    }, { timeout: 15000 }).toBeGreaterThan(20);

    const counts = await sidePanelPage.locator('.vocab-significance-cell').evaluateAll(cells => {
      return cells.reduce((acc, cell) => {
        const stars = (cell.textContent.match(/★/g) || []).length;
        acc[stars] = (acc[stars] || 0) + 1;
        return acc;
      }, {});
    });

    expect(counts[1] || 0).toBeGreaterThanOrEqual(counts[2] || 0);
    expect(counts[2] || 0).toBeGreaterThanOrEqual(counts[3] || 0);
    expect(counts[3] || 0).toBeGreaterThanOrEqual(counts[4] || 0);
    expect(counts[4] || 0).toBeGreaterThanOrEqual(counts[5] || 0);
  });

  test('picks the common lemma, rates missing words as the rarest, and does not rate names or abbreviations', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-mutation.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);

    await addReadingTutorSpans(serviceWorker, tabId, [
      // The reference lists "именно" as a particle, not an adverb, so only its
      // lemma total shows it is far more common than "именной".
      ['именно', [{ l: 'именно', ts: ['Adv'] }, { l: 'именной', ts: ['A', 'Neu', 'Sg', 'Pred'] }]],
      ['Нафанаил', [{ l: 'Нафанаил', ts: ['N', 'Prop', 'Sem/Ant', 'Msc', 'Anim', 'Sg', 'Nom'] }]],
      ['км²', [{ l: 'км²', ts: ['Abbr'] }]],
      // "шарашка" has the list's lowest frequency; "зюзяблик" is not in it.
      ['шарашка', [{ l: 'шарашка', ts: ['N', 'Fem', 'Inan', 'Sg', 'Nom'] }]],
      ['зюзяблик', [{ l: 'зюзяблик', ts: ['N', 'Msc', 'Anim', 'Sg', 'Nom'] }]],
    ]);
    await sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]').click();
    const row = word => sidePanelPage.locator('#vocabulary-table-body tr', { has: sidePanelPage.locator('td', { hasText: new RegExp(`^${word}$`) }) });
    await expect(row('зюзяблик')).toHaveCount(1, { timeout: 15000 });

    await expect(row('именно').locator('.vocab-pos-cell')).toHaveText('adverb');
    await expect(row('именной')).toHaveCount(0);
    for (const [word, kind] of [['Нафанаил', 'name'], ['км', 'abbreviation']]) {
      await expect(row(word).locator('.vocab-pos-cell')).toHaveText(kind);
      await expect(row(word).locator('.vocab-significance-cell')).toHaveText('–');
    }
    const ll = word => row(word).locator('.vocab-significance-cell').getAttribute('data-ll');
    expect(await ll('зюзяблик')).toBe(await ll('шарашка'));
  });

  test('filters out numerals and punctuation tokens', async ({ page, browserContext, extensionId, serviceWorker }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/reading-tutor-mutation.html`;

    await page.goto(fixtureUrl);
    await page.bringToFront();

    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);

    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}`);
    await waitForSidePanelReady(sidePanelPage);

    await waitForReadingTutorSettled(page, sidePanelPage);

    await addReadingTutorSpans(serviceWorker, tabId, [
      ['123', [{ l: '123' }]],
      ['!!!', [{ l: '!!!' }]],
      ['тест', [{ l: 'тест' }]],
    ]);

    const vocabButton = sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]');
    await vocabButton.click();

    const table = sidePanelPage.locator('#vocabulary-table');
    await expect(table).toBeVisible();

    await expect.poll(async () => {
      return sidePanelPage.locator('#vocabulary-table tbody').innerText();
    }, { timeout: 15000 }).toContain('тест');

    const rowsText = await sidePanelPage.locator('#vocabulary-table tbody').innerText();
    expect(rowsText).toContain('тест');
    expect(rowsText).not.toContain('123');
    expect(rowsText).not.toContain('!!!');
  });

  test('adds words to an export list and exports them', async ({ page, browserContext, extensionId }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const fixtureUrl = `${baseURL}/tests/fixtures/reading-tutor-mutation.html`;

    await page.goto(fixtureUrl);
    await page.bringToFront();

    const tabId = await waitForFixtureTabId(browserContext, fixtureUrl);

    const sidePanelPage = await browserContext.newPage();
    await sidePanelPage.goto(`chrome-extension://${extensionId}/rltk/sidepanel.html?debugTabId=${tabId}`);
    await waitForSidePanelReady(sidePanelPage);

    await waitForReadingTutorSettled(page, sidePanelPage);

    await sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]').click();
    const rows = sidePanelPage.locator('#vocabulary-table tbody tr');
    await expect.poll(() => rows.count(), { timeout: 20000 }).toBeGreaterThan(1);

    // The Export button sits in the reading tutor controls, shown once a word is added.
    const exportButton = sidePanelPage.locator('#reading-tutor-controls #vocab-export-button');
    const count = sidePanelPage.locator('#vocab-export-count');
    await expect(exportButton).toBeHidden();

    const firstAdd = rows.nth(0).locator('.vocab-add-button');
    const secondAdd = rows.nth(1).locator('.vocab-add-button');
    await expect(firstAdd).toHaveAttribute('aria-pressed', 'false');
    const firstWord = (await rows.nth(0).locator('td').nth(1).textContent()).trim();
    expect(firstWord.length).toBeGreaterThan(0);

    // Toggling doesn't change the layout (the checkmark used to change the row height).
    const rowSize = await boxSize(rows.nth(0));
    const addSize = await boxSize(firstAdd);
    await firstAdd.click();
    await expect(firstAdd).toHaveAttribute('aria-pressed', 'true');
    expect(await boxSize(rows.nth(0))).toEqual(rowSize);
    expect(await boxSize(firstAdd)).toEqual(addSize);
    await firstAdd.click();
    await expect(firstAdd).toHaveAttribute('aria-pressed', 'false');
    await expect(firstAdd).toHaveAttribute('title', `Add "${firstWord}" to the export list`);

    await firstAdd.click();
    await expect(firstAdd).toHaveAttribute('aria-pressed', 'true');
    await expect(firstAdd).toHaveAttribute('title', `Remove "${firstWord}" from the export list`);
    await expect(exportButton).toHaveText('Export 1 word');
    await expect(count).toHaveClass(/pulse/);

    await secondAdd.click();
    await expect(exportButton).toHaveText('Export 2 words');
    await secondAdd.click();
    await expect(secondAdd).toHaveAttribute('aria-pressed', 'false');
    await expect(exportButton).toHaveText('Export 1 word');

    // Header toggle: selects all words unless all are already selected.
    const addAll = sidePanelPage.locator('#vocab-add-all');
    const rowCount = await rows.count();
    await expect(addAll).toHaveAttribute('aria-pressed', 'false');
    await addAll.click();
    await expect(addAll).toHaveAttribute('aria-pressed', 'true');
    await expect(count).toHaveText(String(rowCount));
    await expect(secondAdd).toHaveAttribute('aria-pressed', 'true');
    await addAll.click();
    await expect(addAll).toHaveAttribute('aria-pressed', 'false');
    await expect(firstAdd).toHaveAttribute('aria-pressed', 'false');
    await expect(exportButton).toBeHidden();
    await firstAdd.click();
    await expect(exportButton).toHaveText('Export 1 word');

    const modal = sidePanelPage.locator('#vocab-export-modal');
    await sidePanelPage.locator('#vocab-export-button').click();
    await expect(modal).toBeVisible();
    await expect(modal.locator('h3')).toHaveText('Export 1 word');
    await expect(modal.locator('#vocab-export-close')).toHaveText('×');

    // The modal lists the words to export; edits go into the export, not the vocabulary table.
    const exportRows = modal.locator('#vocab-export-table-body tr');
    await expect(exportRows).toHaveCount(1);
    await expect(exportRows.locator('input[aria-label="Word"]')).toHaveValue(firstWord);
    const tableTranslation = (await rows.nth(0).locator('.vocab-translation-cell').textContent()).trim();
    await exportRows.locator('input[aria-label="Translation"]').fill('my own gloss');

    const download = async (format) => {
      const [file] = await Promise.all([
        sidePanelPage.waitForEvent('download'),
        modal.locator(`[data-format="${format}"]`).click()
      ]);
      const fs = require('fs');
      return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) };
    };

    const csv = await download('csv');
    expect(csv.name).toBe('rltk-vocabulary.csv');
    const csvText = csv.bytes.toString('utf8');
    expect(csvText.startsWith('\uFEFFWord,Part of speech,Translation,Frequency on page,Significance (stars),Log-likelihood\r\n')).toBe(true);
    expect(csvText).toContain(firstWord);
    expect(csvText).toContain('my own gloss');

    const xlsx = await download('excel');
    expect(xlsx.name).toBe('rltk-vocabulary.xlsx');
    expect(xlsx.bytes.subarray(0, 2).toString()).toBe('PK');
    expect(xlsx.bytes.includes(Buffer.from(firstWord))).toBe(true);

    const anki = await download('anki');
    expect(anki.name).toBe('rltk-vocabulary.txt');
    const ankiLines = anki.bytes.toString('utf8').trim().split('\n');
    expect(ankiLines.slice(0, 3)).toEqual(['#separator:tab', '#html:true', '#tags column:3']);
    expect(ankiLines).toHaveLength(4);
    const [front, , tags] = ankiLines[3].split('\t');
    expect(front).toContain(`>${firstWord}</div>`);
    expect(tags.split(' ')[0]).toBe('RLTK');

    await sidePanelPage.evaluate(() => {
      navigator.clipboard.writeText = async (text) => { window.__copied = text; };
    });
    await modal.locator('[data-format="quizlet"]').click();
    await expect(modal.locator('#vocab-export-status')).toContainText('Copied');
    const copied = await sidePanelPage.evaluate(() => window.__copied);
    expect(copied.split('\t')[0]).toBe(firstWord);
    expect(copied).not.toContain('\n');

    await modal.locator('#vocab-export-close').click();
    await expect(modal).toBeHidden();
    await expect(rows.nth(0).locator('.vocab-translation-cell')).toHaveText(tableTranslation);

    // The edit is kept when the modal reopens; the trash button removes the word everywhere.
    await sidePanelPage.locator('#vocab-export-button').click();
    await expect(exportRows.locator('input[aria-label="Translation"]')).toHaveValue('my own gloss');
    await expect(exportRows.locator('.vocab-add-button')).toHaveCount(0);
    const trash = exportRows.locator('td:last-child .vocab-export-remove');
    await expect(trash).toHaveAttribute('title', `Remove "${firstWord}" from the export list`);
    await trash.click();
    await expect(exportRows).toHaveCount(0);
    await expect(modal.locator('h3')).toHaveText('Export 0 words');
    await expect(firstAdd).toHaveAttribute('aria-pressed', 'false');
    await modal.locator('#vocab-export-close').click();

    const escaped = await sidePanelPage.evaluate(() => {
      const row = { lemma: 'да, нет', pos: 'proper noun', translation: 'say "hi"\tnow <b>', count: 3, keywordStars: 4, ll: 12.5 };
      const X = RLTK_VOCAB_EXPORT;
      return { csv: X.toCsv([row]), quizlet: X.toQuizlet([row]), anki: X.toAnki([row]) };
    });
    expect(escaped.csv.split('\r\n')[1]).toBe('"да, нет",proper noun,"say ""hi""\tnow <b>",3,4,12.5');
    expect(escaped.quizlet).toBe('да, нет\tsay "hi" now <b> (proper noun)');
    const ankiFields = escaped.anki.trim().split('\n')[3].split('\t');
    expect(ankiFields).toHaveLength(3);
    expect(ankiFields[1]).toContain('say &quot;hi&quot; now &lt;b&gt;');
    expect(ankiFields[2]).toBe('RLTK proper_noun');
  });

  test('word analysis lemma groups add words to the export list', async ({ page, browserContext, extensionId }, testInfo) => {
    const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-removed-readings.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);

    // The dev-only ambiguity toggle sits below the controls, not in them.
    await expect(sidePanelPage.locator('#reading-tutor-controls #highlight-ambiguity')).toHaveCount(0);

    await page.locator('.ʁ-reading-tutor', { hasText: 'живу' }).first().click();
    const group = sidePanelPage.locator('#reading-tutor-results .lemma-group');
    await expect(group).toHaveCount(1, { timeout: 20000 });
    // The toggle sits just left of the lemma heading.
    const add = group.locator('.vocab-add-button:has(+ h4)');
    await expect(add).toHaveCount(1);

    // Scrolled to the bottom, the tab bar stays at the top with the sub-tab bar just below it.
    // The panel only scrolls once the verb's paradigm tables render, so scroll and measure
    // in one snapshot, retried until it has scrolled.
    await sidePanelPage.setViewportSize({ width: 420, height: 600 });
    let navs;
    await expect.poll(async () => {
      navs = await sidePanelPage.evaluate(() => {
        const main = document.querySelector('.sidepanel-main');
        main.scrollTop = main.scrollHeight;
        const tabs = document.querySelector('.tab-navigation').getBoundingClientRect();
        const subTabs = document.querySelector('.sub-tab-navigation').getBoundingClientRect();
        return { scrollTop: main.scrollTop, mainTop: main.getBoundingClientRect().top, tabsTop: tabs.top, tabsBottom: tabs.bottom, subTabsTop: subTabs.top };
      });
      return navs.scrollTop;
    }, { timeout: 20000 }).toBeGreaterThan(0);
    expect(navs.tabsTop).toBe(navs.mainTop);
    expect(navs.subTabsTop).toBe(navs.tabsBottom);
    await sidePanelPage.evaluate(() => { document.querySelector('.sidepanel-main').scrollTop = 0; });
    await expect(add).toHaveAttribute('title', 'Add "жить" to the export list');

    const exportButton = sidePanelPage.locator('#vocab-export-button');
    const header = group.locator('div:has(> h4)').first();
    const headerSize = await boxSize(header);
    const addSize = await boxSize(add);
    await add.click();
    await expect(add).toHaveAttribute('aria-pressed', 'true');
    expect(await boxSize(header)).toEqual(headerSize);
    expect(await boxSize(add)).toEqual(addSize);
    await expect(exportButton).toHaveText('Export 1 word');

    // The vocabulary table shows the same word as added; removing it there updates the lemma group.
    await sidePanelPage.locator('.sub-tab-button[data-subtab="vocabulary"]').click();
    const row = sidePanelPage.locator('#vocabulary-table tbody tr', { has: sidePanelPage.locator('td', { hasText: /^жить$/ }) });
    const rowAdd = row.locator('.vocab-add-button');
    await expect(rowAdd).toHaveAttribute('aria-pressed', 'true', { timeout: 20000 });
    await rowAdd.click();
    await expect(add).toHaveAttribute('aria-pressed', 'false');
    await expect(exportButton).toBeHidden();
  });

  test('counts a word split across text nodes once', async ({ page, browserContext, extensionId }, testInfo) => {
    // Every character is its own text node, so each word becomes several fragment spans.
    const { tabId } = await openFixture(page, browserContext, testInfo, 'reading-tutor-split-spans.html');
    const sidePanelPage = await openSidePanel(browserContext, extensionId, tabId);
    await waitForReadingTutorSettled(page, sidePanelPage);

    await sidePanelPage.click('.sub-tab-button[data-subtab="vocabulary"]');
    // "Я часто покупаю свежие овощи у этого продавца." has 8 words.
    await expect(sidePanelPage.locator('#vocabulary-summary')).toContainText('Document length: 8 words', { timeout: 20000 });
  });
});

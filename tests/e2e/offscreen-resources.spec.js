// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Resource and error handling in offscreen.js (HFST + CG3 WASM). Like the
// website specs, this needs no extension: it opens rltk/offscreen.html as a
// plain page (web-loader.js installs the chrome.* shim) with the real on-disk
// models, and sends messages to its real onMessage handler over the shim's bus.
const { test, expect } = require('@playwright/test');
const { serveLocalModels } = require('./website-helpers');

const SAMPLE = 'Я живу в Москве. Студенты читают интересные книги в большой библиотеке.';

async function openOffscreen(page, baseURL) {
  await serveLocalModels(page);
  await page.goto(`${baseURL}/rltk/offscreen.html`);
}

// Sends a message to offscreen.js, exactly as the side panel / content script would.
function send(page, message) {
  return page.evaluate((m) => window.__RLTK_BUS__.dispatch('offscreen', { target: 'offscreen', ...m }, {}), message);
}

test.describe('Offscreen WASM resources', () => {
  test.setTimeout(240000); // real model load

  test('repeated analyses reuse one CG3 applicator and give identical output', async ({ page, baseURL }) => {
    await openOffscreen(page, baseURL);
    const first = await send(page, { action: 'morph_analysis', text: SAMPLE });
    expect(first.success).toBe(true);
    const applicator = await page.evaluate(() => cg3Applicator);
    expect(applicator).not.toBe(0);

    // Before the fix every analysis compiled (and leaked) a new grammar and applicator.
    for (let i = 0; i < 30; i++) {
      expect(await send(page, { action: 'morph_analysis', text: SAMPLE })).toEqual(first);
    }
    expect(await page.evaluate(() => cg3Applicator)).toBe(applicator);

    // Traced run: "в" keeps only the preposition, and its removed readings come along.
    const v = first.data.disambigArray.find(c => c.w === 'в');
    expect(v.rs.map(r => r.ts[0])).toEqual(['Pr']);
    expect(v.removed.length).toBeGreaterThan(0);

    // Untraced run on the same applicator (the Writing tutor): no trace tags leak in.
    const l2 = await send(page, { action: 'analyze_l2', text: 'Я читаю книга.' });
    expect(l2.success).toBe(true);
    for (const token of l2.data) {
      for (const e of token.errorData || []) expect(e.tags.filter(t => /^[A-Z][A-Z-]*:/.test(t))).toEqual([]);
    }
    expect(await send(page, { action: 'morph_analysis', text: SAMPLE })).toEqual(first);

    // No temp files are left behind.
    expect(await page.evaluate(() => cg3.FS.readdir('/tmp'))).toEqual(['.', '..']);
  });

  test('a CG3 memory trap does not corrupt later analyses', async ({ page, baseURL, context }) => {
    // This page's text makes CG3 trap ("memory access out of bounds"); the batch
    // splitter then retries in halves. A trapped applicator gives garbage, so it
    // must be replaced.
    const fixture = await context.newPage();
    await fixture.goto(`${baseURL}/tests/fixtures/memory-access-out-of-bounds.html`);
    const bigText = await fixture.locator('#content').textContent();
    await fixture.close();

    await openOffscreen(page, baseURL);
    const before = await send(page, { action: 'morph_analysis', text: SAMPLE });
    expect(before.success).toBe(true);
    const applicator = await page.evaluate(() => cg3Applicator);

    const big = await send(page, { action: 'morph_analysis', text: bigText });
    expect(big.success).toBe(true);
    expect(big.data.warnings).toBeUndefined();
    // Disambiguation keeps every cohort, in order (a trapped applicator replays stale input).
    const tokens = await page.evaluate((text) => tokenizer.format(text, 'giella-cg', tokenizeOptions)
      .split('\n').filter(line => /^"<.*>"$/.test(line)).map(line => line.slice(2, -2)), bigText);
    expect(tokens.length).toBeGreaterThan(0);
    expect(big.data.disambigArray.filter(c => c.w !== undefined).map(c => c.w)).toEqual(tokens);
    // Only the disambiguated analysis is sent (the ambiguous one is a CG3-failure fallback).
    expect(big.data.ambigArray).toBeUndefined();
    expect(await page.evaluate(() => cg3Applicator)).not.toBe(applicator); // it did trap

    expect(await send(page, { action: 'morph_analysis', text: SAMPLE })).toEqual(before);
  });

  test('generated forms keep libhfst\'s order, and g2p passes through what it cannot transcribe', async ({ page, baseURL }) => {
    await openOffscreen(page, baseURL);
    const generated = await send(page, { action: 'generate', requests: [
      { input: 'мука+N+Fem+Inan+Sg+Acc', mode: 'stress' }, // two stresses of the same weight
      { input: 'я́.', mode: 'g2p' },
      { input: '2', mode: 'g2p' },
    ] });
    // The first form is the one libhfst listed first, which topics show.
    expect(generated).toEqual({ success: true, data: [['муку́', 'му́ку'], ['йа́.'], ['2']] });
  });

  test('a failed model download surfaces its error, and the next request retries', async ({ page, baseURL }) => {
    let generatorRequests = 0;
    await openOffscreen(page, baseURL);
    await page.route(/\/generator-gt-norm\.hfstol$/, (route) => {
      generatorRequests++;
      return generatorRequests === 1 ? route.abort('failed') : route.continue();
    });
    // reportModelError() notifies the website's status UI (the "parent" context).
    await page.evaluate(() => {
      window.modelErrors = [];
      window.__RLTK_BUS__.contexts.parent.push((m) => { if (m.action === 'model_error') window.modelErrors.push(m.name); });
    });

    const failed = await send(page, { action: 'morph_analysis', text: SAMPLE });
    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/^Failed to load model generator-gt-norm\.hfstol: /);
    expect(await page.evaluate(() => window.modelErrors)).toEqual(['generator-gt-norm.hfstol']);

    const retried = await send(page, { action: 'morph_analysis', text: SAMPLE });
    expect(retried.success).toBe(true);
    expect(retried.data.disambigArray.some(c => c.w === 'Москве')).toBe(true);
    expect(generatorRequests).toBe(2);

    const generated = await send(page, { action: 'generate', input: 'книга+N+Fem+Inan+Sg+Gen' });
    expect(generated).toEqual({ success: true, data: ['книги'] });
  });

  test('a streamed model download is read into one buffer, whatever its Content-Length says', async ({ page, baseURL }) => {
    await openOffscreen(page, baseURL);
    // Three 1.5 MB chunks of 1s, 2s, and 3s, served with each Content-Length.
    const results = await page.evaluate(async () => {
      const size = 1.5 * 1024 * 1024;
      const realFetch = self.fetch;
      const out = {};
      try {
        for (const [label, length] of [['exact', 3 * size], ['missing', undefined], ['too small', 1024], ['too large', 10 * size]]) {
          self.fetch = async () => new Response(new ReadableStream({
            start(controller) {
              for (const value of [1, 2, 3]) controller.enqueue(new Uint8Array(size).fill(value));
              controller.close();
            }
          }), { headers: length === undefined ? {} : { 'Content-Length': String(length) } });
          const bytes = await fetchModelBytes('https://example.test/model.hfstol', 'model.hfstol');
          const intact = bytes.length === 3 * size && [0, size, 2 * size].every((start, i) =>
            bytes[start] === i + 1 && bytes[start + size - 1] === i + 1);
          out[label] = { intact, buffer: bytes.buffer.byteLength === bytes.length ? 'exact' : 'larger' };
        }
      } finally {
        self.fetch = realFetch;
      }
      return { streamed: reportsModelStatus(), out };
    });
    expect(results.streamed).toBe(true); // the website's path, which reports progress
    for (const label of ['exact', 'missing', 'too small', 'too large']) {
      expect(results.out[label], label).toEqual({ intact: true, buffer: 'exact' });
    }
  });

  test('a batch generate answers each request in order, with null for one that fails', async ({ page, baseURL }) => {
    await openOffscreen(page, baseURL);
    const batch = await send(page, { action: 'generate', requests: [
      { input: 'книга+N+Fem+Inan+Sg+Gen', mode: 'stress' },
      { input: 'книга+N+Fem+Inan+Sg+Gen+<W:0.0>', mode: 'default' }, // weights are stripped
      { input: 'кни́ги', mode: 'g2p' }, // loads g2p on demand
      { input: null, mode: 'stress' }
    ] });
    expect(batch).toEqual({ success: true, data: [['кни́ги'], ['книги'], ["кн'и́г'и"], null] });
    // The single-input form is unchanged.
    expect(await send(page, { action: 'generate', input: 'книга+N+Fem+Inan+Sg+Gen', useStress: true }))
      .toEqual({ success: true, data: ['кни́ги'] });
  });
});

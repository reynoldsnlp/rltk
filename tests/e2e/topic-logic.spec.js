// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// Topic logic (docs/rltk/topics/*.js) run on a plain page with stubbed
// generator and model data, for cases the real models can't pin down: random
// distractors, and results that never show on the page. No extension needed.
const { test, expect } = require('@playwright/test');

// Load utils/misc.js and the given topic files. `forms` maps a generator input
// to its forms; `modelData` maps a model name to its get_model_data reply (only
// the entries asked for, when a message has `keys`, as in offscreen.js).
// Messages and generator inputs are recorded in window.messages and window.generated.
// The stubs resolve at once, so in the page one macrotask later (setTimeout 0, not
// a sleep) every async item is built.
async function loadTopics(page, baseURL, topics, { forms = {}, modelData = {} } = {}) {
  await page.goto(`${baseURL}/tests/index.html`);
  await page.evaluate(({ forms, modelData }) => {
    window.messages = [];
    window.generated = [];
    window.chrome = { runtime: { sendMessage: async (message) => {
      window.messages.push(message);
      const model = modelData[message.modelName];
      if (!message.keys) return { success: true, data: model };
      return { success: true, data: Object.fromEntries(message.keys.filter(key => key in model).map(key => [key, model[key]])) };
    } } };
    window.generateForms = async (input) => {
      window.generated.push(input);
      return forms[input] || [];
    };
  }, { forms, modelData });
  for (const file of ['utils/misc.js', ...topics.map(topic => `topics/${topic}.js`)]) {
    await page.addScriptTag({ url: `/rltk/${file}` });
  }
}

test.describe('Topic logic', () => {
  test('prepositions MC never offers a variant of the answer as a distractor', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['prepositions']);
    const variantOf = { 'со': 'с', 'во': 'в', 'ко': 'к', 'обо': 'о', 'об': 'о', 'изо': 'из', 'подо': 'под' };
    // Distractors are random: 50 items per word make a miss all but impossible.
    const offered = await page.evaluate(async (words) => {
      const items = words.flatMap(word => Array.from({ length: 50 }, (_, i) =>
        [word, window.EnhanceFuncs['prepositions-mc'](word, { rs: [] }, i)]));
      await new Promise(resolve => setTimeout(resolve));
      return items.map(([word, item]) => [word, Array.from(item.querySelectorAll('option')).slice(1).map(o => o.value)]);
    }, Object.keys(variantOf));
    for (const [word, options] of offered) {
      expect(options).toContain(word);
      expect(options).not.toContain(variantOf[word]);
    }
  });

  test('stress MC leaves words the generator gives no stress as plain text', async ({ page, baseURL }) => {
    // Clitics like "на" and "обо" come back from the generator unmarked.
    await loadTopics(page, baseURL, ['stress'], { forms: { 'на+Pr': ['на'], 'о+Pr+Epenth+Epenth': ['обо'] } });
    const result = await page.evaluate(async () => {
      for (const [word, lemma, tags] of [['на', 'на', ['Pr']], ['обо', 'о', ['Pr', 'Epenth', 'Epenth']]]) {
        document.body.appendChild(window.EnhanceFuncs['word-stress-mc'](word, { rs: [{ l: lemma, ts: tags }] }, 0));
      }
      await new Promise(resolve => setTimeout(resolve));
      return [window.generated.length, document.querySelectorAll('.ʁ-stress-mc select').length];
    });
    expect(result).toEqual([2, 0]);
  });

  test('stress MC keeps an unstressed ё when the form has an acute', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['stress'], { forms: { 'трёхсотый+Num': ['трёхсо\u0301т'] } });
    const result = await page.evaluate(async () => {
      document.body.appendChild(window.EnhanceFuncs['word-stress-mc']('трёхсот', { rs: [{ l: 'трёхсотый', ts: ['Num'] }] }, 0));
      await new Promise(resolve => setTimeout(resolve));
      const [prompt, ...options] = Array.from(document.querySelectorAll('.ʁ-stress-mc option'));
      return [prompt.textContent, options.map(o => o.value).sort()];
    });
    // The prompt is the word itself (#129). Not "трехсо́т" among the options:
    // that is the answer's stress with ё written as е.
    expect(result).toEqual(['? (трёхсот)', ['трё\u0301хсот', 'трёхсо\u0301т']]);
  });

  test('a stressed word removed from the page before its stress arrives gets it without an error', async ({ page, baseURL }) => {
    // Stress loads asynchronously, and some sites re-render their text meanwhile.
    await loadTopics(page, baseURL, []);
    const text = await page.evaluate(() => {
      const parent = document.createElement('p');
      const span = parent.appendChild(document.createElement('span'));
      window.RLTKUtils.setMarkedText(span, 'сестра\u0301');
      return span.textContent;
    });
    expect(text).toBe('сестра\u0301');
  });

  test('capitalization is copied letter by letter from parts with capitals inside them', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, []);
    const A = '\u0301';
    const result = await page.evaluate(pairs => pairs.map(([original, form]) =>
      window.RLTKUtils.matchCapitalization(form, window.RLTKUtils.detectCapitalization(original))), [
      ['МакДональдс', 'макдональдсе'],
      ['ВКонтакте', `вконта${A}кте`],
      ['ТеЛ-аВив', 'тель-авиве'],
      ['Тель-Авив', 'тель-авиве'],
      ['тель-Авив', 'тель-авиве'],
      ['НОВОСТИ', 'новостей'],
    ]);
    expect(result).toEqual(['МакДональдсе', `ВКонта${A}кте`, 'ТеЛь-аВиве', 'Тель-Авиве', 'тель-Авиве', 'НОВОСТЕЙ']);
  });

  test('MC targets only words with at least two distinct options', async ({ page, baseURL }) => {
    // Он: its only distractor differs from the answer only in case. зюзя: the
    // generator knows nothing about it. Neither may take дома's place as the
    // first target (targets are 5 words apart, so only one of these is chosen).
    const A = '\u0301';
    await loadTopics(page, baseURL, ['phonetics'], { forms: {
      'он+Pron+Pers+Sg3+Msc+Nom': [`о${A}н`], [`о${A}н`]: [`о${A}н`], [`О${A}н`]: [`О${A}н`],
      'дом+N+Msc+Inan+Sg+Gen': [`до${A}ма`], [`до${A}ма`]: [`до${A}мə`], [`дома${A}`]: [`дʌма${A}`],
    } });
    await page.evaluate(() => {
      window.chrome.storage = { local: { get: () => {} }, onChanged: { addListener: () => {} } };
    });
    for (const file of ['utils/tokenSelector.js', 'activities.js']) {
      await page.addScriptTag({ url: `/rltk/${file}` });
    }
    const result = await page.evaluate(async () => {
      const cohorts = [
        { w: 'Он', rs: [{ l: 'он', ts: ['Pron', 'Pers', 'Sg3', 'Msc', 'Nom'] }] },
        { w: 'зюзя', rs: [{ l: 'зюзя', ts: ['N', 'Fem', 'Anim', 'Sg', 'Nom'] }] },
        { w: 'дома', rs: [{ l: 'дом', ts: ['N', 'Msc', 'Inan', 'Sg', 'Gen'] }] },
      ];
      const activity = window.ActivityFactory.createActivity({ topic: 'phonetics', filter: 'all', activity: 'mc' });
      await activity.prepareBatch(cohorts);
      const targets = cohorts.map((cohort, i) => activity.shouldHighlightToken(cohort, i));
      const item = activity.createSpan('дома', cohorts[2], 2);
      await new Promise(resolve => setTimeout(resolve));
      return [targets, Array.from(item.querySelectorAll('option')).slice(1).map(o => o.value).sort()];
    });
    expect(result).toEqual([[false, false, true], ['дʌма\u0301', 'до\u0301мə']]);
  });

  test('phonetics transcribes the reading that matched the topic filter', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['phonetics']);
    const generated = await page.evaluate(async () => {
      const cohort = { rs: [{ l: 'дом', ts: ['?'] }, { l: 'дом', ts: ['N', 'Msc', 'Inan', 'Sg', 'Nom'] }] };
      window.EnhanceFuncs['phonetics-color']('дом', cohort, 0);
      await new Promise(resolve => setTimeout(resolve));
      return window.generated;
    });
    expect(generated[0]).toBe('дом+N+Msc+Inan+Sg+Nom');
  });

  test('participles loads its excluded adjectives only when the topic starts', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['participles'], { modelData: { adjectivesToExcludeFromParticiples: ['следовать'] } });
    // "следующий": a present active participle of an excluded verb.
    const result = await page.evaluate(async () => {
      const cohort = { rs: [{ l: 'следовать', ts: ['V', 'Impf', 'IV', 'PrsAct', 'Msc', 'AnIn', 'Sg', 'Nom'] }] };
      const before = window.messages.length;
      // The first reply fails, so the next run retries.
      const send = window.chrome.runtime.sendMessage;
      window.chrome.runtime.sendMessage = async (message) => {
        window.chrome.runtime.sendMessage = send;
        window.messages.push(message);
        return { success: false, error: 'test failure' };
      };
      await window.TopicInitFuncs.participles();
      const afterFailure = window.FilterFuncs.participles(cohort);
      // Overlapping runs share one load.
      await Promise.all([window.TopicInitFuncs.participles(), window.TopicInitFuncs.participles()]);
      return [before, window.messages.map(m => m.modelName), afterFailure, window.FilterFuncs.participles(cohort)];
    });
    const model = 'adjectivesToExcludeFromParticiples';
    expect(result).toEqual([0, [model, model], true, false]);
  });

  test('roots and aspect pairs fetch only the entries for each batch\'s lemmas, once', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['roots', 'aspects'], { modelData: {
      root_parses: { 'брат': [['брат', 'ROOT']], 'дом': [['дом', 'ROOT']] },
      roots_definitions: { 'брат': 'brother' },
      imperfectiveToPerfectiveVerbMap: { 'делать': 'сде́лать' },
      perfectiveToImperfectiveVerbMap: {}
    } });
    const result = await page.evaluate(async () => {
      const verb = (l) => ({ rs: [{ l, ts: ['V', 'Impf', 'TV', 'Inf'] }] });
      const pairs = window.FilterFuncs['verb-aspect-pairs'];
      const before = pairs(verb('делать'));
      await window.TopicInitFuncs.roots();
      await window.TopicBatchFuncs['verb-aspect-pairs']([verb('делать'), verb('читать')]);
      await window.TopicBatchFuncs.roots([{ rs: [{ l: 'брат', ts: ['N'] }] }]);
      // A later batch asks only for lemmas not seen before.
      await window.TopicBatchFuncs['verb-aspect-pairs']([verb('делать'), verb('писать')]);
      return {
        before,
        after: pairs(verb('делать')),
        unpaired: pairs(verb('читать')),
        requests: window.messages.map(m => [m.modelName, m.keys || 'all'])
      };
    });
    expect(result.before).toBe(false);
    expect(result.after).toBe(true);
    expect(result.unpaired).toBe(false);
    expect(result.requests).toEqual([
      ['roots_definitions', 'all'],
      ['imperfectiveToPerfectiveVerbMap', ['делать', 'читать']],
      ['perfectiveToImperfectiveVerbMap', ['делать', 'читать']],
      ['root_parses', ['брат']],
      ['imperfectiveToPerfectiveVerbMap', ['писать']],
      ['perfectiveToImperfectiveVerbMap', ['писать']]
    ]);
  });

  test('when CG3 failed, topic filters ignore exclusions from other readings', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['nouns', 'verbs', 'adjectives', 'participles']);
    const result = await page.evaluate(() => {
      const cohorts = {
        // "стали": стать (verb) or сталь (noun)
        stali: { rs: [{ l: 'стать', ts: ['V', 'Perf', 'IV', 'Pst', 'MFN', 'Pl'] }, { l: 'сталь', ts: ['N', 'Fem', 'Inan', 'Sg', 'Gen'] }] },
        // a participle is still not a verb, and a short adjective not an adjective
        participle: { rs: [{ l: 'сделать', ts: ['V', 'Perf', 'TV', 'PstPss', 'Fem', 'AnIn', 'Sg', 'Nom'] }] },
        short: { rs: [{ l: 'новый', ts: ['A', 'Fem', 'Sg', 'Pred'] }] }
      };
      const run = () => [
        window.FilterFuncs.verbs(cohorts.stali), window.FilterFuncs.nouns(cohorts.stali),
        window.FilterFuncs.verbs(cohorts.participle), window.FilterFuncs.participles(cohorts.participle),
        window.FilterFuncs.adjectives(cohorts.short)
      ];
      window.RLTKAnalysisContext = { cg3Failed: false };
      const strict = run();
      window.RLTKAnalysisContext.cg3Failed = true;
      return { strict, relaxed: run() };
    });
    expect(result).toEqual({
      strict: [false, false, false, true, false],
      relaxed: [true, true, false, true, false]
    });
  });

  test('when CG3 failed, enhancers use the reading the filter matched', async ({ page, baseURL }) => {
    await loadTopics(page, baseURL, ['verbs']);
    // "читаем": a short passive participle (excluded) before the finite verb.
    const generated = await page.evaluate(async () => {
      window.RLTKAnalysisContext = { cg3Failed: true };
      const cohort = { rs: [
        { l: 'читать', ts: ['V', 'Impf', 'TV', 'PrsPss', 'Msc', 'Sg', 'Pred'] },
        { l: 'читать', ts: ['V', 'Impf', 'TV', 'Prs', 'Pl1'] }
      ] };
      if (!window.FilterFuncs.verbs(cohort)) return 'filtered out';
      window.EnhanceFuncs['verbs-mc']('читаем', cohort, 0);
      await new Promise(resolve => setTimeout(resolve));
      return window.generated;
    });
    expect(generated).toContain('читать+V+Impf+TV+Prs+Sg1');
  });
});

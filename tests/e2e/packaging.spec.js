// E2E conventions, shared helpers, and flakiness notes: see ./README.md
// (tests/e2e/README.md). Read it before adding or changing tests.
//
// The store package (scripts/package_files.py, used by build_zip.sh) holds only
// git-tracked files plus the runtime models, and the store manifest exposes the
// models only to the live website (fonts go to every page RLTK annotates). No browser and no network needed.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '../..');
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
// The package list, without the script's own check for missing references.
const packageList = () => run('python3', ['-c',
  'import sys; sys.path.insert(0, "scripts"); import package_files; print("\\n".join(package_files.package_files()))',
]).trim().split('\n');

const MODELS = [
  'analyser-gt-desc-L2.hfstol', 'disambiguator.cg3', 'g2p.hfstol',
  'generator-gt-norm.accented.hfstol', 'generator-gt-norm.hfstol',
].map(m => 'src/rltk/resources/models/' + m);

test.describe('Store package', () => {
  test('lists only tracked files plus the runtime models', () => {
    const files = packageList();
    const tracked = new Set(run('git', ['ls-files']).trim().split('\n'));
    const untracked = files.filter(f =>
      !tracked.has(path.relative(ROOT, fs.realpathSync(path.join(ROOT, f)))) && !MODELS.includes(f));

    expect(untracked).toEqual([]);
    expect(files).toEqual(expect.arrayContaining([...MODELS, 'src/manifest.json', 'src/rltk/background.js']));
    expect(files.filter(f => /RLTK-dev-|\.csv$|\/README|\/models\/old\//.test(f))).toEqual([]);
  });

  test('includes every file the extension loads by name', () => {
    const files = packageList();
    const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const all = (re, text) => [...text.matchAll(re)].map(m => m[1]);

    const manifest = JSON.parse(read('src/manifest.json'));
    const refs = [
      manifest.background.service_worker, manifest.side_panel.default_path, manifest.options_ui.page,
      // The store manifest uses RLTK-*.png in place of the dev icons.
      ...[...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)]
        .map(i => i.replace('RLTK-dev-', 'RLTK-')),
    ];
    const background = read('src/rltk/background.js');
    refs.push(...all(/importScripts\('([^']+)'\)/g, background).map(f => 'rltk/' + f));
    refs.push(...all(/'(rltk\/[^']+)'/g, background));
    const contentScripts = /CONTENT_SCRIPT_FILES: \[([^\]]*)\]/.exec(read('src/rltk/utils/routes.js'))[1];
    refs.push(...all(/'([^']+)'/g, contentScripts).map(f => 'rltk/' + f));
    for (const page of refs.filter(r => r.endsWith('.html'))) {
      const html = read('src/' + page);
      refs.push(...all(/<(?:script[^>]*src|link[^>]*href)="([^"]+)"/g, html)
        .map(f => path.posix.join(path.posix.dirname(page), f)));
    }

    const missing = [...new Set(refs)].map(r => 'src/' + r).filter(r => !files.includes(r));
    for (const { resources } of manifest.web_accessible_resources) {
      for (const pattern of resources) {
        const re = new RegExp('^src/' + pattern.replace(/\./g, '\\.').replace(/\*/g, '[^/]*') + '$');
        if (!files.some(f => re.test(f))) missing.push(pattern);
      }
    }
    expect(missing).toEqual([]);
    // The script that build_zip.sh runs makes the same check.
    expect(spawnSync('python3', ['scripts/package_files.py'], { cwd: ROOT }).status).toBe(0);
  });

  test('the store manifest exposes models only to the live website', ({}, testInfo) => {
    const manifest = testInfo.outputPath('manifest.json');
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'src/manifest.json'), manifest);
    run('python3', ['scripts/prepare_store_manifest.py', manifest]);
    const resources = JSON.parse(fs.readFileSync(manifest, 'utf8')).web_accessible_resources;
    expect(resources.map(r => [r.resources[0], r.matches])).toEqual([
      ['rltk/resources/models/*.hfstol', ['https://reynoldsnlp.github.io/*']],
      ['rltk/fonts/*.woff2', ['<all_urls>']],
    ]);
  });
});

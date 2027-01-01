// Run against source or packaged viewers with a disposable Sheet1.ngchm fixture.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [viewerRoot, viewerPage, fixture] = process.argv.slice(2);
assert.ok(viewerRoot && viewerPage && fixture,
  'Usage: node label-search-smoke.mjs VIEWER_ROOT VIEWER_PAGE SHEET1_NGCHM');
const embedded = viewerPage === 'embed.html'; // Use the packaged NGCHM directory as VIEWER_ROOT.
const base64 = embedded ? (await readFile(fixture)).toString('base64') : null;
const require = createRequire(resolve(process.env.PLAYWRIGHT_DIR || '.', 'package.json'));
const { chromium } = require('playwright');
const origin = 'http://ngchm.test';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_BIN,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const context = await browser.newContext();
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (embedded && url.pathname === '/embed.html') {
      return route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><div id="map"></div><script src="/ngchmEmbed-min.js"></script><script>embedNGCHM('#map', 'base64', ${JSON.stringify(base64)});</script>` });
    }
    const root = embedded && !['/ngchmEmbed-min.js', '/ngchmWidget-min.js'].includes(url.pathname)
      ? join(viewerRoot, 'WebContent') : viewerRoot;
    try { await route.fulfill({ path: join(root, url.pathname) }); }
    catch { await route.fulfill({ status: 404 }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/${viewerPage}`);
  const target = embedded ? await (await page.locator('#map iframe').elementHandle()).contentFrame() : page;
  assert.ok(target, 'Viewer loaded');
  if (!embedded) await target.locator('#chmFile').setInputFiles(fixture);
  await target.waitForFunction(() => window.NgChm?.DVW?.primaryMap?.canvas?.clientWidth > 0 &&
    [...document.getElementById('search_on').options].some(option => option.text === 'Exchange'));
  await target.evaluate(() => {
    const map = NgChm.MMGR.getHeatMap();
    const labels = map.actualLabels('row');
    labels.splice(0, 5, 'Tumor sample', 'Tumor', 'sample', 'Tumor sample 2', 'Gene [A], v1; P|Q');
  });
  for (const mode of ['Labels', 'Exchange']) {
    await target.locator('#search_on').selectOption({ label: mode });
    const results = await target.evaluate(() => {
      const { EXEC } = NgChm;
      const request = (query, regex = false) => ({
        command: 'search', arguments: { subCommand: 'labels', rowAxis: true, string: query, regex },
      });
      const run = (input, options) => {
        const { status, error } = EXEC.execCommand(input, options);
        const selected = axis => EXEC.execCommand(`search get-selected ${axis}`).result;
        return { status, code: error?.code, row: selected('row'), column: selected('column') };
      };
      const toolbar = () => ['search_on', 'search_text', 'search_target'].map(id => document.getElementById(id).value);
      const before = toolbar();
      run('search select column 2');
      const exact = [
        'search labels --row "Tumor sample"',
        ['search', 'labels', '--row', 'Tumor sample'],
        request('tumor sample'),
        { command: 'search', arguments: { tokens: ['labels', '--row', 'Tumor sample'] } },
      ].map(input => {
        run('search select row 3');
        return run(input);
      });
      const punctuation = run(request('Gene [A], v1; P|Q'));
      const regex = run(request(String.raw`^tumor sample \d$|^sample$`, true));
      const invalid = [run(request('[', true), { parseOnly: true }), run(request('[', true))];
      return { before, after: toolbar(), exact, punctuation, regex, invalid };
    });
    const expected = (row, status = 'success', code = undefined) => ({ status, code, row, column: [2] });
    assert.deepEqual(results, {
      before: results.before,
      after: results.before,
      exact: Array(4).fill(expected([0])),
      punctuation: expected([4]),
      regex: expected([2, 3]),
      invalid: Array(2).fill(expected([2, 3], 'error', 'INVALID_SEARCH')),
    }, `${mode}: whole query matching, validation, and unchanged toolbar controls`);
  }
  await target.locator('#search_on').selectOption({ label: 'Labels' });
  await target.locator('#search_target').selectOption('Row');
  const toolbarSearch = await target.evaluate(() => {
    document.getElementById('search_text').value = 'Tumor;sample';
    NgChm.SRCH.detailSearch();
    return NgChm.EXEC.execCommand('search get-selected row').result;
  });
  assert.deepEqual(toolbarSearch, [0, 1, 2, 3], 'Toolbar keeps its legacy multi-term search');
  assert.deepEqual(errors, []);
  console.log(`${viewerPage}: exact and regex label commands, axis isolation, toolbar modes, and invalid regex passed`);
} finally {
  await browser.close();
}

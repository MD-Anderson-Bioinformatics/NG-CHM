// Chromium regression for the detail covariate value tooltip and its parent message.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [viewerRoot, viewerPage, fixture] = process.argv.slice(2);
assert.ok(viewerRoot && viewerPage && fixture,
  'Usage: node covariate-tooltip-smoke.mjs VIEWER_ROOT VIEWER_PAGE SHEET1_NGCHM');
const require = createRequire(resolve(process.env.PLAYWRIGHT_DIR || '.', 'package.json'));
const { chromium } = require('playwright');
const origin = 'http://ngchm.test';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_BIN,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/tooltip-fixture.html') {
      return route.fulfill({ contentType: 'text/html', body:
        `<iframe src="/${viewerPage}" style="width:100%;height:95vh"></iframe>` });
    }
    try { await route.fulfill({ path: join(viewerRoot, url.pathname) }); }
    catch { await route.fulfill({ status: 404 }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.inspectSwatches = root => Array.from(root.querySelectorAll('.input-color > .color-box'), swatch => ({
      color: swatch.style.backgroundColor,
      styled: swatch.hasAttribute('style'),
      text: swatch.closest('tr').cells[1].textContent.trim(),
    }));
    window.addEventListener('message', event => {
      if (event.origin !== location.origin || event.data?.msg !== 'ShowCovarDetail') return;
      const table = document.createElement('table');
      table.innerHTML = event.data.data;
      window.covarDetail = { id: event.data.id, swatches: window.inspectSwatches(table) };
    });
  });
  await page.goto(`${origin}/tooltip-fixture.html`);
  const frame = page.frame({ url: `${origin}/${viewerPage}` });
  assert.ok(frame, 'Viewer iframe loaded');
  await frame.locator('#chmFile').setInputFiles(fixture);
  await frame.waitForFunction(() => window.NgChm?.DVW?.primaryMap?.canvas?.clientWidth > 0 &&
    NgChm.DVW.primaryMap.heatMap.getAxisCovariateData('col')?.Exchange?.values?.length);

  async function openTooltip({ forward = false, invalid = false, continuous = false } = {}) {
    return frame.evaluate(({ forward, invalid, continuous }) => {
      const { DEV, DET, DVW, UHM } = NgChm;
      const item = DVW.primaryMap;
      const covariate = item.heatMap.getAxisCovariateConfig('col').Exchange;
      const data = item.heatMap.getAxisCovariateData('col').Exchange;
      const originalMap = covariate.color_map;
      const originalValues = data.values;
      if (continuous) {
        covariate.color_map = {
          type: 'continuous', colors: ['#000000', '#ffffff'], thresholds: [0, 9], missing: originalMap.missing,
        };
        data.values = originalValues.map((_, index) => index % 10);
      }
      // Try ordinary invalid color names after drawing, so only the tooltip consumes them.
      if (invalid) {
        covariate.color_map = { ...originalMap, colors: ['not-a-color', ...originalMap.colors.slice(1)], missing: 'not-a-color' };
      }
      item.offsetX = DET.getRowClassPixelWidth(item) + 1;
      item.offsetY = DET.getColClassPixelHeight(item) / 2;
      item.pageX = 50;
      item.pageY = 50;
      UHM.postMapDetails = forward;
      UHM.postMapToWhom = location.origin;
      UHM.postID = 'tooltip-fixture';
      try {
        DEV.userHelpOpen(item);
        const table = document.getElementById('helpTable');
        return table ? window.inspectSwatches(table) : [];
      } finally {
        covariate.color_map = originalMap;
        data.values = originalValues;
      }
    }, { forward, invalid, continuous });
  }

  function checkSwatches(swatches, invalid) {
    assert.equal(swatches.length, 6);
    assert.match(swatches[0].text, /^BATS \(n = \d+, \d+\.\d{2}%\)$/);
    assert.match(swatches.at(-1).text, /^Missing \(n = \d+, \d+\.\d{2}%\)$/);
    assert.equal(swatches[1].color, 'rgb(174, 199, 232)');
    assert.equal(swatches[0].color, invalid ? '' : 'rgb(31, 119, 180)');
    assert.equal(swatches.at(-1).color, invalid ? '' : 'rgb(179, 179, 179)');
    assert.equal(swatches[0].styled, !invalid, 'Invalid category colors leave no inline style');
    assert.equal(swatches.at(-1).styled, !invalid, 'Invalid missing colors leave no inline style');
  }

  checkSwatches(await openTooltip(), false);
  checkSwatches(await openTooltip({ invalid: true }), true);
  const continuous = await openTooltip({ continuous: true });
  assert.equal(continuous.length, 11);
  assert.match(continuous[0].text, /^<= 0\.0000 \(n = \d+, \d+\.\d{2}%\)$/);
  assert.equal(continuous[0].color, 'rgb(0, 0, 0)');
  assert.equal(continuous[9].color, 'rgb(255, 255, 255)');
  assert.equal(continuous[10].color, 'rgb(179, 179, 179)');
  assert.deepEqual(await openTooltip({ invalid: true, forward: true }), []);
  const detail = await (await page.waitForFunction(() => window.covarDetail)).jsonValue();
  assert.equal(detail.id, 'tooltip-fixture');
  checkSwatches(detail.swatches, true);
  assert.deepEqual(errors, []);
  console.log(`${viewerPage}: covariate tooltip swatches, invalid colors, counts, and parent forwarding passed`);
} finally {
  await browser.close();
}

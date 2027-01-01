// Chromium regression for incidental detection and the incomplete-copy decision.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [viewerRoot, viewerPage, fixture] = process.argv.slice(2);
assert.ok(viewerRoot && viewerPage && fixture, 'Usage: missing-tiles-smoke.mjs VIEWER_ROOT VIEWER_PAGE SHEET1_NGCHM');
const require = createRequire(resolve(process.env.PLAYWRIGHT_DIR || '.', 'package.json'));
const { chromium } = require('playwright');
const zip = createRequire(import.meta.url)('../../NGCHM/WebContent/javascript/lib/zip.min.js');
zip.configure({ useWebWorkers: false });
const seed = new Blob([await readFile(fixture)]);

async function variant(level) {
  const reader = new zip.ZipReader(new zip.BlobReader(seed));
  const writer = new zip.ZipWriter(new zip.BlobWriter());
  const twoLayers = ['alternate-thumbnail', 'inactive-thumbnail', 'flick-cache', 'late-fallback'].includes(level);
  const cloneDetail = ['flick-cache', 'short-detail', 'late-fallback'].includes(level);
  for (const entry of await reader.getEntries()) {
    if (entry.filename.endsWith('/tn/tn.1.1.tile')) {
      if (level === 'tn') continue;
      const tile = await entry.getData(new zip.Uint8ArrayWriter());
      const bytes = level === 'short-thumbnail' ? tile.subarray(0, -4) : tile;
      await writer.add(entry.filename, new zip.Uint8ArrayReader(bytes));
      if (level === 'flick-cache' || level === 'late-fallback') {
        await writer.add(entry.filename.replace('/dl1/', '/dl2/'), new zip.Uint8ArrayReader(tile));
        await writer.add(entry.filename.replace('/dl1/tn/tn.', '/dl2/d/d.'), new zip.Uint8ArrayReader(tile));
      }
      if (level === 'late-fallback') {
        for (const layer of ['dl1', 'dl2']) {
          const summary = entry.filename.replace('/dl1/tn/tn.', `/${layer}/s/s.`);
          await writer.add(summary, new zip.Uint8ArrayReader(new Uint8Array(tile.byteLength)));
        }
      }
      if (level === 'short-detail') {
        await writer.add(entry.filename.replace('/tn/tn.', '/d/d.'), new zip.Uint8ArrayReader(tile.subarray(0, -4)));
      }
      continue;
    }
    if (entry.directory) {
      await writer.add(entry.filename, undefined, { directory: true });
    } else if (entry.filename.endsWith('/mapConfig.json') && level !== 'tn') {
      const config = JSON.parse(await entry.getData(new zip.TextWriter()));
      const { levels, data_layer: layers } = config.data_configuration.map_information;
      if (twoLayers) {
        layers.dl2 = { ...layers.dl1, name: 'Alternate layer' };
        if (level === 'flick-cache' || level === 'late-fallback') {
          // Keep pane-size rounding from changing a cached view's covariate bars on flick.
          for (const axis of ['row', 'col']) {
            for (const bar of Object.values(config[`${axis}_configuration`].classifications)) bar.show = 'N';
          }
        }
        if (level === 'alternate-thumbnail' || level === 'inactive-thumbnail') {
          config.panel_configuration ??= {};
          config.panel_configuration.flickInfo = {
            flick1: 'dl1', flick2: 'dl2', flick_btn_state: level === 'alternate-thumbnail' ? 'flickDown' : 'flickUp',
          };
        }
      }
      if (level === 'late-fallback') levels.s = { ...levels.tn };
      const newLevel = cloneDetail ? 'd' : level;
      if (['rv', 'd'].includes(newLevel)) {
        assert.ok(levels.tn && !levels[newLevel]);
        levels[newLevel] = { ...levels.tn };
      }
      await writer.add(entry.filename, new zip.TextReader(JSON.stringify(config)));
    } else {
      await writer.add(entry.filename, new zip.BlobReader(await entry.getData(new zip.BlobWriter())));
    }
  }
  await reader.close();
  return { name: `${level}.ngchm`, mimeType: 'application/zip', buffer: Buffer.from(await (await writer.close()).arrayBuffer()) };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const origin = 'http://ngchm.test';
try {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  let apiFiles;
  let delayedSummary;
  let releaseSummary;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/fixture-api/')) {
      const args = url.searchParams;
      const map = args.get('map');
      const type = args.get('type');
      const descriptor = url.pathname.endsWith('/GetDescriptor');
      const path = descriptor ? `${map}/${type}.json` :
        `${map}/${args.get('datalayer')}/${args.get('level')}/${args.get('tile')}.tile`;
      const body = apiFiles.get(path);
      if (args.get('datalayer') === 'dl1' && args.get('level') === 's') await delayedSummary;
      return body ? route.fulfill({ body, contentType: descriptor ? 'application/json' : 'application/octet-stream' })
        : route.fulfill({ status: 404 });
    }
    try { await route.fulfill({ path: join(viewerRoot, url.pathname) }); }
    catch { await route.fulfill({ status: 404 }); }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.setDefaultNavigationTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const downloads = [];
  page.on('download', download => downloads.push(download));
  const dialog = page.locator('#msgBox');
  const notice = page.locator('.ngchm-tile-notice');

  async function open(level) {
    if (!level.startsWith('server-')) {
      await page.goto(`${origin}/${viewerPage}`);
      await page.locator('#chmFile').setInputFiles(await variant(level));
      return;
    }
    const { buffer } = await variant(level.slice('server-'.length));
    const reader = new zip.ZipReader(new zip.BlobReader(new Blob([buffer])));
    apiFiles = new Map();
    delayedSummary = level === 'server-late-fallback' ? new Promise(resolve => { releaseSummary = resolve; }) : undefined;
    for (const entry of await reader.getEntries()) {
      if (!entry.directory) apiFiles.set(entry.filename, Buffer.from(await entry.getData(new zip.Uint8ArrayWriter())));
    }
    await reader.close();
    const configPath = [...apiFiles.keys()].find(name => name.endsWith('/mapConfig.json'));
    // Keep the fixture read-only so the test never attempts Save original.
    const config = JSON.parse(apiFiles.get(configPath));
    config.data_configuration.map_information.read_only = 'Y';
    apiFiles.set(configPath, Buffer.from(JSON.stringify(config)));
    const map = configPath.slice(0, -'/mapConfig.json'.length);
    await page.goto(`${origin}/${viewerPage}?map=${encodeURIComponent(map)}&api=/fixture-api`);
  }
  async function waitForDisplay() {
    await page.waitForFunction(() => window.NgChm?.DVW?.primaryMap?.canvas?.clientWidth > 0);
  }
  async function save() {
    await page.locator('#menuSave').evaluate(button => button.click());
    await dialog.getByRole('button', { name: 'Save to .ngchm', exact: true }).click();
    await dialog.getByText(/missing 1 required tile/).waitFor();
  }

  await open('rv');
  await waitForDisplay();
  assert.equal(await notice.count(), 0, 'An unrequested tile must not delay or warn on first display');
  // Synthetic maps exercise simultaneous independent failures without requiring
  // a multi-map viewer fixture or triggering any tile network requests.
  await page.evaluate(() => {
    window.noticeMaps = [{ mapName: 'Synthetic Alpha' }, { mapName: 'Synthetic Beta' }];
    window.noticeJobs = [
      { tileCacheName: 'dl1.d.1.1', tileName: 'd.1.1', layer: 'dl1', level: 'd' },
      { tileCacheName: 'dl2.d.2.3', tileName: 'd.2.3', layer: 'dl2', level: 'd' },
    ];
    NgChm.UHM.reportTileProblem(noticeMaps[0], noticeJobs[0], 'missing');
    NgChm.UHM.reportTileProblem(noticeMaps[1], noticeJobs[1], 'missing');
  });
  assert.equal(await notice.count(), 2);
  const alpha = notice.filter({ hasText: 'Synthetic Alpha' });
  const beta = notice.filter({ hasText: 'Synthetic Beta' });
  async function assertVisibleAndSeparate() {
    assert.equal(await alpha.isVisible(), true);
    assert.equal(await beta.isVisible(), true);
    const a = await alpha.boundingBox(), b = await beta.boundingBox();
    assert.ok(a && b && (a.y + a.height <= b.y || b.y + b.height <= a.y),
      `map notices must not overlap: ${JSON.stringify({ a, b })}`);
  }
  await assertVisibleAndSeparate();
  await alpha.locator('summary').click();
  assert.match(await alpha.innerText(), /dl1\/d\.1\.1/);
  assert.doesNotMatch(await alpha.innerText(), /dl2\/d\.2\.3/);
  assert.equal(await beta.locator('div').isVisible(), false);
  await beta.locator('summary').click();
  assert.match(await beta.innerText(), /dl2\/d\.2\.3/);
  await assertVisibleAndSeparate();
  await page.evaluate(() => NgChm.UHM.reportTileProblem(noticeMaps[0], noticeJobs[0], 'missing'));
  assert.match(await alpha.innerText(), /1 missing tile/);
  await page.setViewportSize({ width: 320, height: 500 });
  await assertVisibleAndSeparate();
  for (const box of [await alpha.boundingBox(), await beta.boundingBox()]) {
    assert.ok(box.x >= 0 && box.x + box.width <= 320, 'notice fits narrow viewport');
  }
  await page.evaluate(() => NgChm.UHM.resolveTileProblem(noticeMaps[0], noticeJobs[0]));
  assert.equal(await notice.count(), 1, 'resolving one map preserves the other notice');
  assert.equal(await beta.isVisible(), true);
  await page.evaluate(() => NgChm.UHM.resetTileNotices());
  assert.equal(await notice.count(), 0, 'reset removes all notices');
  await page.evaluate(() => NgChm.UHM.reportTileProblem(noticeMaps[0], noticeJobs[0], 'missing'));
  assert.equal(await notice.count(), 1, 'a single map can report again after reset');
  assert.equal(await alpha.isVisible(), true);
  await page.evaluate(() => {
    for (let i = 0; i < 20; i++) {
      NgChm.UHM.reportTileProblem({ mapName: `Extra ${i}` }, noticeJobs[0], 'missing');
    }
  });
  const stackMetrics = await page.locator('.ngchm-tile-notice-stack').evaluate(element => {
    const before = element.scrollTop;
    element.scrollTop = element.scrollHeight;
    return { client: element.clientHeight, scroll: element.scrollHeight, before, after: element.scrollTop,
      top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom };
  });
  assert.ok(stackMetrics.scroll > stackMetrics.client && stackMetrics.after > stackMetrics.before,
    'overflowing notices remain scrollable');
  assert.ok(stackMetrics.top >= 0 && stackMetrics.bottom <= 500 && stackMetrics.client <= 250,
    'notice stack remains bounded inside the narrow viewport');
  await page.evaluate(() => NgChm.UHM.resetTileNotices());
  assert.equal(await page.locator('.ngchm-tile-notice-stack').count(), 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => NgChm.MMGR.getHeatMap().setUnAppliedChanges(true));
  await save();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(downloads.length, 0);
  await save();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save incomplete copy', exact: true }).click();
  const copy = await downloaded;
  assert.match(copy.suggestedFilename(), /-incomplete\.ngchm$/);
  assert.equal(await copy.failure(), null);
  assert.equal(await page.evaluate(() => NgChm.MMGR.getHeatMap().getUnAppliedChanges()), true);
  await dialog.getByText('Incomplete NG-CHM copy saved', { exact: true }).waitFor();

  await open('d');
  await waitForDisplay();
  assert.equal(await notice.count(), 0);
  await page.evaluate(() => NgChm.UHM.messageBoxCancel());
  await page.locator('[data-title="Set normal mode"]').click();
  await notice.getByText(/missing tile/i).waitFor();
  assert.equal(await notice.count(), 1);
  await page.locator('.ngchm-tile-view-warning').getByText(/lower resolution/i).waitFor();

  await open('tn');
  await dialog.getByText('Requested Heat Map Not Loaded', { exact: true }).waitFor().catch(async error => {
    console.error({ dialog: await dialog.innerText(), errors });
    throw error;
  });
  assert.match(await dialog.innerText(), /thumbnail tile is missing/i);
  const followups = {
    'alternate-thumbnail': async () => {
      await page.waitForFunction(() => NgChm.MMGR.getHeatMap()?.getCurrentDL() === 'dl2');
      await dialog.getByText(/thumbnail tile is missing/i).waitFor();
    },
    'inactive-thumbnail': async () => {
      await waitForDisplay();
      await notice.getByText(/missing tile/i).waitFor();
      await page.waitForFunction(() => NgChm.MMGR.getHeatMap().initialized);
      assert.equal(await dialog.getByText(/thumbnail tile is missing/i).count(), 0);
    },
    'flick-cache': async () => {
      await waitForDisplay();
      await page.evaluate(() => NgChm.UHM.messageBoxCancel());
      await page.locator('[data-title="Set normal mode"]').click();
      const badge = page.locator('.detail_chm .ngchm-tile-view-warning');
      await badge.waitFor();
      const flick = () => page.locator('#flick_btn').evaluate(button => button.click());
      await flick();
      await page.waitForFunction(() => {
        const view = NgChm.DVW.primaryMap?.detailHeatMapAccessWindow;
        return view?.win.layer === 'dl2' && view.allTilesAvailable();
      });
      await badge.waitFor({ state: 'hidden' });
      const before = await page.evaluate(() => NgChm.DVW.primaryMap.detailHeatMapValidator.dl1);
      assert.ok(before, 'dl1 has a cached render');
      await flick();
      await badge.waitFor();
      assert.equal(await page.evaluate(() => NgChm.DVW.primaryMap.detailHeatMapValidator.dl1), before);
      await flick();
      await badge.waitFor({ state: 'hidden' });
    },
    'short-thumbnail': async () => {
      await dialog.getByText(/thumbnail tile could not be loaded/i).waitFor();
      await notice.getByText(/tile load failure/i).waitFor();
      assert.equal(await page.evaluate(() => NgChm.MMGR.getHeatMap().initialized), false);
    },
    'short-detail': async () => {
      await waitForDisplay();
      assert.equal(await notice.count(), 0);
      await page.evaluate(() => NgChm.UHM.messageBoxCancel());
      await page.locator('[data-title="Set normal mode"]').click();
      await notice.getByText(/tile load failure/i).waitFor();
      await page.locator('.detail_chm .ngchm-tile-view-warning').waitFor();
    },
  };
  followups['server-late-fallback'] = async () => {
    try {
      await waitForDisplay();
      await page.locator('[data-title="Set normal mode"]').click();
      await page.locator('.detail_chm .ngchm-tile-view-warning').waitFor();
      const flick = () => page.locator('#flick_btn').evaluate(button => button.click());
      await flick();
      await page.waitForFunction(() => {
        const view = NgChm.DVW.primaryMap?.detailHeatMapAccessWindow;
        return view?.win.layer === 'dl2' && view.allTilesAvailable();
      });
      assert.ok(await page.evaluate(() => NgChm.DVW.primaryMap.detailHeatMapValidator.dl1));
      releaseSummary();
      await page.waitForFunction(() => NgChm.MMGR.getHeatMap().tileCache.haveTileData('dl1.s.1.1'));
      assert.equal(await page.evaluate(() => NgChm.DVW.primaryMap.detailHeatMapValidator.dl1 === ''), true,
        'a fallback tile arriving for the inactive layer must invalidate its cached detail pixels');
      await flick();
      await page.waitForFunction(() => NgChm.DVW.primaryMap.detailHeatMapAccessWindow?.win.layer === 'dl1' &&
        NgChm.DVW.primaryMap.detailHeatMapValidator.dl1 !== '');
    } finally { releaseSummary?.(); }
  };
  followups['server-short-thumbnail'] = followups['short-thumbnail'];
  followups['server-short-detail'] = followups['short-detail'];
  const failed = [];
  const cases = process.env.NGCHM_TILE_CASES?.split(',') || Object.keys(followups);
  for (const name of cases) {
    const verify = followups[name];
    try {
      await open(name);
      await verify();
      console.log(`${viewerPage}: ${name} passed`);
    } catch (error) { failed.push(new Error(name, { cause: error })); }
  }
  if (failed.length) throw new AggregateError(failed, 'Tile follow-up browser regressions');
  assert.deepEqual(errors, []);
  console.log(`${viewerPage}: no startup scan, missing-detail notice and badge, missing thumbnail error, cancel/retry and explicit incomplete copy passed`);
} finally {
  await browser.close();
}

// Exercise the migration guide's actual handler in a real plugin iframe and viewer.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [viewerRoot, viewerPage, fixture, mode = 'current'] = process.argv.slice(2);
assert.ok(viewerRoot && viewerPage && fixture && ['current', 'legacy'].includes(mode),
  'Usage: plugin-export-smoke.mjs VIEWER_ROOT VIEWER_PAGE SHEET1_NGCHM [current|legacy]');
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || '.', 'package.json'))('playwright');
const zip = createRequire(import.meta.url)('../../NGCHM/WebContent/javascript/lib/zip.min.js');
zip.configure({ useWebWorkers: false });
const guide = await readFile(new URL('../../NGCHM/Documentation/plugin-save-state-migration.md', import.meta.url), 'utf8');
const handler = guide.match(/```js\n([\s\S]+?)\n```/)[1];
const origin = 'http://ngchm.test';
const pluginName = 'Fixture plugin state';
const pluginPath = '/fixture-plugin.html';
const pluginHTML = `<!doctype html><script>
${handler}
let zoom = 1;
let requests = [];
let replies = [];
let pending = [];
let restored;
const nonce = new URLSearchParams(location.search).get('nonce');
function sendToViewer(message) {
  replies.push(message.vanodi);
  parent.postMessage(message, location.origin);
}
addEventListener('message', event => {
  if (event.source !== parent || event.origin !== location.origin) return;
  const msg = event.data?.vanodi;
  if (msg?.nonce !== nonce) return;
  if (msg.op === 'requestForPluginData') {
    requests.push(msg);
    replyWithPluginState(msg, () => {
      const current = { zoom };
      return new Promise(resolve => pending.push(() => resolve(current)));
    }, sendToViewer);
  } else if (msg.op === 'savedPluginData') {
    restored = msg.dataFromPlugin;
  }
});
parent.postMessage({ vanodi: { nonce, op: 'register', name: ${JSON.stringify(pluginName)}, axes: [], options: [] } }, location.origin);
</script>`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === pluginPath) return route.fulfill({ body: pluginHTML, contentType: 'text/html' });
    try { await route.fulfill({ path: join(viewerRoot, url.pathname) }); }
    catch { await route.fulfill({ status: 404 }); }
  });
  const page = await context.newPage();
  const errors = [];
  const downloads = [];
  page.on('download', event => downloads.push(event));
  page.on('pageerror', error => errors.push(error.message));
  const dialog = page.locator('#msgBox');
  const iframe = page.locator(`iframe[title="${pluginName}"]`);
  page.setDefaultTimeout(8000);

  async function open(file) {
    await page.goto(`${origin}/${viewerPage}`);
    await page.evaluate(({ pluginName, pluginPath }) => {
      NgChm.LNK.registerPanePlugin({ name: pluginName, src: pluginPath });
    }, { pluginName, pluginPath });
    await page.locator('#chmFile').setInputFiles(file);
    await page.waitForFunction(() => NgChm.MMGR.getHeatMap()?.initialized);
  }
  async function fixtureFrame() {
    await iframe.waitFor({ state: 'attached' });
    return (await iframe.elementHandle()).contentFrame();
  }
  async function startSave() {
    await page.locator('#menuSave').evaluate(button => button.click());
    await dialog.getByRole('button', { name: 'Save to .ngchm', exact: true }).click();
  }
  async function readDownload(download) {
    const file = await download.path();
    const bytes = await readFile(file);
    const reader = new zip.ZipReader(new zip.BlobReader(new Blob([bytes])));
    try {
      const entry = (await reader.getEntries()).find(ent => ent.filename.endsWith('/mapConfig.json'));
      return { file, config: JSON.parse(await entry.getData(new zip.TextWriter())) };
    } finally { await reader.close(); }
  }

  await open(fixture);
  const paneId = await page.evaluate((name) => {
    const { Pane, LNK } = NgChm;
    const { child2 } = Pane.splitPane(false, Pane.findPaneLocation(document.querySelector('.pane')));
    const plugin = LNK.getPanePlugins().find(plugin => plugin.name === name);
    LNK.switchPaneToPlugin(Pane.findPaneLocation(child2), plugin);
    return child2.id;
  }, pluginName);
  let frame = await fixtureFrame();
  await page.waitForFunction(id => NgChm.MMGR.getHeatMap().mapConfig.panel_configuration?.[id]?.type === 'plugin', paneId);
  await page.evaluate(async () => {
    const nonce = document.querySelector('iframe[data-nonce]').dataset.nonce;
    await NgChm.LNK.initializePanePlugin(nonce, { axes: [] });
  });
  await startSave();
  await frame.waitForFunction(() => requests.length === 1);
  const first = await frame.evaluate(expected => {
    const id = requests[0].requestId;
    if ((typeof id === 'string') !== expected) throw new Error('unexpected requestId contract');
    return id;
  }, mode === 'current');
  const gotFirst = page.waitForEvent('download');
  await frame.evaluate(() => pending.shift()());
  const a = await readDownload(await gotFirst);
  assert.deepEqual(a.config.panel_configuration[paneId].dataFromPlugin, { zoom: 1 });
  assert.equal(await frame.evaluate(() => Object.hasOwn(replies[0], 'requestId')), mode === 'current');
  await dialog.getByText(/just saved a heat map/i).waitFor();
  await page.evaluate(() => NgChm.UHM.messageBoxCancel());

  if (mode === 'current') {
    await frame.evaluate(() => { zoom = 2; });
    await startSave();
    await frame.waitForFunction(() => requests.length === 2);
    // Replace the shared progress dialog through the actual About handler.
    await page.locator('#aboutButton').evaluate(button => button.click());
    await dialog.getByText(/version/i).first().waitFor();
    await page.evaluate(() => NgChm.UHM.messageBoxCancel());
    assert.equal(downloads.length, 1);

    await frame.evaluate(() => { zoom = 3; });
    await startSave();
    await frame.waitForFunction(() => requests.length === 3);
    const retryId = await frame.evaluate(() => requests.at(-1).requestId);
    assert.notEqual(first, retryId);
    await frame.evaluate(() => pending.shift()()); // Release the cancelled save's reply first.
    assert.equal(await frame.evaluate(() => replies.at(-1).pluginData.zoom), 2);
    assert.equal(await dialog.getByText('Saving NG-CHM', { exact: true }).isVisible(), true);
    assert.equal(downloads.length, 1);
  } else {
    // Start a fresh old-viewer session to avoid that viewer's cached-reply shortcut.
    await open({ name: 'first-round-trip.ngchm', mimeType: 'application/zip', buffer: await readFile(a.file) });
    frame = await fixtureFrame();
    await frame.waitForFunction(() => restored?.zoom === 1);
    await frame.evaluate(() => { zoom = 3; });
    await startSave();
    await frame.waitForFunction(() => requests.length === 1 && !Object.hasOwn(requests[0], 'requestId'));
  }
  const gotLast = page.waitForEvent('download');
  await frame.evaluate(() => pending.shift()());
  const b = await readDownload(await gotLast);
  assert.deepEqual(b.config.panel_configuration[paneId].dataFromPlugin, { zoom: 3 });
  await open({ name: 'round-trip.ngchm', mimeType: 'application/zip', buffer: await readFile(b.file) });
  const restoredFrame = await fixtureFrame();
  await restoredFrame.waitForFunction(() => restored?.zoom === 3);
  assert.deepEqual(errors, []);
  console.log(`${mode} (${viewerPage}): request/reply, downloaded descriptor and plugin restore passed`);
} finally {
  await browser.close();
}

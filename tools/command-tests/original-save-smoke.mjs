// Run against the packaged server viewer and real servlets on a disposable loopback server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [viewerRoot, fixture] = process.argv.slice(2);
assert.ok(viewerRoot && fixture, 'Usage: original-save-smoke.mjs PACKAGED_SERVER_DIR SHEET1_NGCHM');
const pageHTML = await readFile(join(viewerRoot, 'chm.html'), 'utf8');
const customPath = pageHTML.match(/data-ngchm-custom-file=['"]([^'"]+)['"]/i)?.[1];
assert.ok(customPath, 'Packaged viewer specifies its customization script');
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || '.', 'package.json'))('playwright');
const zip = createRequire(import.meta.url)('../../NGCHM/WebContent/javascript/lib/zip.min.js');
zip.configure({ useWebWorkers: false });
const guide = await readFile(new URL('../../NGCHM/Documentation/plugin-save-state-migration.md', import.meta.url), 'utf8');
const handler = guide.match(/```js\n([\s\S]+?)\n```/)[1];
const pluginName = 'Original save fixture';
const pluginPath = '/original-save-fixture.html';
const pluginHTML = `<!doctype html><script>
${handler}
const nonce = new URLSearchParams(location.search).get('nonce');
let zoom = 1, pending = [], ids = [], restored;
function send(message) { parent.postMessage(message, location.origin); }
addEventListener('message', event => {
  const msg = event.data?.vanodi;
  if (event.source !== parent || event.origin !== location.origin || msg?.nonce !== nonce) return;
  if (msg.op === 'requestForPluginData') {
    ids.push(msg.requestId);
    const current = { zoom };
    replyWithPluginState(msg, () => new Promise(resolve => pending.push(() => resolve(current))), send);
  } else if (msg.op === 'savedPluginData') restored = msg.dataFromPlugin;
});
send({ vanodi: { nonce, op: 'register', name: ${JSON.stringify(pluginName)}, axes: [], options: [] } });
</script>`;
const work = await mkdtemp(join(tmpdir(), 'ngchm-original-smoke.'));
const id = 'Writable & Co';
const readonly = 'Read only';
const mapDir = join(work, id);
const readOnlyDir = join(work, readonly);
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
let browser, launcher, serverExit;
try {
  const entries = new Map();
  const archive = new zip.ZipReader(new zip.BlobReader(new Blob([await readFile(fixture)])));
  try {
    for (const entry of await archive.getEntries()) {
      if (entry.directory) continue;
      const parts = entry.filename.split('/');
      assert.ok(parts.length > 1 && parts.every(part => part && part !== '..' && part !== '.' && !part.includes('\\')));
      const relative = parts.slice(1).join('/');
      assert.ok(!entries.has(relative));
      const bytes = await entry.getData(new zip.Uint8ArrayWriter());
      entries.set(relative, Buffer.from(bytes));
      const path = join(mapDir, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
  } finally { await archive.close(); }
  const configPath = join(mapDir, 'mapConfig.json');
  const config = JSON.parse(entries.get('mapConfig.json'));
  config.data_configuration.map_information.read_only = 'N';
  await writeFile(configPath, JSON.stringify(config));
  await cp(mapDir, readOnlyDir, { recursive: true });
  config.data_configuration.map_information.read_only = 'Y';
  await writeFile(join(readOnlyDir, 'mapConfig.json'), JSON.stringify(config));

  launcher = spawn('bash', [fileURLToPath(new URL('run-server-save-tests.sh', import.meta.url)), '--serve', resolve(viewerRoot), work],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  serverExit = once(launcher, 'close');
  const lines = createInterface({ input: launcher.stdout });
  const origin = await new Promise((resolvePort, reject) => {
    const timeout = setTimeout(() => reject(new Error('Loopback server did not start')), 30_000);
    lines.on('line', line => {
      const port = /^PORT=(\d+)$/.exec(line)?.[1];
      if (port) { clearTimeout(timeout); resolvePort(`http://127.0.0.1:${port}`); }
    });
    serverExit.then(() => { clearTimeout(timeout); reject(new Error('Loopback server exited before announcing its port')); }, reject);
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  let nextResponseGate, legacyReader = false;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (legacyReader && url.pathname === '/GetDescriptors') return route.fulfill({ status: 404 });
    if (url.pathname === pluginPath) return route.fulfill({ body: pluginHTML, contentType: 'text/html' });
    if (url.pathname === new URL(customPath, origin).pathname) return route.fulfill({ contentType: 'application/javascript',
      body: `NgChm.LNK.registerPanePlugin(${JSON.stringify({ name: pluginName, src: pluginPath })});` });
    if (url.pathname === '/SaveMapDescriptors' && nextResponseGate) {
      const gate = nextResponseGate;
      nextResponseGate = undefined;
      const response = await route.fetch();
      gate.submitted();
      await gate.release;
      return route.fulfill({ response });
    }
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [], posts = [];
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/SaveMapDescriptors') posts.push(request);
  });
  const dialog = page.locator('#msgBox');
  const iframe = page.locator(`iframe[title="${pluginName}"]`);
  const open = async mapId => {
    await page.goto(`${origin}/chm.html?api=/&map=${encodeURIComponent(mapId)}`);
    await page.waitForFunction(() => NgChm.MMGR.getHeatMap()?.initialized && document.querySelector('.pane'));
  };
  const frameForPlugin = async () => (await iframe.elementHandle()).contentFrame();
  const openSave = () => page.locator('#menuSave').evaluate(button => button.click());
  const clickSave = () => dialog.getByRole('button', { name: 'Save original', exact: true }).click();
  const descriptor = async type => {
    const response = await fetch(`${origin}/GetDescriptor?map=${encodeURIComponent(id)}&type=${type}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  async function acknowledged(click, expectedMessage) {
    const wait = page.waitForResponse(response => new URL(response.url()).pathname === '/SaveMapDescriptors');
    await click();
    const response = await wait;
    assert.equal(new URL(response.url()).searchParams.get('map'), id);
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), 'true');
    if (expectedMessage) {
      await dialog.getByText(expectedMessage).waitFor();
    } else {
      try { await dialog.waitFor({ state: 'hidden' }); }
      catch (error) { throw new Error(`Save acknowledgement left the dialog open: ${await dialog.innerText()}`, { cause: error }); }
    }
    const payload = response.request().postDataJSON();
    const revision = await response.headerValue('x-ngchm-revision');
    assert.match(payload.revision, /^[0-9a-f]{64}$/, 'POST requires the loaded descriptor revision');
    assert.match(revision, /^[0-9a-f]{64}$/, 'save acknowledgement supplies the new revision');
    return { payload, revision };
  }

  await open(id);
  await page.waitForFunction(name => NgChm.LNK.getPanePlugins().some(plugin => plugin.name === name), pluginName);
  const paneId = await page.evaluate(name => {
    const { Pane, LNK } = NgChm;
    const { child2 } = Pane.splitPane(false, Pane.findPaneLocation(document.querySelector('.pane')));
    LNK.switchPaneToPlugin(Pane.findPaneLocation(child2), LNK.getPanePlugins().find(plugin => plugin.name === name));
    return child2.id;
  }, pluginName);
  const frame = await frameForPlugin();
  await page.waitForFunction(id => NgChm.MMGR.getHeatMap().mapConfig.panel_configuration?.[id]?.type === 'plugin', paneId);
  await page.evaluate(() => NgChm.LNK.initializePanePlugin(document.querySelector('iframe[data-nonce]').dataset.nonce, { axes: [] }));
  const edit = await page.evaluate(() => NgChm.EXEC.execCommand('covar set --all --column Exchange BATS'));
  assert.equal(edit.status, 'success', JSON.stringify(edit));
  const beforeFirst = posts.length; // The fixture can have made a separate startup compatibility write.
  await openSave();
  await clickSave();
  await frame.waitForFunction(() => ids.length === 1);
  assert.equal(posts.length, beforeFirst, 'the interactive POST must wait for the current plugin reply');
  const first = await acknowledged(() => frame.evaluate(() => pending.shift()()));
  assert.ok(first.payload.mapData);
  assert.deepEqual((await descriptor('mapConfig')).panel_configuration[paneId].dataFromPlugin, { zoom: 1 });
  assert.ok((await descriptor('mapData')).col_data.classifications.Exchange.values.every(value => value === 'BATS'));
  const persistedData = await readFile(join(mapDir, 'mapData.json'));

  await frame.evaluate(() => { zoom = 2; });
  const beforeSecond = posts.length;
  await openSave();
  await clickSave();
  await dialog.getByText(/Still waiting for: Original save fixture/).waitFor();
  await frame.evaluate(() => pending.shift()());
  await dialog.getByText(/All plugins have now returned/).waitFor();
  assert.equal(posts.length, beforeSecond, 'late plugin state must not dismiss the dialog or send the POST');
  assert.ok(await dialog.isVisible());
  const second = await acknowledged(clickSave);
  assert.ok(!Object.hasOwn(second.payload, 'mapData'));
  assert.equal(second.payload.revision, first.revision, 'repeat save uses the acknowledged revision');
  assert.notEqual(second.revision, first.revision, 'plugin update creates a new revision');
  assert.deepEqual(await readFile(join(mapDir, 'mapData.json')), persistedData);
  const ids = await frame.evaluate(() => ids);
  assert.ok(ids.every(id => typeof id === 'string') && new Set(ids).size === 2);
  assert.deepEqual((await descriptor('mapConfig')).panel_configuration[paneId].dataFromPlugin, { zoom: 2 });

  await open(id);
  const restoredFrame = await frameForPlugin();
  await restoredFrame.waitForFunction(() => restored?.zoom === 2);
  assert.ok(await page.evaluate(() => NgChm.MMGR.getHeatMap().getAxisCovariateData('column').Exchange.values.every(value => value === 'BATS')));

  // Change a real viewer selection after the server has written, but before the browser receives the reply.
  const submitted = deferred(), released = deferred();
  nextResponseGate = { submitted: submitted.resolve, release: released.promise };
  await openSave();
  await clickSave();
  await restoredFrame.waitForFunction(() => pending.length === 1);
  const pendingAcknowledgment = acknowledged(() => restoredFrame.evaluate(() => pending.shift()()), /Newer changes remain unsaved/);
  try {
    await Promise.race([submitted.promise, pendingAcknowledgment.then(() => assert.fail('response not held'))]);
    await page.evaluate(() => NgChm.SRCHSTATE.setAxisSearchResultsVec('row', [2]));
  } finally {
    released.resolve();
  }
  const third = await pendingAcknowledgment;
  assert.notDeepEqual(JSON.parse(third.payload.mapConfig).panel_configuration.selections.row, [2]);
  assert.ok(await page.evaluate(() => NgChm.MMGR.getHeatMap().getUnAppliedChanges()), 'newer selection remains unsaved');
  for (const [name, bytes] of entries) {
    if (name !== 'mapConfig.json' && name !== 'mapData.json') assert.deepEqual(await readFile(join(mapDir, name)), bytes, name);
  }
  assert.ok(!(await readdir(mapDir)).some(name => name.startsWith('.ngchm-save-')));
  await open(readonly);
  await openSave();
  assert.equal(await dialog.getByRole('button', { name: 'Save original', exact: true }).count(), 0);
  await dialog.getByRole('button', { name: 'Save to .ngchm', exact: true }).waitFor();
  // A viewer can still load an older API with no paired endpoint, but must not overwrite through it.
  legacyReader = true;
  await open(id);
  assert.ok(await page.evaluate(() => !NgChm.MMGR.getHeatMap().isReadOnly()));
  await openSave();
  assert.equal(await dialog.getByRole('button', { name: 'Save original', exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS packaged Save original: changed covariate data, plugin timeout and consent, server reload, newer selection stays dirty, unchanged tiles, read-only UI');
} finally {
  await browser?.close();
  launcher?.stdin.end();
  if (serverExit) await serverExit;
  await rm(work, { recursive: true, force: true });
}

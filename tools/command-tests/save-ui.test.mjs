import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const javascript = new URL('../../NGCHM/WebContent/javascript/', import.meta.url);
const zip = createRequire(javascript)('./lib/zip.min.js');
zip.configure({ useWebWorkers: false });
const mapId = 'Textile & Co';
const displayName = 'Displayed name';

function viewer({ tileNames = [`${mapId}/dl1/d/d.1.1.tile`],
  inventory = tileNames.map(filename => ({ filename, uncompressedSize: 8 })),
  levels = { d: { tile_rows: 1, tile_cols: 1, total_rows: 1, total_cols: 2, rows_per_tile: 1, cols_per_tile: 2 } },
} = {}) {
  const elements = new Map();
  const buttons = new Map();
  const requests = [];
  const downloads = [];
  const notices = [];
  const pluginRequests = [];
  const pluginFrames = [];
  let message;
  let respond;
  const messageListeners = [];
  let expirePluginDeadline;
  let deferredLoad;
  let delayNextLoad = false;
  const context = createContext({
    Blob, URL, zip, clearTimeout, console, clearInterval, AbortController, structuredClone,
    setTimeout: (fn, delay) => {
      if (delay !== 3000) return setTimeout(fn, delay);
      expirePluginDeadline = fn;
      return 0;
    },
    addEventListener(type, callback) { if (type === 'message') messageListeners.push(callback); },
    saveAs: (blob, name) => downloads.push({ blob, name }),
    fetch: (url, options) => {
      if (url.endsWith('&inventory=tiles')) {
        return Promise.resolve(Response.json(inventory));
      }
      requests.push({ url, ...options });
      return new Promise((resolve) => { respond = resolve; });
    },
    Worker: class {
      postMessage() {
        if (delayNextLoad && !deferredLoad) {
          deferredLoad = () => { delayNextLoad = false; this.postMessage(); };
          return;
        }
        this.onmessage({ data: { op: 'jsonLoaded', mapId, mapName: displayName, name: 'mapConfig',
          json: { data_configuration: { map_information: { name: displayName, read_only: 'N',
            data_layer: { dl1: {} }, levels } } } } });
        this.onmessage({ data: { op: 'jsonLoaded', mapId, mapName: displayName, name: 'mapData', json: { values: ['before'] } } });
      }
    },
    document: {
      location: { origin: 'http://viewer.test' },
      getElementById: (id) => {
        if (!elements.has(id)) elements.set(id, { addEventListener() {}, style: {},
          classList: { length: 0, add() {} }, querySelector: () => ({}) });
        return elements.get(id);
      },
      addEventListener() {},
      querySelectorAll: () => [],
      body: { appendChild() {} },
      createElement: (tag) => tag === 'IFRAME'
        ? { dataset: {}, setAttribute() {}, contentWindow: { postMessage: ({ vanodi }) => pluginRequests.push(vanodi) } }
        : { appendChild() {}, submit() {}, style: {} },
    },
  });
  context.window = context;
  const load = (name) => runInContext(readFileSync(new URL(name, javascript), 'utf8'), context, { filename: name });
  load('NgChm.js');
  const { NgChm } = context;
  const noop = () => {};
  for (const name of ['CM', 'CFG', 'MAPREP', 'SUM', 'SMM', 'PDF', 'DET', 'DEV', 'DMM', 'SRCH', 'DRAW', 'RecPanes', 'CUST', 'CMDD', 'TOUR', 'UPM']) {
    NgChm.createNS(`NgChm.${name}`);
  }
  NgChm.createNS('NgChm.EXEC', { registerMapRoute: noop });
  NgChm.createNS('NgChm.CUST', { waitForPlugins: noop });
  NgChm.createNS('NgChm.UTIL', { getDebugFlag: () => false, getKeyData: noop, setKeyData: noop,
    getNewNonce: () => `plugin${pluginFrames.length + 1}` });
  load('ColorMapManager.js');
  load('HeatMapClass.js');
  const realHeatMap = NgChm.HEAT.HeatMap.prototype;
  NgChm.createNS('NgChm.HEAT', { HeatMap: class {
    version = 0;
    savedVersion = 0;
    constructor(_name, _callbacks, _tiles, onready) { this.onready = onready; }
    addJson(name, data) {
      this[name] = data;
      if (this.mapData && this.mapConfig) this.onready();
    }
    getMapConfig() { return this.mapConfig; }
    isReadOnly() { return this.getMapInformation().read_only === 'Y'; }
    setReadOnly() { this.getMapInformation().read_only = 'Y'; }
    getMapInformation() { return this.mapConfig.data_configuration.map_information; }
    getVersion() { return this.version; }
    getUnAppliedChanges() { return this.version !== this.savedVersion; }
    setUnAppliedChanges(changed) { if (changed) this.version++; else this.savedVersion = this.version; }
    saveDataFromPluginToMapConfig(...args) { return realHeatMap.saveDataFromPluginToMapConfig.apply(this, args); }
  } });
  NgChm.createNS('NgChm.UHM', {
    closeMenu: noop, displayMessageBox: () => notices.push(message),
    getMessageTextBox: () => ({ set textContent(value) { message = value; } }),
    setMessageBoxHeader: noop, setMessageBoxText: (text) => { message = text; },
    setMessageBoxButton: (id, _opts, callback) => buttons.set(id, callback),
    showMsgBoxProgressBar: noop, msgBoxProgressMeter: () => true,
  });
  NgChm.createNS('NgChm.Pane', { paneLayout: () => ['saved pane'], registerPaneContentOption: noop });
  NgChm.createNS('NgChm.DVW', { detailMaps: [] });
  NgChm.createNS('NgChm.FLICK', { setFlickHandler: noop, getFlickSaveState: noop });
  NgChm.createNS('NgChm.SRCHSTATE', { getSearchSaveState: noop });
  load('MatrixManager.js');
  load('PluginInstanceManager.js');
  load('Linkout.js');
  const savedDialogStubs = { ...NgChm.UHM };
  load('UserHelpManager.js');
  const initMessageBox = NgChm.UHM.initMessageBox;
  Object.assign(NgChm.UHM, savedDialogStubs, {
    initMessageBox: (...args) => { buttons.clear(); return initMessageBox(...args); },
  });
  load('UI-Manager.js');
  const { MMGR } = NgChm;
  return {
    buttons, downloads, notices, requests,
    pluginRequests,
    expirePluginCollection() { expirePluginDeadline(); },
    dismissDialog() { NgChm.UHM.messageBoxCancel(); },
    replaceDialog() { NgChm.UHM.initMessageBox(); },
    addPlugin(name = 'Scatter plot') {
      const frame = NgChm.PIM.createPluginInstance('panel-plugin', { name, src: 'plugin.html' });
      const pane = { id: `pane${pluginFrames.length + 1}` };
      frame.isConnected = true;
      frame.parentElement = { parentElement: pane };
      pluginFrames.push(frame);
      const nonce = frame.dataset.nonce;
      return {
        paneId: pane.id,
        reply(pluginData, requestId) {
          const vanodi = { op: 'sendingPluginData', nonce, pluginData };
          if (requestId !== undefined) vanodi.requestId = requestId;
          for (const listener of messageListeners) listener({ source: frame.contentWindow, data: { vanodi } });
        },
      };
    },
    respondWith(response) { respond(response); },
    open: () => new Promise((resolve) => MMGR.loadWebMaps({ mapIds: [mapId], mapNames: [],
      options: { sourceType: MMGR.API_SOURCE, repository: '/api' } }, [], () => resolve(MMGR.getHeatMap()))),
    saveDialog: () => elements.get('menuSave').onclick(),
    delayLoad() { delayNextLoad = true; },
    finishLoad() { deferredLoad(); deferredLoad = undefined; },
  };
}

async function waitForRequest(requests) {
  for (let i = 0; i < 50 && !requests.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(requests.length, 1);
}

function exportArchive(request, dataOverride, includeTile = true, tileBytes = 8) {
  return archiveWithTiles(request, includeTile ? [[`${mapId}/dl1/d/d.1.1.tile`, tileBytes]] : [], dataOverride);
}

async function archiveWithTiles(request, tiles, dataOverride) {
  const { mapConfig, mapData } = JSON.parse(request.body);
  const writer = new zip.ZipWriter(new zip.BlobWriter());
  await writer.add(`${mapId}/mapConfig.json`, new zip.TextReader(mapConfig));
  if (dataOverride !== null) await writer.add(`${mapId}/mapData.json`, new zip.TextReader(dataOverride ?? mapData));
  for (const [filename, bytes] of tiles) await writer.add(filename, new zip.Uint8ArrayReader(new Uint8Array(bytes)));
  return writer.close();
}

async function finishServerExport(app, done) {
  await waitForRequest(app.requests);
  const body = await exportArchive(app.requests.shift());
  app.respondWith(new Response(body, { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
  await done;
  const reader = new zip.ZipReader(new zip.BlobReader(app.downloads.at(-1).blob));
  try {
    const entry = (await reader.getEntries()).find(entry => entry.filename === `${mapId}/mapConfig.json`);
    return JSON.parse(await entry.getData(new zip.TextWriter()));
  } finally {
    await reader.close();
  }
}

test('repeat export waits for this save and writes the matching plugin reply to the archive', async () => {
  const app = viewer();
  await app.open();
  const plugin = app.addPlugin();
  app.saveDialog();
  const firstSave = app.buttons.get('saveToNgchm')();
  const firstId = app.pluginRequests.at(-1).requestId;
  plugin.reply({ zoom: 1 }, firstId);
  const firstConfig = await finishServerExport(app, firstSave);
  assert.deepEqual(firstConfig.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 1 });

  app.saveDialog();
  const secondSave = app.buttons.get('saveToNgchm')();
  const secondId = app.pluginRequests.at(-1).requestId;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.requests.length, 0, 'cached state must not start the second export');
  assert.ok(firstId && secondId && firstId !== secondId);
  plugin.reply({ zoom: 9 }, firstId);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.requests.length, 0, 'late reply for save A must not start save B');
  plugin.reply({ zoom: 2 }, secondId);
  const secondConfig = await finishServerExport(app, secondSave);
  assert.deepEqual(secondConfig.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 2 });
});

for (const allow of [false, true]) {
  test(`unconfirmed plugin state requires explicit consent (${allow ? 'export' : 'cancel'})`, async () => {
    const app = viewer();
    const map = await app.open();
    const plugin = app.addPlugin('Legacy scatter plot');
    plugin.reply({ zoom: 1 });
    map.setUnAppliedChanges(true);
    app.saveDialog();
    const done = app.buttons.get('saveToNgchm')();
    plugin.reply({ zoom: 2 });
    app.expirePluginCollection();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.requests.length, 0, 'do not start export without consent');
    assert.match(app.notices.at(-1), /Legacy scatter plot/);
    if (allow) {
      app.buttons.get('saveWithLastKnownPluginData')();
      const config = await finishServerExport(app, done);
      assert.deepEqual(config.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 1 });
    } else {
      app.buttons.get('cancelSave')();
      await done;
      assert.equal(app.downloads.length, 0);
    }
    assert.equal(map.getUnAppliedChanges(), true);
  });
}

test('plugin state changed after serialization stays dirty when the archive is delivered', async () => {
  const app = viewer();
  const map = await app.open();
  const plugin = app.addPlugin();
  map.setUnAppliedChanges(true);
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  plugin.reply({ zoom: 1 }, app.pluginRequests.at(-1).requestId);
  await waitForRequest(app.requests);
  plugin.reply({ zoom: 2 });
  const config = await finishServerExport(app, done);
  assert.deepEqual(config.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 1 });
  assert.equal(map.mapConfig.panel_configuration[plugin.paneId].dataFromPlugin.zoom, 2);
  assert.equal(map.getUnAppliedChanges(), true);
});

test('a live plugin update while waiting for another pane is retained without altering the export snapshot', async () => {
  const app = viewer();
  const map = await app.open();
  const a = app.addPlugin('Plugin A');
  const b = app.addPlugin('Plugin B');
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  const { requestId } = app.pluginRequests.at(-1);
  a.reply({ zoom: 1 }, requestId);
  a.reply({ zoom: 2 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.requests.length, 0, 'Plugin B has not replied');
  b.reply({ zoom: 10 }, requestId);
  const config = await finishServerExport(app, done);
  assert.deepEqual(config.panel_configuration[a.paneId].dataFromPlugin, { zoom: 1 });
  assert.deepEqual(config.panel_configuration[b.paneId].dataFromPlugin, { zoom: 10 });
  assert.equal(map.mapConfig.panel_configuration[a.paneId].dataFromPlugin.zoom, 2);
  assert.equal(map.getUnAppliedChanges(), true);
});

test('a preceding untagged update cannot overwrite a confirmed archive state or future fallback', async () => {
  const app = viewer();
  const map = await app.open();
  const plugin = app.addPlugin();
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  plugin.reply({ zoom: 1 });
  plugin.reply({ zoom: 2 }, app.pluginRequests.at(-1).requestId);
  const saved = await finishServerExport(app, done);
  assert.deepEqual(saved.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 2 });
  assert.equal(map.mapConfig.panel_configuration[plugin.paneId].dataFromPlugin.zoom, 2);
  assert.equal(map.getUnAppliedChanges(), true, 'send order is not proof of plugin capture order');

  app.saveDialog();
  const retry = app.buttons.get('saveToNgchm')();
  app.expirePluginCollection();
  await new Promise(resolve => setImmediate(resolve));
  app.buttons.get('saveWithLastKnownPluginData')();
  const fallback = await finishServerExport(app, retry);
  assert.deepEqual(fallback.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 2 });
});

test('starting another map load immediately cancels pending plugin collection', async () => {
  const app = viewer();
  const map = await app.open();
  app.addPlugin();
  map.setUnAppliedChanges(true);
  app.saveDialog();
  let settled = false;
  const done = app.buttons.get('saveToNgchm')().then(() => { settled = true; });
  app.delayLoad();
  const opening = app.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, true, 'cancel at load start, not after the new map arrives');
  await done;
  assert.equal(app.requests.length, 0);
  assert.equal(app.downloads.length, 0);
  assert.equal(map.getUnAppliedChanges(), true);
  app.finishLoad();
  assert.notEqual(await opening, map);
});

for (const where of ['progress', 'plugin decision']) {
  test(`dismissing the save ${where} settles it and permits a fresh retry`, async () => {
    const app = viewer();
    const map = await app.open();
    const plugin = app.addPlugin();
    map.setUnAppliedChanges(true);
    app.saveDialog();
    let settled = false;
    const done = app.buttons.get('saveToNgchm')().then(() => { settled = true; });
    const retired = app.pluginRequests.at(-1).requestId;
    if (where === 'plugin decision') {
      app.expirePluginCollection();
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(app.buttons.has('saveWithLastKnownPluginData'));
      app.dismissDialog();
    } else {
      app.replaceDialog();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, true, 'dismissing the shared message box must settle the export');
    await done;
    assert.equal(app.requests.length, 0);
    assert.equal(app.downloads.length, 0);
    assert.equal(map.getUnAppliedChanges(), true);

    app.saveDialog();
    const retry = app.buttons.get('saveToNgchm')();
    plugin.reply({ zoom: 7 }, retired);
    plugin.reply({ zoom: 2 }, app.pluginRequests.at(-1).requestId);
    const config = await finishServerExport(app, retry);
    assert.deepEqual(config.panel_configuration[plugin.paneId].dataFromPlugin, { zoom: 2 });
  });
}

for (const phase of ['server response', 'incomplete-source decision']) {
  test(`replacing the dialog during the ${phase} suppresses delivery and permits retry`, async () => {
    const app = viewer(phase === 'incomplete-source decision' ? { inventory: [] } : {});
    const map = await app.open();
    map.setUnAppliedChanges(true);
    app.saveDialog();
    const previous = app.buttons.get('saveToNgchm')();
    if (phase === 'server response') await waitForRequest(app.requests);
    else {
      for (let i = 0; i < 50 && !app.buttons.has('saveIncomplete'); i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.ok(app.buttons.has('saveIncomplete'));
    }
    app.replaceDialog();
    if (phase === 'server response') {
      assert.equal(app.requests[0].signal.aborted, true);
      const response = await exportArchive(app.requests.shift());
      app.respondWith(new Response(response, { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
    }
    await previous;
    assert.equal(app.downloads.length, 0);
    assert.equal(map.getUnAppliedChanges(), true);

    app.saveDialog();
    const retry = app.buttons.get('saveToNgchm')();
    if (phase === 'server response') {
      await finishServerExport(app, retry);
      assert.equal(map.getUnAppliedChanges(), false);
    } else {
      for (let i = 0; i < 50 && !app.buttons.has('saveIncomplete'); i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      app.buttons.get('saveIncomplete')();
      await waitForRequest(app.requests);
      app.respondWith(new Response(await exportArchive(app.requests[0], undefined, false),
        { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
      await retry;
      assert.match(app.downloads[0].name, /-incomplete\.ngchm$/);
      assert.equal(map.getUnAppliedChanges(), true);
    }
  });
}

test('server export sends both descriptors and only clears edits after a complete archive arrives', async () => {
  const app = viewer();
  const map = await app.open();
  map.mapData.values[0] = 1e20;
  map.mapConfig.edit = 'updated config';
  map.setUnAppliedChanges(true);
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  assert.equal(map.getUnAppliedChanges(), true);
  await waitForRequest(app.requests);
  const [{ url, body }] = app.requests;
  assert.equal(url, 'http://viewer.test/api/ZippedMap?map=Textile%20%26%20Co');
  const { mapConfig, mapData } = JSON.parse(body);
  const config = JSON.parse(mapConfig);
  assert.equal(config.edit, 'updated config');
  assert.deepEqual(config.panel_configuration.panel_layout, ['saved pane']);
  assert.equal(mapData, '{"values":[100000000000000000000]}');
  assert.equal(app.downloads.length, 0);
  const archive = await exportArchive(app.requests[0]);
  app.respondWith(new Response(archive, { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
  await done;
  assert.equal(app.downloads[0].name, `${displayName}.ngchm`);
  assert.deepEqual(await app.downloads[0].blob.arrayBuffer(), await archive.arrayBuffer());
  assert.equal(map.getUnAppliedChanges(), false);
  assert.match(app.notices.at(-1), /just saved/);
});

for (const scenario of ['legacy export', 'server error', 'invalid ZIP', 'missing data', 'stale data', 'newer edits']) {
  test(`server export keeps changes dirty after ${scenario}`, async () => {
    const app = viewer();
    const map = await app.open();
    map.mapData.values[0] = 'exported';
    map.setUnAppliedChanges(true);
    app.saveDialog();
    const done = app.buttons.get('saveToNgchm')();
    assert.equal(map.getUnAppliedChanges(), true);
    await waitForRequest(app.requests);
    const validType = 'application/vnd.ngchm+zip';
    const headers = { 'Content-Type': scenario === 'legacy export' ? 'application/zip' : validType };
    if (scenario === 'newer edits') {
      map.mapData.values[0] = 'newer';
      map.setUnAppliedChanges(true);
    }
    const body = scenario === 'newer edits' ? await exportArchive(app.requests[0])
      : scenario === 'missing data' ? await exportArchive(app.requests[0], null)
      : scenario === 'stale data' ? await exportArchive(app.requests[0], '{"values":["before"]}')
      : 'not a ZIP';
    app.respondWith(new Response(body, { status: scenario === 'server error' ? 500 : 200, headers }));
    await done;
    assert.equal(map.getUnAppliedChanges(), true);
    assert.equal(app.downloads.length, scenario === 'newer edits' ? 1 : 0);
    assert.equal(/just saved/.test(app.notices.at(-1)), scenario === 'newer edits');
  });
}

test('server copy missing a tile present at preflight is rejected rather than offered', async () => {
  const app = viewer();
  const map = await app.open();
  map.setUnAppliedChanges(true);
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  await waitForRequest(app.requests);
  app.respondWith(new Response(await exportArchive(app.requests[0], undefined, false),
    { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
  await done;
  assert.equal(app.downloads.length, 0);
  assert.equal(app.buttons.has('saveIncomplete'), false);
  assert.equal(map.getUnAppliedChanges(), true);
});

test('server export rejects a short tile even when its path and descriptors match', async () => {
  const app = viewer();
  const map = await app.open();
  map.setUnAppliedChanges(true);
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  await waitForRequest(app.requests);
  app.respondWith(new Response(await exportArchive(app.requests[0], undefined, true, 4),
    { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
  await done;
  assert.equal(app.downloads.length, 0);
  assert.equal(app.buttons.has('saveIncomplete'), false);
  assert.equal(map.getUnAppliedChanges(), true);
});

for (const shortened of [false, true]) {
  test(`server export ${shortened ? 'rejects loss of a legal overlap row' : 'preserves legal overlap bytes'}`, async () => {
    const tiles = [16, 24, 8].map((bytes, row) => [`${mapId}/dl1/rh/rh.${row + 1}.1.tile`, bytes]);
    const app = viewer({
      levels: { rh: { tile_rows: 3, tile_cols: 1, total_rows: 5, total_cols: 2, rows_per_tile: 2, cols_per_tile: 2 } },
      inventory: tiles.map(([filename, uncompressedSize]) => ({ filename, uncompressedSize })),
    });
    const map = await app.open();
    map.setUnAppliedChanges(true);
    app.saveDialog();
    const done = app.buttons.get('saveToNgchm')();
    await waitForRequest(app.requests);
    if (shortened) tiles[1][1] = 16; // Still a valid logical tile size, but not what was in the source.
    app.respondWith(new Response(await archiveWithTiles(app.requests[0], tiles),
      { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
    await done;
    assert.equal(app.downloads.length, shortened ? 0 : 1);
    assert.equal(map.getUnAppliedChanges(), shortened);
  });
}

test('pre-existing server gaps require a decision before export; cancel allows retry', { timeout: 3000 }, async () => {
  const app = viewer({ tileNames: [] });
  const map = await app.open();
  map.setUnAppliedChanges(true);
  for (const accept of [false, true]) {
    app.saveDialog();
    const done = app.buttons.get('saveToNgchm')();
    for (let i = 0; i < 50 && !app.buttons.has('saveIncomplete'); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(app.notices.at(-1), /1 required tile/);
    assert.equal(app.requests.length, 0);
    assert.equal(app.downloads.length, 0);
    app.buttons.get(accept ? 'saveIncomplete' : 'cancelSave')();
    if (accept) {
      await waitForRequest(app.requests);
      app.respondWith(new Response(await exportArchive(app.requests[0], undefined, false),
        { headers: { 'Content-Type': 'application/vnd.ngchm+zip' } }));
    }
    await done;
    assert.equal(app.downloads.length, Number(accept));
    assert.equal(map.getUnAppliedChanges(), true);
    if (accept) assert.match(app.notices.at(-1), /incomplete copy/i);
  }
});

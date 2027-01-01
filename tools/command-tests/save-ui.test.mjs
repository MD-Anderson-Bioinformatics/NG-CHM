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
const initialRevision = 'a'.repeat(64);
const savedRevision = 'b'.repeat(64);
const revisionHeader = 'X-NGCHM-Revision';

function originalResponse(body = 'true', revision = savedRevision) {
  return new Response(body, { headers: { [revisionHeader]: revision } });
}

function viewer({ migrateMapData = false, tileNames = [`${mapId}/dl1/d/d.1.1.tile`],
  inventory = [`${mapId}/dl1/tn/tn.1.1.tile`, ...tileNames].map(filename => ({ filename, uncompressedSize: 8 })),
  levels = { tn: { tile_rows: 1, tile_cols: 1, total_rows: 1, total_cols: 2, rows_per_tile: 1, cols_per_tile: 2 }, d: { tile_rows: 1, tile_cols: 1, total_rows: 1, total_cols: 2, rows_per_tile: 1, cols_per_tile: 2 } },
  readOnly = false, descriptorResponse, holdReplay = false, dropUnexpectedLoaded = false, normalizeConfig = false,
} = {}) {
  const elements = new Map();
  const buttons = new Map();
  const requests = [];
  const reads = [];
  const workerMessages = [];
  let replay;
  const downloads = [];
  const notices = [];
  const pluginRequests = [];
  const pluginFrames = [];
  let message;
  let reply = 'true';
  let respond;
  const messageListeners = [];
  let expirePluginDeadline;
  const writeDeadlines = new Map();
  let deferredLoad;
  let delayNextLoad = false;
  let rejectLoad;
  const config = { data_configuration: { map_information: { name: displayName, read_only: readOnly ? 'Y' : 'N',
    data_layer: { dl1: {} }, levels } } };
  const data = { values: ['before'] };
  const workerSources = new Map();
  class WorkerURL extends URL {
    static createObjectURL(blob) {
      const url = `blob:http://viewer.test/worker-${workerSources.size}`;
      workerSources.set(url, blob);
      return url;
    }
  }
  const context = createContext({
    Blob, URL: WorkerURL, zip, console, clearInterval, AbortController, structuredClone,
    setTimeout: (fn, delay) => {
      if (delay === 30000) {
        const id = Symbol('request deadline');
        writeDeadlines.set(id, fn);
        return id;
      }
      if (holdReplay && delay === 0) { replay = fn; return 0; }
      if (delay !== 3000) return setTimeout(fn, delay);
      expirePluginDeadline = fn;
      return 0;
    },
    clearTimeout: (id) => { if (!writeDeadlines.delete(id)) clearTimeout(id); },
    addEventListener(type, callback) { if (type === 'message') messageListeners.push(callback); },
    saveAs: (blob, name) => downloads.push({ blob, name }),
    fetch: (url, options) => {
      if (url.endsWith('&inventory=tiles')) {
        return Promise.resolve(Response.json(inventory));
      }
      requests.push({ url, ...options });
      return new Promise((resolve, reject) => {
        respond = resolve;
        options.signal?.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      });
    },
    XMLHttpRequest: class {
      DONE = 4;
      open(method, url) { this.request = { method, url }; }
      setRequestHeader() {}
      send(body) {
        if (this.request.method === 'POST') requests.push({ ...this.request, body });
        this.status = 200;
        this.readyState = this.DONE;
        this.response = reply;
        this.onreadystatechange?.();
      }
    },
    Worker: class {
      constructor(url) {
        const worker = createContext({
          console,
          fetch(url, options) {
            reads.push(url);
            const envelope = { mapConfig: JSON.stringify(config), mapData: JSON.stringify(data), revision: initialRevision };
            return Promise.resolve(descriptorResponse ? descriptorResponse(envelope, options) : Response.json(envelope));
          },
          XMLHttpRequest: class {
            DONE = 4;
            open(_method, url) { this.url = url; }
            send() {
              reads.push(this.url);
              const params = new URL(this.url).searchParams;
              this.readyState = this.DONE;
              this.status = 200;
              this.response = structuredClone(params.get('type') === 'mapConfig' ? config : data);
              this.onreadystatechange();
            }
          },
          postMessage: (payload) => {
            workerMessages.push(structuredClone(payload));
            if (dropUnexpectedLoaded && payload.op === 'jsonLoaded') return;
            setTimeout(() => this.onmessage({ data: structuredClone(payload) }), 0);
          },
        });
        this.workerReady = workerSources.get(url).text().then(source => {
          runInContext(source, worker, { filename: 'MatrixManager worker' });
          return worker;
        });
      }
      postMessage(payload) {
        if (delayNextLoad && !deferredLoad) {
          deferredLoad = () => { delayNextLoad = false; this.postMessage(payload); };
          return;
        }
        this.workerReady.then(worker => worker.onmessage({ data: structuredClone(payload) }));
      }
    },
    document: {
      location: { origin: 'http://viewer.test' },
      getElementById: (id) => {
        if (!elements.has(id)) elements.set(id, { addEventListener() {}, style: id === 'msgBox' ? { display: 'none' } : {},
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
  NgChm.createNS('NgChm.CUST', { waitForPlugins: noop, addCustomJS: noop });
  NgChm.createNS('NgChm.CM', { version: '1.0', versionCheckUrl: '/version/' });
  NgChm.createNS('NgChm.UTIL', { getDebugFlag: () => false, getKeyData: noop, setKeyData: noop, showLoader: noop,
    getNewNonce: () => `plugin${pluginFrames.length + 1}` });
  load('ColorMapManager.js');
  if (normalizeConfig) load('CompatibilityManager.js');
  load('HeatMapClass.js');
  const realHeatMap = NgChm.HEAT.HeatMap.prototype;
  NgChm.createNS('NgChm.HEAT', { HeatMap: class {
    version = 0;
    savedVersion = 0;
    constructor(_name, _callbacks, _tiles, onready) { this.onready = onready; }
    addJson(name, data) {
      if (name === 'mapConfig' && normalizeConfig) NgChm.CM.CompatibilityManager(data);
      this[name] = data;
      if (name === 'mapData' && migrateMapData) data.labelTypes = ['converted from legacy label_type'];
      if (this.mapData && this.mapConfig) this.onready();
    }
    getMapConfig() { return this.mapConfig; }
    isReadOnly() { return this.getMapInformation().read_only === 'Y'; }
    setReadOnly() { this.getMapInformation().read_only = 'Y'; }
    getMapInformation() { return this.mapConfig.data_configuration.map_information; }
    getDataLayers() { return this.getMapInformation().data_layer; }
    getPanelConfiguration() { return this.mapConfig.panel_configuration; }
    setCurrentDL() {}
    setSelectionColors() {}
    setRowClassificationOrder() { this.mapConfig.rowOrder = ['row preference']; }
    setColClassificationOrder() { this.mapConfig.colOrder = ['column preference']; }
    getVersion() { return this.version; }
    getUnAppliedChanges() { return this.version !== this.savedVersion; }
    setUnAppliedChanges(changed) { if (changed) this.version++; else this.savedVersion = this.version; }
    saveDataFromPluginToMapConfig(...args) { return realHeatMap.saveDataFromPluginToMapConfig.apply(this, args); }
  } });
  NgChm.createNS('NgChm.UHM', {
    closeMenu: noop, displayMessageBox: () => { elements.get('msgBox').style.display = ''; notices.push(message); },
    getMessageTextBox: () => ({ set textContent(value) { message = value; } }),
    setMessageBoxHeader: noop, setMessageBoxText: (text) => { message = text; },
    systemMessage: (title, text) => notices.push(`${title}: ${text}`),
    mapNotFound: (name) => rejectLoad(new Error(`Map load failed: ${name}`)), watchInitialThumbnail: noop,
    setMessageBoxButton: (id, _opts, callback) => buttons.set(id, callback),
    showMsgBoxProgressBar: noop, msgBoxProgressMeter: () => true,
  });
  NgChm.createNS('NgChm.Pane', { paneLayout: () => ['saved pane'], registerPaneContentOption: noop, initializePanes: noop });
  NgChm.createNS('NgChm.SUM', { initSummaryData: noop });
  NgChm.createNS('NgChm.SRCH', { configSearchInterface: noop });
  NgChm.createNS('NgChm.DVW', { detailMaps: [] });
  NgChm.createNS('NgChm.FLICK', { setFlickHandler: noop, getFlickSaveState: noop, disableFlicks: noop });
  NgChm.createNS('NgChm.MAPREP', { isRow: (axis) => axis === 'Row' });
  load('MatrixManager.js');
  load('SearchState.js');
  NgChm.SRCHSTATE.setGapItems('Column', {});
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
  const ui = NgChm.importNS('NgChm.UI-Manager');
  ui.initializeSummaryWindows = noop;
  return {
    MMGR, buttons, downloads, notices, requests, reads, workerMessages,
    replayMessages() { assert.ok(replay); replay(); },
    get message() { return message; },
    get dialogVisible() { return NgChm.UHM.messageBoxIsVisible(); },
    replyWith(text) { reply = text; },
    pluginRequests,
    expirePluginCollection() { expirePluginDeadline(); },
    expireOriginalWrite() {
      assert.equal(writeDeadlines.size, 1, 'a single deadline remains active through the response body');
      const [[id, expire]] = writeDeadlines;
      writeDeadlines.delete(id);
      expire();
    },
    get pendingOriginalDeadlines() { return writeDeadlines.size; },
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
    open: () => new Promise((resolve, reject) => {
      rejectLoad = reject;
      MMGR.loadWebMaps({ mapIds: [mapId], mapNames: [], options: { sourceType: MMGR.API_SOURCE, repository: '/api' } },
        [], () => resolve(MMGR.getHeatMap()));
    }),
    saveDialog: () => elements.get('menuSave').onclick(),
    configurePanels: (map) => ui.configurePanelInterface(map),
    selectColumn: (column) => {
      NgChm.SRCHSTATE.clearAllAxisSearchItems('Column');
      NgChm.SRCHSTATE.setAxisSearchResults('Column', column, column);
    },
    selectedColumns: () => Array.from(NgChm.SRCHSTATE.getAxisSearchResults('Column')),
    delayLoad() { delayNextLoad = true; },
    finishLoad() { deferredLoad(); deferredLoad = undefined; },
  };
}

async function waitForRequest(requests) {
  for (let i = 0; i < 50 && !requests.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(requests.length, 1);
}

const aggregateURL = 'http://viewer.test/api/GetDescriptors?map=Textile%20%26%20Co';
const legacyURL = 'http://viewer.test/api/GetDescriptor?map=Textile%20%26%20Co';

for (const timing of ['before replay', 'steady state']) {
  for (const [label, mutate] of [
    ['empty object', () => ({})],
    ['configuration wrong type', () => ({ data_configuration: [] })],
    ['missing information', () => ({ data_configuration: {} })],
    ['missing levels', c => { delete c.data_configuration.map_information.levels; return c; }],
    ['missing thumbnail', c => { delete c.data_configuration.map_information.levels.tn; return c; }],
    ['missing level dimensions', c => { delete c.data_configuration.map_information.levels.tn.total_rows; return c; }],
    ['bad level', c => { c.data_configuration.map_information.levels.d = null; return c; }],
    ['missing layers', c => { delete c.data_configuration.map_information.data_layer; return c; }],
    ['bad layer', c => { c.data_configuration.map_information.data_layer.dl1 = null; return c; }],
  ]) {
    test(`invalid snapshot ${label} fails atomically ${timing}`, async () => {
      const app = viewer({ holdReplay: true, dropUnexpectedLoaded: true, descriptorResponse: envelope =>
        Response.json({ ...envelope, mapConfig: JSON.stringify(mutate(JSON.parse(envelope.mapConfig))) }) });
      if (timing === 'steady state') app.delayLoad();
      const load = app.open();
      const rejected = assert.rejects(load, /Map load failed/);
      if (timing === 'steady state') { app.replayMessages(); app.finishLoad(); }
      for (let i = 0; i < 50 && !app.workerMessages.length; i++) await new Promise(r => setTimeout(r, 5));
      assert.deepEqual(app.workerMessages.map(m => [m.op, m.name]), [['jsonLoadFailed', 'GetDescriptors']]);
      assert.deepEqual(app.reads, [aggregateURL]);
      await new Promise(r => setTimeout(r, 10));
      if (timing === 'before replay') app.replayMessages();
      await rejected;
      assert.deepEqual(app.workerMessages.map(m => [m.op, m.name]), [['jsonLoadFailed', 'GetDescriptors']]);
    });
  }
}

test('nameless snapshot publishes both descriptors and receives the compatibility name', async () => {
  const app = viewer({ normalizeConfig: true, descriptorResponse(envelope) {
    const config = JSON.parse(envelope.mapConfig);
    delete config.data_configuration.map_information.name;
    config.data_configuration.map_information.attributes = {};
    config.row_configuration = { classifications: {}, organization: {}, dendrogram: {} };
    config.col_configuration = { classifications: {}, organization: {}, dendrogram: {} };
    return Response.json({ ...envelope, mapConfig: JSON.stringify(config) });
  } });
  const map = await app.open();
  assert.deepEqual(app.workerMessages.map(m => [m.op, m.name]), [['jsonLoaded', 'mapConfig'], ['jsonLoaded', 'mapData']]);
  assert.equal(map.getMapInformation().name, 'CHM Name');
});

test('snapshot with an empty name preserves its explicitly supplied name', async () => {
  const app = viewer({ normalizeConfig: true, descriptorResponse(envelope) {
    const config = JSON.parse(envelope.mapConfig);
    config.data_configuration.map_information.name = '';
    config.data_configuration.map_information.attributes = {};
    config.row_configuration = { classifications: {}, organization: {}, dendrogram: {} };
    config.col_configuration = { classifications: {}, organization: {}, dendrogram: {} };
    return Response.json({ ...envelope, mapConfig: JSON.stringify(config) });
  } });
  const map = await app.open();
  assert.equal(map.getMapInformation().name, '');
  assert.deepEqual(app.workerMessages.map(m => [m.op, m.name]), [['jsonLoaded', 'mapConfig'], ['jsonLoaded', 'mapData']]);
});

test('API load uses both descriptors from a single encoded snapshot read', async () => {
  const app = viewer({ descriptorResponse(envelope) {
    const config = JSON.parse(envelope.mapConfig);
    config.marker = 'aggregate config';
    return Response.json({ ...envelope, mapConfig: JSON.stringify(config), mapData: '{"values":["aggregate data"]}' });
  } });
  const map = await app.open();
  assert.deepEqual(app.reads, [aggregateURL]);
  assert.deepEqual(app.workerMessages.map(m => [m.op, m.name]), [['jsonLoaded', 'mapConfig'], ['jsonLoaded', 'mapData']]);
  assert.equal(map.mapConfig.marker, 'aggregate config');
  assert.deepEqual(map.mapData.values, ['aggregate data']);
  app.saveDialog();
  assert.equal(app.buttons.has('saveOriginal'), true);
});

for (const [code, readOnly] of [[404, false], [405, false], [501, false], [200, true]]) {
  test(`unsupported aggregate read uses the legacy descriptors without enabling original save (${code})`, async () => {
    const app = viewer({ readOnly, descriptorResponse: () => new Response('<html>Legacy API</html>', { status: code }) });
    const map = await app.open();
    assert.deepEqual(app.reads, [aggregateURL, `${legacyURL}&type=mapConfig`, `${legacyURL}&type=mapData`]);
    assert.equal(map.isReadOnly(), readOnly);
    app.saveDialog();
    assert.equal(app.buttons.has('saveOriginal'), false);
    assert.equal(app.buttons.has('saveToNgchm'), true);
  });
}

for (const revision of [undefined, 'A'.repeat(64), `${initialRevision}\n`]) {
  test(`a missing or invalid aggregate revision allows viewing but not original save (${JSON.stringify(revision)})`, async () => {
    const app = viewer({ descriptorResponse: (envelope) => Response.json({ ...envelope, revision }) });
    await app.open();
    assert.deepEqual(app.reads, [aggregateURL]);
    app.saveDialog();
    assert.equal(app.buttons.has('saveOriginal'), false);
  });
}

for (const [name, descriptorResponse] of [
  ['server error', () => new Response('Failed to read snapshot', { status: 500 })],
  ['malformed JSON envelope', () => new Response('{', { headers: { 'Content-Type': 'application/json' } })],
  ['missing descriptor', (envelope) => Response.json({ ...envelope, mapData: undefined })],
]) {
  test(`aggregate ${name} fails the load without legacy reads`, async () => {
    const app = viewer({ descriptorResponse });
    await assert.rejects(app.open(), /Map load failed/);
    assert.deepEqual(app.reads, [aggregateURL]);
    assert.equal(app.MMGR.getHeatMap(), null);
  });
}

test('original save uses the loader ID and requires an exact success acknowledgement', async () => {
  const app = viewer();
  const map = await app.open();
  map.mapConfig.edit = 'updated config';
  map.setUnAppliedChanges(true);
  app.saveDialog();
  const saved = app.buttons.get('saveOriginal')();
  await waitForRequest(app.requests);
  const request = app.requests.shift();
  assert.equal(request.url, 'http://viewer.test/api/SaveMapDescriptors?map=Textile%20%26%20Co');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers['Content-Type'], 'application/json');
  const { mapConfig, mapData, revision } = JSON.parse(request.body);
  assert.equal(revision, initialRevision);
  assert.equal(mapData, undefined);
  assert.equal(JSON.parse(mapConfig).edit, 'updated config');
  assert.deepEqual(JSON.parse(mapConfig).panel_configuration.panel_layout, ['saved pane']);
  assert.equal(map.getUnAppliedChanges(), true, 'POST alone is not an acknowledgment');
  app.respondWith(originalResponse());
  await saved;
  assert.equal(map.getUnAppliedChanges(), false);
  map.setUnAppliedChanges(true);
  app.saveDialog();
  assert.equal((await finishOriginalSave(app, '<html>Not saved</html>')).revision, savedRevision);
  assert.equal(map.getUnAppliedChanges(), true);
  assert.equal(map.isReadOnly(), false);
  assert.equal(app.buttons.has('saveToNgchm'), true);
  assert.equal((await finishOriginalSave(app)).revision, savedRevision);
  assert.equal(map.getUnAppliedChanges(), false, 'a transient failure leaves retry available');
});

async function finishOriginalSave(app, reply = 'true') {
  const done = app.buttons.get('saveOriginal')();
  await waitForRequest(app.requests);
  const payload = JSON.parse(app.requests.shift().body);
  app.respondWith(originalResponse(reply));
  await done;
  return payload;
}

for (const [name, response] of [
  ['missing revision', () => new Response('true')],
  ['invalid revision', () => originalResponse('true', 'B'.repeat(64))],
  ['inexact response body', () => originalResponse('true\n')],
  ['non-200 success', () => new Response('true', { status: 201, headers: { [revisionHeader]: savedRevision } })],
]) {
  test(`original save rejects an acknowledgement with ${name}`, async () => {
    const app = viewer();
    const map = await app.open();
    map.setUnAppliedChanges(true);
    const done = startOriginalSave(app);
    await waitForRequest(app.requests);
    app.requests.shift();
    app.respondWith(response());
    await done;
    assert.equal(map.getUnAppliedChanges(), true);
    assert.equal((await finishOriginalSave(app)).revision, initialRevision, 'do not advance the guarded baseline');
    assert.equal(map.getUnAppliedChanges(), false);
  });
}

test('a stale original save preserves edits and directs the user to reload or save a copy', async () => {
  const app = viewer();
  const map = await app.open();
  map.mapConfig.edit = 'unsaved edit';
  map.setUnAppliedChanges(true);
  const done = startOriginalSave(app);
  await waitForRequest(app.requests);
  app.requests.shift();
  app.respondWith(new Response('false', { status: 409, headers: { [revisionHeader]: savedRevision } }));
  await done;
  assert.equal(map.getUnAppliedChanges(), true);
  assert.equal(map.mapConfig.edit, 'unsaved edit');
  assert.match(app.message, /reload/i);
  assert.match(app.message, /save a copy/i);
  assert.equal(app.buttons.has('saveOriginal'), false);
  assert.equal(app.buttons.has('saveToNgchm'), true);
  app.saveDialog();
  assert.match(app.message, /reload/i, 'guidance survives closing the conflict dialog');
  await app.open();
  app.saveDialog();
  assert.equal(app.buttons.has('saveOriginal'), true);
});

test('original save uploads changed map data and advances the baseline only after acknowledgment', async () => {
  const app = viewer();
  const map = await app.open();
  map.mapData.values[0] = 'after';
  map.mapConfig.edit = 'updated config';
  map.setUnAppliedChanges(true);
  app.saveDialog();
  assert.equal(app.buttons.has('saveToNgchm'), true);
  assert.equal(app.buttons.has('saveOriginal'), true);
  assert.deepEqual(JSON.parse((await finishOriginalSave(app, 'false')).mapData), { values: ['after'] });
  assert.equal(map.getUnAppliedChanges(), true);
  const saved = await finishOriginalSave(app);
  assert.equal(JSON.parse(saved.mapConfig).edit, 'updated config');
  assert.deepEqual(JSON.parse(saved.mapData), { values: ['after'] });
  assert.equal(map.getUnAppliedChanges(), false);
  app.saveDialog();
  assert.equal((await finishOriginalSave(app)).mapData, undefined, 'do not resend acknowledged unchanged data');
});

test('startup autosave writes only upgraded config with a revision used by the next original save', async () => {
  const app = viewer({ migrateMapData: true });
  const map = await app.open();
  map.mapUpdatedOnLoad = true;
  const plugin = app.addPlugin();
  app.selectColumn(1);
  app.configurePanels(map);
  await waitForRequest(app.requests);
  const request = app.requests.shift();
  assert.equal(request.url, 'http://viewer.test/api/SaveMapDescriptors?map=Textile%20%26%20Co');
  const payload = JSON.parse(request.body);
  assert.equal(payload.revision, initialRevision);
  assert.equal(payload.mapData, undefined);
  const persisted = JSON.parse(payload.mapConfig);
  assert.equal(persisted.panel_configuration, undefined);
  assert.deepEqual(persisted.rowOrder, ['row preference']);
  assert.deepEqual(persisted.colOrder, ['column preference']);
  assert.equal(app.pluginRequests.length, 0);
  assert.equal(app.dialogVisible, false);
  app.saveDialog();
  assert.equal(app.buttons.has('saveOriginal'), false, 'do not start an original write during startup autosave');
  map.mapConfig.edit = 'newer edit';
  map.setUnAppliedChanges(true);
  app.respondWith(originalResponse());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(map.getUnAppliedChanges(), true, 'startup cannot acknowledge later user edits');
  const done = startOriginalSave(app);
  plugin.reply({ zoom: 2 }, app.pluginRequests.at(-1).requestId);
  await waitForRequest(app.requests);
  const interactive = JSON.parse(app.requests.shift().body);
  assert.equal(interactive.revision, savedRevision);
  assert.equal(interactive.mapData, undefined);
  assert.equal(JSON.parse(interactive.mapConfig).edit, 'newer edit');
  app.respondWith(originalResponse());
  await done;
});

test('startup leaves API descriptor upgrades local when no revision is available', async () => {
  const app = viewer({ descriptorResponse: () => new Response(null, { status: 404 }) });
  const map = await app.open();
  map.mapUpdatedOnLoad = true;
  app.configurePanels(map);
  assert.equal(app.requests.length, 0, 'never write to the legacy API');
  assert.equal(app.pluginRequests.length, 0);
  assert.equal(app.dialogVisible, false);
});

test('an automatic descriptor upgrade does not block a config-only original save', async () => {
  const app = viewer({ migrateMapData: true });
  const map = await app.open();
  assert.ok(map.mapData.labelTypes);
  map.mapConfig.edit = 'updated config';
  map.setUnAppliedChanges(true);
  app.saveDialog();
  assert.equal(typeof app.buttons.get('saveOriginal'), 'function');
  assert.equal((await finishOriginalSave(app)).mapData, undefined);
  assert.equal(map.getUnAppliedChanges(), false);
});

function startOriginalSave(app) {
  app.saveDialog();
  return app.buttons.get('saveOriginal')();
}

async function acknowledgeOriginal(app, done) {
  await waitForRequest(app.requests);
  const config = JSON.parse(JSON.parse(app.requests.shift().body).mapConfig);
  app.respondWith(originalResponse());
  await done;
  return config.panel_configuration;
}

for (const [initiallyDirty, dismiss] of [[false, false], [true, false], [false, true]]) {
  test(`original acknowledgement preserves a later selection without a version change (${initiallyDirty ? 'dirty' : 'clean'} at submit${dismiss ? ', dialog dismissed' : ''})`, async () => {
    const app = viewer();
    const map = await app.open();
    if (initiallyDirty) map.setUnAppliedChanges(true);
    const version = map.getVersion();
    app.selectColumn(1);
    const done = startOriginalSave(app);
    await waitForRequest(app.requests);
    app.selectColumn(2);
    if (dismiss) app.dismissDialog();
    assert.equal(map.getVersion(), version, 'selection does not advance the heatmap version');
    assert.deepEqual((await acknowledgeOriginal(app, done)).selections.col, [1]);
    assert.equal(map.getUnAppliedChanges(), true, 'the newer selection was not submitted');
    assert.deepEqual(app.selectedColumns(), [2]);
    assert.equal(map.mapConfig.panel_configuration, undefined, 'capture leaves the live config untouched');
    assert.equal(app.dialogVisible, false);
    assert.deepEqual((await acknowledgeOriginal(app, startOriginalSave(app))).selections.col, [2]);
    assert.equal(map.getUnAppliedChanges(), false);
  });
}

for (const phase of ['visible dialog', 'headers', 'body']) {
  test(`the original save deadline releases the write lock while waiting for ${phase}`, async () => {
    const app = viewer();
    const map = await app.open();
    if (phase !== 'visible dialog') map.setUnAppliedChanges(true);
    const submitted = startOriginalSave(app);
    await waitForRequest(app.requests);
    assert.equal(app.buttons.has('abortOriginalSave'), false, 'no cancellation after submission');
    const request = app.requests.shift();
    if (phase === 'headers') {
      app.dismissDialog();
    } else if (phase === 'body') {
      let readingBody;
      app.respondWith({ status: 200, headers: new Headers({ [revisionHeader]: savedRevision }), text: () => new Promise((_resolve, reject) => {
        readingBody = true;
        request.signal?.addEventListener('abort', () => reject(request.signal.reason), { once: true });
      }) });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(readingBody, true);
      assert.notEqual(await app.open(), map, 'a new map can load while the original write is pending');
    }
    assert.notEqual(request.signal?.aborted, true, 'dismissing or switching does not cancel the submitted POST');
    if (phase !== 'visible dialog') {
      app.saveDialog();
      assert.equal(app.buttons.has('saveOriginal'), false, 'the original writer still holds the lock');
    }
    app.expireOriginalWrite();
    assert.equal(request.signal.aborted, true);
    await submitted;
    assert.equal(map.getUnAppliedChanges(), true, 'no acknowledgement means do not mark the map clean');
    if (phase === 'visible dialog') assert.match(app.message, /may have saved/i);
    await acknowledgeOriginal(app, startOriginalSave(app));
    assert.equal(app.pendingOriginalDeadlines, 0, 'a successful response clears the deadline');
  });
}

test('repeat original save waits for its own plugin reply and keeps a later update dirty', async () => {
  const app = viewer();
  const map = await app.open();
  const plugin = app.addPlugin();
  const first = startOriginalSave(app);
  assert.equal(app.requests.length, 0, 'no original POST before the current plugin reply');
  const firstId = app.pluginRequests.at(-1)?.requestId;
  assert.ok(firstId);
  plugin.reply({ zoom: 1 }, firstId);
  assert.deepEqual((await acknowledgeOriginal(app, first))[plugin.paneId].dataFromPlugin, { zoom: 1 });

  const second = startOriginalSave(app);
  const secondId = app.pluginRequests.at(-1).requestId;
  assert.notEqual(secondId, firstId);
  plugin.reply({ zoom: 9 }, firstId);
  plugin.reply({ zoom: 8 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.requests.length, 0, 'stale and untagged replies do not start the POST');
  plugin.reply({ zoom: 2 }, secondId);
  await waitForRequest(app.requests);
  plugin.reply({ zoom: 3 });
  assert.deepEqual((await acknowledgeOriginal(app, second))[plugin.paneId].dataFromPlugin, { zoom: 2 });
  assert.equal(map.mapConfig.panel_configuration[plugin.paneId].dataFromPlugin.zoom, 3);
  assert.equal(map.getUnAppliedChanges(), true);
});

test('one original-save confirmation is enough when a pane is added at the timeout prompt', async () => {
  const app = viewer();
  const map = await app.open();
  const first = app.addPlugin('First plot');
  first.reply({ zoom: 1 });
  const done = startOriginalSave(app);
  app.expirePluginCollection();
  await new Promise(resolve => setImmediate(resolve));
  app.addPlugin('New plot');
  app.buttons.get('confirmOriginalSave')();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.requests.length, 1, 'one confirmation submits instead of refreshing a phantom waiter');
  const config = await acknowledgeOriginal(app, done);
  assert.deepEqual(config[first.paneId].dataFromPlugin, { zoom: 1 });
  assert.equal(map.getUnAppliedChanges(), true);
});

test('a plugin added during the original timeout decision is not awaited and stays dirty until a fresh save', async () => {
  const app = viewer();
  const map = await app.open();
  const first = app.addPlugin('First plot');
  const done = startOriginalSave(app);
  const id = app.pluginRequests.at(-1).requestId;
  app.expirePluginCollection();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.message, /First plot/);
  const added = app.addPlugin('New plot');
  assert.equal(app.pluginRequests.length, 1, 'new pane was not sent a request');
  first.reply({ zoom: 4 }, id);
  assert.match(app.message, /all plugins/i, 'only original participants are waitable');
  app.buttons.get('confirmOriginalSave')();
  const config = await acknowledgeOriginal(app, done);
  assert.deepEqual(config[first.paneId].dataFromPlugin, { zoom: 4 });
  assert.equal(map.getUnAppliedChanges(), true, 'uncollected connected plugin remains dirty');

  const fresh = startOriginalSave(app);
  const freshId = app.pluginRequests.at(-1).requestId;
  assert.equal(app.pluginRequests.length, 3);
  first.reply({ zoom: 5 }, freshId);
  added.reply({ zoom: 6 }, freshId);
  const freshConfig = await acknowledgeOriginal(app, fresh);
  assert.deepEqual(freshConfig[added.paneId].dataFromPlugin, { zoom: 6 });
  assert.equal(map.getUnAppliedChanges(), false);
});

for (const decision of ['late', 'last good', 'abort', 'replaced', 'new loader']) {
  test(`original plugin timeout waits for a decision (${decision})`, async () => {
    const app = viewer();
    const map = await app.open();
    const first = app.addPlugin('First plot');
    const second = app.addPlugin('Second plot');
    first.reply({ zoom: 1 });
    second.reply({ zoom: 2 });
    const done = startOriginalSave(app);
    assert.equal(app.requests.length, 0, 'the wait must happen before any POST');
    const id = app.pluginRequests.at(-1).requestId;
    first.reply({ zoom: 10 }, id);
    app.expirePluginCollection();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.message, /Second plot/);
    assert.doesNotMatch(app.message, /First plot/);

    if (decision === 'late') {
      second.reply({ zoom: 20 });
      assert.match(app.message, /Second plot/);
      second.reply({ zoom: 21 }, id);
      await new Promise(resolve => setImmediate(resolve));
      assert.match(app.message, /all plugins/i);
      assert.equal(app.dialogVisible, true);
      assert.equal(app.requests.length, 0, 'receiving the final reply must not imply consent');
    }
    if (decision === 'late' || decision === 'last good') {
      app.buttons.get('confirmOriginalSave')();
      const config = await acknowledgeOriginal(app, done);
      assert.deepEqual(config[first.paneId].dataFromPlugin, { zoom: 10 });
      assert.deepEqual(config[second.paneId].dataFromPlugin, { zoom: decision === 'late' ? 21 : 2 });
      assert.equal(map.getUnAppliedChanges(), true, 'unconfirmed or competing plugin state remains dirty');
    } else {
      if (decision === 'abort') app.buttons.get('abortOriginalSave')();
      if (decision === 'replaced') app.replaceDialog();
      if (decision === 'new loader') {
        app.delayLoad();
        const opening = app.open();
        await done;
        app.finishLoad();
        assert.notEqual(await opening, map);
      }
      second.reply({ zoom: 30 }, id);
      await done;
      assert.equal(app.requests.length, 0);
      assert.equal(map.getUnAppliedChanges(), true);
      assert.equal(map.mapConfig.panel_configuration[first.paneId].dataFromPlugin.zoom, 1);
    }
  });
}

function exportArchive(request, dataOverride, includeTile = true, tileBytes = 8) {
  return archiveWithTiles(request, [[`${mapId}/dl1/tn/tn.1.1.tile`, 8], ...(includeTile ? [[`${mapId}/dl1/d/d.1.1.tile`, tileBytes]] : [])], dataOverride);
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

test('export fallback ignores a new pane but leaves its uncollected state dirty', async () => {
  const app = viewer();
  const map = await app.open();
  const first = app.addPlugin('First plot');
  first.reply({ zoom: 1 });
  app.saveDialog();
  const done = app.buttons.get('saveToNgchm')();
  app.expirePluginCollection();
  await new Promise(resolve => setImmediate(resolve));
  const added = app.addPlugin('New plot');
  assert.equal(app.pluginRequests.length, 1);
  app.buttons.get('saveWithLastKnownPluginData')();
  const config = await finishServerExport(app, done);
  assert.deepEqual(config.panel_configuration[first.paneId].dataFromPlugin, { zoom: 1 });
  assert.equal(config.panel_configuration[added.paneId], undefined);
  assert.equal(map.getUnAppliedChanges(), true);
});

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
    const app = viewer(phase === 'incomplete-source decision' ? { tileNames: [] } : {});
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
    const body = ['newer edits', 'legacy export', 'server error'].includes(scenario) ? await exportArchive(app.requests[0])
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
    tiles.push([`${mapId}/dl1/tn/tn.1.1.tile`, 8]);
    const app = viewer({
      levels: { tn: { tile_rows: 1, tile_cols: 1, total_rows: 1, total_cols: 2, rows_per_tile: 1, cols_per_tile: 2 }, rh: { tile_rows: 3, tile_cols: 1, total_rows: 5, total_cols: 2, rows_per_tile: 2, cols_per_tile: 2 } },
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

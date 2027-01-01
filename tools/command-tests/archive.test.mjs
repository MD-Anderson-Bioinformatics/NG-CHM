import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const javascript = new URL('../../NGCHM/WebContent/javascript/', import.meta.url);
const require = createRequire(javascript);
const zip = require('./lib/zip.min.js');
zip.configure({ useWebWorkers: false });

function matrixManager({ expectSaveError = false } = {}) {
  let download;
  let rejectLoad;
  const tileProblems = [];
  class HeatMap {
    constructor(name, _callbacks, getTileLoader, initialized) {
      this.mapName = name;
      this.initialized = initialized;
      this.loadTile = getTileLoader(this);
    }
    tileRequestComplete() {}
    addJson(name, json) {
      this[name] = json;
      if (this.mapConfig && this.mapData) this.initialized();
    }
    getMapInformation() {
      return this.mapConfig.data_configuration.map_information;
    }
  }
  const context = createContext({
    AbortController,
    zip, setTimeout, console,
    saveAs: (blob, name) => { download = { blob, name }; },
  });
  context.window = context;
  const load = (name) => runInContext(readFileSync(new URL(name, javascript), 'utf8'), context, { filename: name });
  load('NgChm.js');
  const { NgChm } = context;
  NgChm.createNS('NgChm.UTIL', { getDebugFlag: () => false });
  NgChm.createNS('NgChm.HEAT', { HeatMap });
  NgChm.createNS('NgChm.UHM', {
    reportTileProblem: (...args) => tileProblems.push(args),
    mapLoadError: (name, error) => rejectLoad(new Error(`Cannot load ${name}: ${error}`)),
    newMessageBox: () => ({ style: {} }),
    setNewMessageBoxHeader() {},
    getNewMessageTextBox: (box) => box,
    setNewMessageBoxButton() {},
    displayNewMessageBox: (box) => { if (!expectSaveError) assert.fail(box.innerHTML); },
  });
  load('MatrixManager.js');
  const { MMGR } = NgChm;
  return {
    MMGR,
    open: (file) => new Promise((resolve, reject) => {
      rejectLoad = reject;
      MMGR.loadZipMaps(file, [], resolve);
    }),
    download: () => download,
    tileProblems,
  };
}

const unchangedFiles = {
  'Textile/dl1/s/s.1.1.tile': [0, 255, 128, 1],
  'Textile/assets/thumbnail.png': [137, 80, 78, 71, 255, 0],
  'Textile/mapConfig.json.bak': [239, 187, 191, 128, 0],
  'Textile/assets/mapData.json': [123, 10, 125, 10],
  'First/dl1/s/s.1.1.tile': [0, 200, 128, 1],
  'First/mapData.json.bak': [123, 10, 125, 10],
  'First/aux/mapConfig.json': [123, 10, 125, 10],
  'notes/mapConfig.json.txt': [255, 253, 10],
};

async function fixtureArchive(maps, extraFiles = {}) {
  const writer = new zip.ZipWriter(new zip.BlobWriter());
  for (const [directory, name, layout] of maps) {
    const config = { data_configuration: { map_information: { name, levels: {}, data_layer: {}, ...layout } } };
    await writer.add(`${directory}/mapConfig.json`, new zip.TextReader(JSON.stringify(config, null, 2) + '\n'));
    await writer.add(`${directory}/mapData.json`, new zip.TextReader('{\n}\n'));
  }
  for (const [path, bytes] of Object.entries(extraFiles)) {
    await writer.add(path, new zip.Uint8ArrayReader(Uint8Array.from(bytes)));
  }
  await writer.add('empty/', undefined, { directory: true });
  return writer.close();
}

test('ZIP save refuses to silently rename an entry with trailing whitespace', async () => {
  const { MMGR, open, download } = matrixManager({ expectSaveError: true });
  const original = await fixtureArchive([['Textile', 'Textile']], { 'Textile/tile.txt-': [1, 2, 3] });
  // The writer trims appended spaces; replace a trailing character in the
  // local and central filenames without changing entry sizes or data.
  const bytes = Buffer.from(await original.arrayBuffer());
  const filename = Buffer.from('Textile/tile.txt-');
  let count = 0;
  for (let offset = bytes.indexOf(filename); offset !== -1; offset = bytes.indexOf(filename, offset + filename.length)) {
    bytes[offset + filename.length - 1] = 32;
    count++;
  }
  assert.equal(count, 2);
  await open(new Blob([bytes]));
  assert.equal(await MMGR.zipSaveMapProperties(MMGR.getHeatMap()), false);
  assert.equal(download(), undefined);
});

for (const fixtures of [[['Textile', 'Textile']], [['First', 'Shared'], ['Textile', 'Shared']]]) {
  test(`ZIP save and reopen persists both descriptors for ${JSON.stringify(fixtures)}`, { timeout: 3000 }, async () => {
    const { MMGR, open, download } = matrixManager();
    await open(await fixtureArchive(fixtures));
    const maps = MMGR.getAllHeatMaps();
    assert.equal(MMGR.getHeatMapByName('Missing'), null);
    assert.equal(MMGR.getHeatMapByName(fixtures[0][1]), maps[0]);
    for (const [i, map] of maps.entries()) {
      map.mapConfig.editedConfig = `config ${i}`;
      map.mapData.editedData = `data ${i}`;
    }
    const selected = maps.at(-1);
    const override = { ...selected.mapConfig, editedConfig: 'override' };
    assert.equal(await MMGR.zipSaveMapProperties(selected, override), true);
    assert.equal(download().name, `${selected.mapName}.ngchm`);
    await open(download().blob);
    const reopened = MMGR.getAllHeatMaps();
    assert.deepEqual(Array.from(reopened, (map) => map.getMapInformation().name), fixtures.map(([, name]) => name));
    for (const [i, map] of reopened.entries()) {
      assert.equal(map.mapData.editedData, `data ${i}`);
      assert.equal(map.mapConfig.editedConfig, i === reopened.length - 1 ? 'override' : `config ${i}`);
    }
  });
}

test('ZIP save retains bytes of all untouched files and keeps empty directories', { timeout: 3000 }, async () => {
  const { MMGR, open, download } = matrixManager();
  const fixtures = [['Textile', 'Textile'], ['First', 'First']];
  const originalArchive = await fixtureArchive(fixtures, unchangedFiles);
  await open(originalArchive);
  const selected = MMGR.getHeatMap();
  selected.mapData.editedData = 'changed';
  assert.equal(await MMGR.zipSaveMapProperties(selected), true);
  const reader = new zip.ZipReader(new zip.BlobReader(download().blob));
  try {
    const entries = new Map((await reader.getEntries()).map((entry) => [entry.filename, entry]));
    assert.deepEqual([...entries.keys()].sort(), [
      ...fixtures.flatMap(([directory]) => [`${directory}/mapConfig.json`, `${directory}/mapData.json`]),
      ...Object.keys(unchangedFiles), 'empty/',
    ].sort());
    assert.equal(entries.get('empty/').directory, true);
    for (const [path, original] of Object.entries(unchangedFiles)) {
      assert.deepEqual(Array.from(await entries.get(path).getData(new zip.Uint8ArrayWriter())), original, path);
    }
    const source = new zip.ZipReader(new zip.BlobReader(originalArchive));
    try {
      for (const entry of await source.getEntries()) {
        if (['Textile/mapConfig.json', 'First/mapConfig.json', 'First/mapData.json'].includes(entry.filename)) {
          const writer = () => new zip.Uint8ArrayWriter();
          assert.deepEqual(await entries.get(entry.filename).getData(writer()), await entry.getData(writer()), entry.filename);
        }
      }
    } finally {
      await source.close();
    }
  } finally {
    await reader.close();
  }
});

test('cancelling ZIP save stops work and does not offer a download', { timeout: 3000 }, async () => {
  const { MMGR, open, download } = matrixManager();
  await open(await fixtureArchive([['First', 'First']]));
  let updates = 0;
  assert.equal(await MMGR.zipSaveMapProperties(MMGR.getHeatMap(), null, () => ++updates === 1), false);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(updates, 2);
  assert.equal(download(), undefined);
});

const layout = { data_layer: { dl1: {}, dl2: {} }, levels: { d: {
  tile_rows: 1, tile_cols: 2, total_rows: 1, total_cols: 2, rows_per_tile: 1, cols_per_tile: 1,
} } };
const tileFiles = {
  'Actual/dl1/d/d.1.1.bin': [0, 0, 0, 0],
  'Actual/dl1/d/d.1.2.tile': [0, 0, 0, 0],
  'Actual/dl2/d/d.1.1.tile': [0, 0, 0, 0],
};

test('opening does not check unrequested tiles; a missing local tile is reported on demand', async () => {
  const { MMGR, open, tileProblems } = matrixManager();
  await open(await fixtureArchive([['Actual', 'Display', layout]], tileFiles));
  assert.equal(tileProblems.length, 0);
  const map = MMGR.getHeatMap();
  const job = { layer: 'dl2', level: 'd', tileName: 'd.1.2', tileCacheName: 'dl2.d.1.2' };
  map.loadTile(job);
  map.loadTile(job);
  assert.equal(tileProblems.length, 1);
  assert.deepEqual(tileProblems[0], [map, job, 'missing']);
});

for (const accept of [false, true]) {
  test(`local export ${accept ? 'saves an explicitly incomplete copy' : 'cancels at the missing tile prompt'}`, async () => {
    const { MMGR, open, download } = matrixManager();
    await open(await fixtureArchive([['Actual', 'Display', layout], ['Other', 'Display']], tileFiles));
    const map = MMGR.getHeatMap();
    const result = await MMGR.zipSaveMapProperties(map, null, undefined, { confirmIncomplete: (gaps) => {
      assert.equal(download(), undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(gaps)), { count: 1, examples: ['Actual/dl2/d/d.1.2'] });
      return accept;
    } });
    assert.equal(result, accept ? 'incomplete' : 'cancelled');
    assert.equal(Boolean(download()), accept);
  });
}

test('local export detects a failed tile copy rather than offering an incomplete copy', async () => {
  const { MMGR, open, download } = matrixManager({ expectSaveError: true });
  const writer = new zip.ZipWriter(new zip.BlobWriter());
  const tile = Buffer.from('unique stored tile!!');
  const config = { data_configuration: { map_information: { name: 'Display', data_layer: { dl1: {} }, levels: { d: { tile_rows: 1, tile_cols: 1,
    total_rows: 1, total_cols: tile.length / 4, rows_per_tile: 1, cols_per_tile: tile.length / 4 } } } } };
  await writer.add('Actual/mapConfig.json', new zip.TextReader(JSON.stringify(config)));
  await writer.add('Actual/mapData.json', new zip.TextReader('{}'));
  await writer.add('Actual/dl1/d/d.1.1.tile', new zip.Uint8ArrayReader(tile), { level: 0 });
  const blob = await writer.close();
  const bytes = Buffer.from(await blob.arrayBuffer());
  const offset = bytes.indexOf(tile);
  assert.notEqual(offset, -1);
  bytes[offset] ^= 1;
  await open(new Blob([bytes]));
  let confirmations = 0;
  assert.equal(await MMGR.zipSaveMapProperties(MMGR.getHeatMap(), null, undefined,
    { confirmIncomplete: () => { confirmations++; return false; } }), false);
  assert.equal(confirmations, 0, 'present tile is not missing');
  assert.equal(download(), undefined);
});

for (const short of [false, true]) {
  test(`local export ${short ? 'rejects a short present tile' : 'accepts a correctly sized final edge tile'}`, async () => {
    const { MMGR, open, download } = matrixManager({ expectSaveError: short });
    const layout = { data_layer: { dl1: {} }, levels: { d: {
      tile_rows: 2, tile_cols: 2, total_rows: 5, total_cols: 7, rows_per_tile: 3, cols_per_tile: 4,
    } } };
    const files = Object.fromEntries([['1.1', 12], ['1.2', 9], ['2.1', 8], ['2.2', short ? 5 : 6]]
      .map(([coord, cells]) => [`Actual/dl1/d/d.${coord}.tile`, new Uint8Array(cells * 4)]));
    await open(await fixtureArchive([['Actual', 'Display', layout]], files));
    let confirmations = 0;
    assert.equal(await MMGR.zipSaveMapProperties(MMGR.getHeatMap(), null, undefined,
      { confirmIncomplete: () => { confirmations++; return false; } }), !short);
    assert.equal(confirmations, 0, 'present tile is not missing');
    assert.equal(Boolean(download()), !short);
  });
}

for (const interiorRows of [2, 3]) {
  test(`local export accepts an interior horizontal ribbon tile with ${interiorRows} rows`, async () => {
    const { MMGR, open, download } = matrixManager();
    const layout = { data_layer: { dl1: {} }, levels: { rh: {
      tile_rows: 3, tile_cols: 1, total_rows: 5, total_cols: 2, rows_per_tile: 2, cols_per_tile: 2,
    } } };
    const files = Object.fromEntries([2, interiorRows, 1]
      .map((rows, idx) => [`Actual/dl1/rh/rh.${idx + 1}.1.tile`, new Uint8Array(rows * 2 * 4)]));
    await open(await fixtureArchive([['Actual', 'Display', layout]], files));
    assert.equal(await MMGR.zipSaveMapProperties(MMGR.getHeatMap()), true);
    assert.ok(download());
  });
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const plain = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const request = (command, args = {}) => ({ command, arguments: args });
const heatmap = (subCommand, args = {}) => request('heatmap', { subCommand, ...args });

test('heatmap info description conforms to its string schema for malformed metadata', () => {
  const { NgChm: { EXEC, MMGR } } = loadCommands();
  const map = MMGR.getHeatMap();
  const schema = plain(EXEC.getRouteMetadata('heatmap')).subCommands.find(route => route.subCommand === 'info').result;
  for (const [metadata, expected] of [[{ description: 42 }, ''], [{ description: null }, ''], [{}, ''], [{ description: 'text' }, 'text']]) {
    map.getMapInformation = () => ({ name: 'Current Map', ...metadata });
    const info = result(EXEC, 'heatmap info');
    assert.equal(info.description, expected);
    assertSchema(schema, info);
  }
});

function result(EXEC, input, options) {
  const response = EXEC.execCommand(input, options);
  assert.equal(response.status, 'success', JSON.stringify(response));
  return plain(response.result);
}

test('heatmap list returns loaded maps in order and marks the current one', () => {
  const { NgChm: { EXEC, MMGR }, linkouts, runDialog } = loadCommands();
  const expected = [{ mapName: 'Current Map', current: true }, { mapName: 'Second Map', current: false }];
  for (const input of ['heatmap list', ['heatmap', 'list'], heatmap('list')]) {
    assert.deepEqual(result(EXEC, input), expected);
  }
  assert.deepEqual(plain(linkouts.execCommand('heatmap list')), expected);
  const dialog = runDialog('heatmap list');
  assert.deepEqual(dialog.errors, []);
  assert.ok(dialog.lines.includes('(*) Current Map'));
  assert.ok(dialog.lines.includes('Second Map'));
  MMGR.getHeatMap = () => null;
  MMGR.getAllHeatMaps = () => [];
  assert.deepEqual(result(EXEC, 'heatmap list'), []);
});

test('heatmap list rejects surplus arguments in both execution modes', () => {
  const { NgChm: { EXEC } } = loadCommands();
  for (const input of ['heatmap list extra', heatmap('list', { mapName: 'Current Map' })]) {
    for (const parseOnly of [false, true]) {
      assert.equal(EXEC.execCommand(input, { parseOnly }).error?.code, 'INVALID_ARGUMENTS');
    }
  }
});

test('heatmap list help and serializable metadata describe the registered route', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  const catalog = plain(EXEC.getRouteMetadata('heatmap'));
  const list = catalog.subCommands.find(({ subCommand }) => subCommand === 'list');
  assert.equal(list.result.type, 'array');
  assert.equal(list.sideEffects.readOnly, true);
  assert.deepEqual(list.arguments, []);
  const leafHelp = runDialog('heatmap list --help');
  assert.deepEqual(leafHelp.errors, []);
  assert.ok(leafHelp.lines.includes('Usage: heatmap list'));
  assert.ok(leafHelp.lines.includes(list.description));
  assert.ok(runDialog('help heatmap').lines.includes('heatmap list'));
});

test('heatmap info reports multi-layer details for current and named maps', () => {
  const { NgChm: { EXEC, MMGR }, runDialog } = loadCommands();
  const expected = {
    mapName: 'Second Map', current: false, description: 'Description of Second Map',
    numRows: 1, numColumns: 2,
    layers: plain(MMGR.getHeatMapByName('Second Map').getSortedLayers()).map(([id, layerProps]) => ({ id, layerProps })),
    labelTypes: { row: 'gene, identifier', column: 'sample' },
  };
  const inputs = ['heatmap info --map "Second Map"', ['heatmap', 'info', '--map', 'Second Map'], heatmap('info', { mapName: 'Second Map' })];
  for (const input of inputs) assert.deepEqual(result(EXEC, input), expected);
  const current = result(EXEC, 'heatmap info');
  assert.equal(current.mapName, 'Current Map');
  assert.equal(current.current, true);
  assert.equal(current.numColumns, 1);
  const schema = plain(EXEC.getRouteMetadata('heatmap')).subCommands.find(route => route.subCommand === 'info').result;
  assertSchema(schema, expected);
  assertSchema(schema, current);
  assert.throws(() => assertSchema(schema, { ...expected, layers: [{ name: 'not a layer entry' }] }));
  assert.throws(() => assertSchema(schema, { ...expected, labelTypes: ['gene'] }));
  assert.ok(runDialog(inputs[0]).lines.includes('2 layer(s): Raw values, Centered values.'));
});

test('heatmap show is an alias for info in execution, help, and metadata', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  const expected = result(EXEC, 'heatmap info');
  const catalog = plain(EXEC.getRouteMetadata('heatmap'));
  assert.equal(catalog.subCommands.some(route => route.subCommand === 'show'), false);
  assert.deepEqual(catalog.subCommands.find(route => route.subCommand === 'info').aliases, ['show']);
  for (const input of ['heatmap show', ['heatmap', 'show'], heatmap('show'), request('heatmap', { tokens: ['show'] })]) {
    const response = EXEC.execCommand(input);
    assert.deepEqual(plain(response.result), expected);
    assert.deepEqual(plain(response.input.inputJSON), heatmap('info'));
  }
  assert.deepEqual(runDialog('heatmap show --help'), runDialog('help heatmap info'));
  assert.ok(runDialog('help heatmap show').lines.includes('Aliases: show'));
});

test('heatmap info does not expose writable layer properties from the viewer', () => {
  const { NgChm: { EXEC, MMGR } } = loadCommands();
  const info = EXEC.execCommand('heatmap info').result;
  info.layers[0].layerProps.color_map.colors[0] = '#ff0000';
  assert.equal(MMGR.getHeatMap().getSortedLayers()[0][1].color_map.colors[0], '#000000');
});

test('heatmap info preserves string thresholds from older map configurations', () => {
  const { NgChm: { EXEC, MMGR } } = loadCommands();
  const legacyThresholds = ['-2.963', '0', '4.1972'];
  MMGR.getHeatMap().getSortedLayers()[0][1].color_map.thresholds = legacyThresholds;
  const info = result(EXEC, 'heatmap info');
  const schema = plain(EXEC.getRouteMetadata('heatmap')).subCommands.find(route => route.subCommand === 'info').result;
  assert.deepEqual(info.layers[0].layerProps.color_map.thresholds, legacyThresholds);
  assertSchema(schema, info);
});

test('heatmap label queries normalize both axes and return only the requested map data', () => {
  const { NgChm: { EXEC }, linkouts } = loadCommands();
  const tokens = ['get-labels', '--map', 'Second Map', 'c'];
  for (const input of [
    'heatmap get-labels --map "Second Map" c', ['heatmap', ...tokens], heatmap('get-labels', { mapName: 'Second Map', axis: 'c' }),
    request('heatmap', { tokens }),
  ]) {
    assert.deepEqual(result(EXEC, input), ['sample B', 'sample C']);
    assert.deepEqual(plain(linkouts.execCommand(input)), ['sample B', 'sample C']);
    assert.deepEqual(plain(EXEC.execCommand(input, { parseOnly: true }).input.inputJSON), heatmap('get-labels', { mapName: 'Second Map', axis: 'column' }));
  }
  assert.deepEqual(result(EXEC, 'heatmap get-labels row'), ['gene A']);
  assert.deepEqual(result(EXEC, 'heatmap get-label-types r'), ['gene', 'identifier']);
  assert.deepEqual(result(EXEC, heatmap('get-label-types', { axis: 'column' })), ['sample']);
});

test('heatmap get-labels reports a missing axis with the same usage as help', () => {
  const { NgChm: { EXEC, MMGR }, runDialog } = loadCommands();
  MMGR.getHeatMap = MMGR.getHeatMapByName = () => assert.fail('argument validation must not look up a map');
  const usage = runDialog('heatmap get-labels --help').lines.find(line => line.startsWith('Usage:'));
  assert.equal(usage, 'Usage: heatmap get-labels [--map name] axis');
  for (const input of ['heatmap get-labels', ['heatmap', 'get-labels'], heatmap('get-labels'),
    request('heatmap', { tokens: ['get-labels', '--map', 'Second Map'] })]) {
    for (const parseOnly of [false, true]) {
      const lines = [];
      const output = { write: line => lines.push(line), error: line => lines.push(line), indent() {}, unindent() {} };
      const reply = EXEC.execCommand(input, { output, parseOnly });
      assert.equal(reply.status, 'error');
      assert.deepEqual(plain(reply.error), { code: 'INVALID_ARGUMENTS', message: 'Missing axis.' });
      assert.deepEqual(lines, parseOnly ? [] : ['Missing axis.', usage]);
    }
  }
  const dialog = runDialog('heatmap get-labels');
  assert.deepEqual(dialog.errors, ['Missing axis.']);
  assert.deepEqual(dialog.lines, ['Missing axis.', usage]);
});

test('heatmap reports unavailable maps only at execution time', () => {
  const { NgChm: { EXEC, MMGR }, runDialog } = loadCommands();
  assert.equal(EXEC.execCommand('heatmap info --map Missing').error?.code, 'MAP_NOT_FOUND');
  MMGR.getHeatMap = () => null;
  MMGR.getAllHeatMaps = () => [];
  for (const subCommand of ['info', 'get-labels', 'get-label-types']) {
    const args = subCommand === 'info' ? {} : { axis: 'row' };
    assert.equal(EXEC.execCommand(heatmap(subCommand, args)).error?.code, 'NO_MAPS');
    assert.equal(EXEC.execCommand(heatmap(subCommand, { ...args, mapName: 'Missing' })).error?.code, 'MAP_NOT_FOUND');
    assert.equal(EXEC.execCommand(heatmap(subCommand, args), { parseOnly: true }).status, 'parsed');
  }
  assert.deepEqual(runDialog('heatmap info --help').errors, []);
});

test('migrated heatmap routes reject invalid options and axes before map lookup', () => {
  const { NgChm: { EXEC, MMGR } } = loadCommands();
  MMGR.getHeatMap = MMGR.getHeatMapByName = () => assert.fail('invalid input must not look up a map');
  for (const input of [
    'heatmap info --map', 'heatmap info --bogus x', 'heatmap info --map A --map B', 'heatmap info extra',
    'heatmap get-labels', 'heatmap get-labels row extra', 'heatmap get-labels both',
    heatmap('info', { mapName: '' }), heatmap('info', { mapName: 12 }), heatmap('get-labels', { axis: ['row'] }),
    request('heatmap', { tokens: ['info'], mapName: 'Current Map' }),
  ]) {
    for (const parseOnly of [false, true]) assert.equal(EXEC.execCommand(input, { parseOnly }).error?.code, 'INVALID_ARGUMENTS', JSON.stringify(input));
  }
});

test('redraw updates the selected map and viewer exactly once; dry-run and errors do not', () => {
  const { NgChm: { EXEC, MMGR, SUM, DMM, DET }, linkouts } = loadCommands();
  const updates = [];
  for (const map of MMGR.getAllHeatMaps()) {
    map.initAxisLabels = () => updates.push(map.getMapInformation().name);
  }
  SUM.redrawSummaryPanel = () => updates.push('summary');
  DMM.resizeDetailMapCanvases = () => updates.push('resize');
  DET.updateSelections = skipResize => updates.push(['selections', skipResize]);
  const named = request('redraw', { mapName: 'Second Map' });
  const preview = EXEC.execCommand(named, { parseOnly: true });
  assert.equal(preview.status, 'parsed');
  assert.deepEqual(plain(preview.input.inputJSON), named);
  for (const parseOnly of [false, true]) {
    assert.equal(EXEC.execCommand('redraw extra', { parseOnly }).error?.code, 'INVALID_ARGUMENTS');
    assert.equal(EXEC.execCommand(request('redraw', { mapName: false }), { parseOnly }).error?.code, 'INVALID_ARGUMENTS');
  }
  assert.equal(EXEC.execCommand('redraw --map Missing').error?.code, 'MAP_NOT_FOUND');
  assert.deepEqual(updates, []);
  assert.equal(result(EXEC, named), undefined);
  assert.deepEqual(updates.splice(0), ['Second Map', 'summary', 'resize', ['selections', false]]);
  assert.equal(linkouts.execCommand(['redraw']), undefined);
  assert.deepEqual(updates, ['Current Map', 'summary', 'resize', ['selections', false]]);
});

test('redraw treats --help as a map name when consumed by --map', () => {
  const { NgChm: { EXEC, MMGR, SUM, DMM, DET }, runDialog } = loadCommands();
  const named = MMGR.getHeatMapByName('Second Map');
  named.getMapInformation = () => ({ name: '--help' });
  let labelCache = [];
  named.initAxisLabels = () => { labelCache = []; };
  SUM.redrawSummaryPanel = DMM.resizeDetailMapCanvases = DET.updateSelections = () => {};
  for (const input of [
    'redraw --map "--help"', ['redraw', '--map', '--help'],
    request('redraw', { tokens: ['--map', '--help'] }), request('redraw', { mapName: '--help' }),
  ]) {
    const before = labelCache;
    const preview = EXEC.execCommand(input, { parseOnly: true });
    assert.equal(preview.status, 'parsed');
    assert.deepEqual(plain(preview.input.inputJSON), request('redraw', { mapName: '--help' }));
    assert.equal(labelCache, before);
    assert.equal(EXEC.execCommand(input).status, 'success');
    assert.notEqual(labelCache, before, JSON.stringify(input));
  }
  const beforeHelp = labelCache;
  assert.ok(runDialog('redraw --map "--help" --help').lines.includes('Usage: redraw [--map name]'));
  assert.equal(labelCache, beforeHelp);
  assert.equal(result(EXEC, 'heatmap info --map "--help"').mapName, '--help');
});

test('redraw help and metadata are available without a loaded heatmap', () => {
  const { NgChm: { EXEC, MMGR }, runDialog } = loadCommands();
  MMGR.getHeatMap = () => null;
  MMGR.getAllHeatMaps = () => [];
  assert.equal(EXEC.execCommand('redraw').error?.code, 'NO_MAPS');
  const help = runDialog('redraw --help');
  const metadata = plain(EXEC.getRouteMetadata('redraw'));
  assert.deepEqual(help.errors, []);
  assert.ok(help.lines.includes('Usage: redraw [--map name]'));
  assert.ok(help.lines.includes(metadata.description));
  assert.equal(metadata.result, null);
  assert.equal(metadata.sideEffects.changesViewerState, true);
});

// Assert the subset of JSON Schema used by these small result contracts.
function assertSchema(schema, value) {
  if (Array.isArray(schema.type)) {
    assert.ok(schema.type.includes(typeof value), `Expected one of ${schema.type.join(', ')}`);
    return;
  }
  switch (schema.type) {
    case 'array':
      assert.ok(Array.isArray(value));
      for (const item of value) assertSchema(schema.items, item);
      break;
    case 'object':
      assert.ok(value && typeof value === 'object' && !Array.isArray(value));
      for (const key of schema.required ?? []) assert.ok(Object.hasOwn(value, key), `Missing ${key}`);
      for (const [key, prop] of Object.entries(value)) {
        if (Object.hasOwn(schema.properties ?? {}, key)) assertSchema(schema.properties[key], prop);
        else assert.notEqual(schema.additionalProperties, false, `Unexpected ${key}`);
      }
      break;
    case 'integer':
      assert.ok(Number.isInteger(value));
      if (schema.minimum !== undefined) assert.ok(value >= schema.minimum);
      break;
    case 'string':
      assert.equal(typeof value, 'string');
      if (schema.minLength !== undefined) assert.ok(value.length >= schema.minLength);
      break;
    case 'number':
    case 'boolean':
      assert.equal(typeof value, schema.type);
      break;
    default:
      assert.fail(`Test validator does not support type ${schema.type}`);
  }
}

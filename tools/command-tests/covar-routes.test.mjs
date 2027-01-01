import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const request = (subCommand, args = {}) => ({ command: 'covar', arguments: { subCommand, ...args } });
const group = { axis: 'row', covariateName: 'Group Name' };
const score = { axis: 'row', covariateName: 'Score' };

function fixture() {
  const viewer = loadCommands();
  const { MMGR, EXEC, SRCHSTATE } = viewer.NgChm;
  function initialize(map, prefix = '') {
    const discrete = { type: 'discrete', thresholds: ['A', 'B'], colors: ['#000000', '#ffffff'], missing: '#aaaabb' };
    const continuous = { type: 'continuous', thresholds: ['0', '5', '10'], colors: ['#000000', '#123456', '#ffffff'], missing: '#ccccdd' };
    const data = { row: { 'Group Name': { values: ['A', 'B', 'A'] }, Score: { values: [1, '3', 'NA'] } }, column: { Score: { values: [9, 10] } } };
    const configs = { row: { 'Group Name': cfg(discrete), Score: cfg(continuous) }, column: { Score: cfg(structuredClone(continuous)) } };
    const order = { row: ['Group Name', 'Score'], column: ['Score'] };
    let version = 0;
    function cfg(color_map) { return { color_map, bar_type: 'color_plot', height: 10, show: 'Y' }; }
    map.getAxisCovariateOrder = axis => order[axis];
    map.getAxisCovariateData = axis => data[axis];
    map.getAxisCovariateConfig = axis => configs[axis];
    map.getMapInformation = () => ({ name: `${prefix} Map` });
    map.getAxisLabels = axis => ({ labels: (axis.toLowerCase() === 'row' ? ['L1', 'L2', 'L3'] : ['C1', 'C2']) });
    map.setAxisCovariateOrder = (axis, names) => { order[axis] = names.slice(); version++; };
    map.setUnAppliedChanges = changed => { if (changed) version++; };
    map.addCovariate = (axis, name, type) => {
      order[axis].push(name);
      configs[axis][name] = cfg({ type, thresholds: [], colors: [], missing: '#aa0000' });
      data[axis][name] = { values: Array(axis === 'row' ? 3 : 2).fill('NA') };
    };
    return { map, data, configs, order, version: () => version,
      snapshot: () => structuredClone({ data, configs, order, version }) };
  }
  const main = initialize(MMGR.getHeatMap(), 'Current');
  const other = initialize(MMGR.getAllHeatMaps()[1], 'Second');
  const run = (input, options) => {
    const response = EXEC.execCommand(input, options);
    assert.equal(response.status, options?.parseOnly ? 'parsed' : 'success', JSON.stringify(response));
    return response;
  };
  const reject = (input, code, options) => assert.equal(EXEC.execCommand(input, options).error?.code, code, JSON.stringify(input));
  return { ...viewer, EXEC, SRCHSTATE, main, other, run, reject };
}

test('covar list returns per-axis data and retains dialog summaries', () => {
  const { run, runDialog, linkouts, main } = fixture();
  const expected = { row: ['Group Name', 'Score'], column: ['Score'] };
  for (const input of ['covar list', ['covar', 'list'], request('list'), { command: 'covar', arguments: { tokens: ['list'] } }]) {
    assert.deepEqual(plain(run(input).result), expected);
  }
  assert.deepEqual(plain(linkouts.execCommand('covar list')), expected);
  const dialog = runDialog('covar list');
  assert.deepEqual(dialog.errors, []);
  assert.ok(dialog.lines.includes('Row covariates:'));
  assert.ok(dialog.lines.includes('Column covariates:'));
  run('covar list').result.row.length = 0;
  assert.deepEqual(main.order.row, expected.row);
});

test('covariate queries return copies and select a named map in every input form', () => {
  const { run, runDialog, linkouts, other } = fixture();
  other.data.row['Group Name'].values = ['B', 'A', 'B'];
  const args = { ...group, mapName: 'Second Map' };
  const expected = request('get-values', args);
  for (const input of ['covar get-values --map "Second Map" r "Group Name"', ['covar', 'get-values', '--map', 'Second Map', 'row', 'Group Name'], expected,
    { command: 'covar', arguments: { tokens: ['get-values', '--map', 'Second Map', 'row', 'Group Name'] } }]) {
    const result = run(input);
    assert.deepEqual(plain(result.input.inputJSON), expected);
    assert.deepEqual(plain(result.result), ['B', 'A', 'B']);
    result.result[0] = 'A';
  }
  assert.deepEqual(plain(linkouts.execCommand(expected)), ['B', 'A', 'B']);
  assert.deepEqual(plain(run(request('get-list', { mapName: 'Second Map', axis: 'r' })).result), ['Group Name', 'Score']);
  assert.ok(runDialog('covar show row "Group Name"').lines.includes('Missing: #aaaabb'));
});

test('covar add-break inserts continuous thresholds in numerical order and accepts both discrete insertion forms', () => {
  const { run, runDialog, main } = fixture();
  const before = main.snapshot();
  const requestData = request('add-break', { ...group, index: '0', changePt: 'New', color: '#fefa01' });
  assert.equal(run(requestData, { parseOnly: true }).input.inputJSON.arguments.index, 0);
  assert.deepEqual(main.snapshot(), before);
  run(requestData);
  const dialog = runDialog('covar add-break row "Group Name" Tail #123456');
  assert.deepEqual(dialog.errors, []);
  assert.ok(dialog.lines.includes('Inserted new breakpoint/category Tail #123456'));
  run(request('add-break', { ...score, changePt: 2.5, color: '#bb0044' }));
  const disc = main.configs.row['Group Name'].color_map;
  assert.deepEqual(disc.thresholds, ['New', 'A', 'B', 'Tail']);
  assert.deepEqual(disc.colors, ['#fefa01', '#000000', '#ffffff', '#123456']);
  const cont = main.configs.row.Score.color_map;
  assert.deepEqual(cont.thresholds, ['0', 2.5, '5', '10']);
  assert.deepEqual(cont.colors, ['#000000', '#bb0044', '#123456', '#ffffff']);
  assert.ok(main.version() > 0);
});

test('covar change-break changes discrete data and paired colors and breakpoints', () => {
  const { run, main, runDialog } = fixture();
  main.data.row['Group Name'].svalues = ['A', 'B'];
  run(request('change-break', { ...group, index: 0, changePt: 'Alpha', color: '#abc123' }));
  assert.deepEqual(plain(run(request('get-values', group)).result), ['Alpha', 'B', 'Alpha']);
  assert.deepEqual(main.data.row['Group Name'].svalues, ['Alpha', 'B']);
  assert.deepEqual(main.configs.row['Group Name'].color_map.thresholds, ['Alpha', 'B']);
  assert.equal(main.configs.row['Group Name'].color_map.colors[0], '#abc123');
  run('covar change-break row Score 1 6 #bbccee');
  assert.deepEqual(main.configs.row.Score.color_map.thresholds, ['0', 6, '10']);
  const after = main.version();
  run('covar change-break row Score 1 6 #bbccee');
  assert.equal(main.version(), after);
  run(request('change-missing', { ...group, color: '#234567' }));
  assert.ok(runDialog('covar show row "Group Name"').lines.includes('Missing: #234567'));
});

test('renaming a discrete category named null does not rename actual missing entries', () => {
  const { run, main } = fixture();
  main.configs.row['Group Name'].color_map.thresholds[0] = 'null';
  main.data.row['Group Name'].values = ['null', null, 'B'];
  main.data.row['Group Name'].svalues = [null, 'null'];
  run(request('change-break', { ...group, index: 0, changePt: 'Other', color: '#112233' }));
  assert.deepEqual(plain(run(request('get-values', group)).result), ['Other', null, 'B']);
  assert.deepEqual(main.data.row['Group Name'].svalues, [null, 'Other']);
});

function assertCommandError(response, code, message) {
  assert.equal(response.status, 'error');
  assert.equal(response.result, undefined);
  assert.deepEqual(plain(response.error), { code, message });
}

for (const [subCommand, extra] of [['add-break', {}], ['change-break', { index: 0 }]]) {
  test(`covar ${subCommand} cannot turn !CUT! into a breakpoint or category`, () => {
    const { EXEC, main } = fixture();
    main.data.row['Group Name'] = { values: ['A', '!CUT!', 'B', null], svalues: ['A', '!CUT!', null] };
    const before = main.snapshot();
    for (const covariate of [group, score]) {
      const input = request(subCommand, { ...covariate, ...extra, changePt: ' !CUT! ', color: '#112233' });
      for (const parseOnly of [false, true]) {
        assertCommandError(EXEC.execCommand(input, { parseOnly }), 'BAD_BREAK',
          '!CUT! is reserved for structural gaps.');
        assert.deepEqual(main.snapshot(), before);
      }
    }
  });
}

for (const [name, input, code] of [
  ['change-break cannot rename an existing !CUT! category',
    request('change-break', { ...group, index: 0, changePt: 'Other', color: '#112233' }), 'BAD_BREAK'],
  ['set cannot create gaps from an existing !CUT! category',
    request('set', { ...group, all: true, value: '!CUT!' }), 'INVALID_VALUE'],
]) {
  test(`covar ${name}`, () => {
    const { EXEC, run, main } = fixture();
    main.configs.row['Group Name'].color_map.thresholds[0] = '!CUT!';
    main.data.row['Group Name'] = { values: ['!CUT!', 'B', null], svalues: ['!CUT!', 'B', null] };
    const before = main.snapshot();
    run(input, { parseOnly: true });
    assertCommandError(EXEC.execCommand(input), code, '!CUT! is reserved for structural gaps.');
    assert.deepEqual(main.snapshot(), before);
  });
}

test('malformed and out-of-range covariate edits leave data, configuration and dirty state unchanged', () => {
  const { run, reject, main } = fixture();
  const before = main.snapshot();
  const invalid = [
    request('change-break', { ...group, index: '1tail', changePt: 'C', color: '#012345' }),
    request('change-break', { ...group, index: -1, changePt: 'C', color: '#012345' }),
    request('change-break', { ...group, index: 0, changePt: '   ', color: '#012345' }),
    request('change-break', { ...group, index: 0, changePt: 'C', color: 'blue' }),
    request('add-break', { ...group, index: [], changePt: 'C', color: '#012345' }),
    'covar change-break row "Group Name" 0 C #012345 extra',
    'covar move row "Group Name" 0 extra',
    request('create', { axis: 'row', name: 'hasOwnProperty', datatype: 'discrete' }),
    request('create', { axis: 'row', name: '__proto__', datatype: 'discrete' }),
  ];
  for (const input of invalid) {
    for (const parseOnly of [true, false]) reject(input, 'INVALID_ARGUMENTS', { parseOnly });
  }
  const cases = [
    [request('move', { ...group, index: 3 }), 'INDEX_OUT_OF_RANGE'],
    [request('add-break', { ...group, index: 3, changePt: 'C', color: '#012345' }), 'INDEX_OUT_OF_RANGE'],
    [request('change-break', { ...group, index: 2, changePt: 'C', color: '#012345' }), 'INDEX_OUT_OF_RANGE'],
    [request('add-break', { ...score, index: 0, changePt: 2, color: '#012345' }), 'CONTINUOUS_INDEX_NOT_ALLOWED'],
    [request('add-break', { ...score, changePt: '5.0', color: '#012345' }), 'DUPLICATE_BREAK'],
    [request('change-break', { ...score, index: 1, changePt: -1, color: '#012345' }), 'BREAK_TOO_SMALL'],
    [request('change-break', { ...score, index: 1, changePt: 11, color: '#012345' }), 'BREAK_TOO_BIG'],
    [request('change-break', { ...group, index: 1, changePt: 'A', color: '#012345' }), 'DUPLICATE_BREAK'],
    [request('get-values', { ...group, covariateName: 'Not present' }), 'UNKNOWN_COVARIATE'],
  ];
  for (const [input, code] of cases) {
    run(input, { parseOnly: true });
    reject(input, code);
  }
  assert.deepEqual(main.snapshot(), before);
});

test('covar create and move affect only the resolved map and mark changes when needed', () => {
  const { run, reject, main, other } = fixture();
  const before = main.snapshot();
  const named = { axis: 'row', mapName: 'Second Map' };
  const create = request('create', { ...named, name: 'New Bar', datatype: 'd' });
  run(create);
  reject(create, 'DUPLICATE_COVARIATE');
  run(request('move', { ...named, covariateName: 'New Bar', index: '00' }));
  assert.deepEqual(other.order.row, ['New Bar', 'Group Name', 'Score']);
  const changed = other.version();
  run('covar move --map "Second Map" row "New Bar" 0');
  assert.equal(other.version(), changed);
  run('covar move --map "Second Map" row "New Bar" 3');
  assert.deepEqual(other.order.row, ['Group Name', 'Score', 'New Bar']);
  assert.deepEqual(main.snapshot(), before);
});

test('covar arithmetic validates selectors and values before editing selected or all entries', () => {
  const { run, reject, SRCHSTATE, main } = fixture();
  const before = main.snapshot();
  reject('covar add --all Score 2', 'AMBIGUOUS_COVARIATE');
  reject('covar scale --row --column --all Score 2', 'INVALID_ARGUMENTS');
  reject('covar add --row Score 2', 'NO_SELECTION');
  reject('covar scale --all "Group Name" 2', 'INVALID_VALUE');
  reject('covar set --all "Group Name" MissingCategory', 'INVALID_VALUE');
  reject(request('add', { ...score, all: true, value: 1e309 }), 'INVALID_ARGUMENTS', { parseOnly: true });
  assert.deepEqual(main.snapshot(), before);
  SRCHSTATE.setAxisSearchResultsVec('Row', [2]);
  run('covar add --row Score 2');
  assert.deepEqual(main.data.row.Score.values, [1, 5, 'NA']);
  run(request('scale', { ...score, all: true, value: 3 }));
  assert.deepEqual(main.data.row.Score.values, [3, 15, 'NA']);
  run(request('set', { ...group, value: 'A' }));
  assert.deepEqual(main.data.row['Group Name'].values, ['A', 'A', 'A']);

  const after = main.snapshot();
  reject(request('scale', { ...score, all: true, value: Number.MAX_VALUE }), 'INVALID_VALUE');
  assert.deepEqual(main.snapshot(), after);
});

for (const [operation, operand, editedNumbers] of [
  ['add', 2, [3, 5]],
  ['scale', 3, [3, 9]],
]) {
  test(`covar ${operation} preserves archive missing markers and edits numeric values`, () => {
    const { run, main } = fixture();
    const missing = ['N/A', ' n/a ', '-', '?', 'NA', 'NaN', 'null', '', ' ', null];
    main.data.row.Score.values = [1, '3', ...missing];
    const expected = main.snapshot();
    expected.data.row.Score.values = [...editedNumbers, ...missing];
    expected.version++;

    const response = run(request(operation, { ...score, all: true, value: operand }));
    assert.equal(response.result, undefined);
    assert.equal(response.error, undefined);
    assert.deepEqual(Array.from(run(request('get-values', score)).result), expected.data.row.Score.values);
    assert.deepEqual(main.snapshot(), expected);
  });
}

for (const [operation, operand, expected] of [
  ['add', 2, [3, '!CUT!', 5, 'NA']],
  ['scale', 3, [3, '!CUT!', 9, 'NA']],
  ['set', 7, [7, '!CUT!', 7, 7]],
]) {
  test(`covar ${operation} --all preserves continuous cut positions`, () => {
    const { run, main } = fixture();
    main.data.row.Score.values = [1, '!CUT!', '3', 'NA'];
    run(`covar ${operation} --row --all Score ${operand}`);
    assert.deepEqual(plain(run(request('get-values', score)).result), expected);
  });
}

test('covar set preserves discrete cut positions even when selected explicitly', () => {
  const { run, main, SRCHSTATE } = fixture();
  main.data.row['Group Name'].values = ['A', '!CUT!', 'A'];
  SRCHSTATE.setAxisSearchResultsVec('Row', [1, 2]);
  run('covar set --row "Group Name" B');
  assert.deepEqual(plain(run(request('get-values', group)).result), ['B', '!CUT!', 'A']);
});

test('covar help and result contracts are available with no maps', () => {
  const { EXEC, NgChm: { MMGR }, runDialog, reject, run } = fixture();
  MMGR.getHeatMap = () => null;
  MMGR.getAllHeatMaps = () => [];
  reject('covar list', 'NO_MAPS');
  reject('covar list --map Missing', 'MAP_NOT_FOUND');
  run('covar list', { parseOnly: true });
  const routes = plain(EXEC.getRouteMetadata('covar')).subCommands;
  assert.equal(routes.length, 12);
  const list = routes.find(route => route.subCommand === 'list');
  assert.deepEqual(list.result.required, ['row', 'column']);
  assert.equal(list.sideEffects.readOnly, true);
  const edit = routes.find(route => route.subCommand === 'add-break');
  assert.equal(edit.result, null);
  assert.equal(edit.sideEffects.changesViewerState, true);
  assert.ok(runDialog('covar add-break --help').lines.includes('Usage: covar add-break [--map name] axis name break/category color [index]'));
  assert.ok(runDialog('help covar').lines.includes('covar get-list [--map name] axis'));
});

function summaryFixture(rowSummaryRatio, colSummaryRatio) {
  const env = fixture();
  const { NgChm: { HEAT }, main } = env;
  const { computeCovariateSummary, getRowSummaryRatio, getColSummaryRatio } = HEAT.HeatMap.prototype;
  Object.assign(main.map, { computeCovariateSummary, getRowSummaryRatio, getColSummaryRatio });
  main.map.datalevels = { s: { rowSummaryRatio, colSummaryRatio } };
  return env;
}

for (const operation of ['set', 'add', 'scale']) {
  test(`covar ${operation} rejects malformed selection positions atomically`, () => {
    for (const [invalid, position] of [[1.5, 0.5], [NaN, NaN], [Infinity, Infinity], [-Infinity, -Infinity]]) {
      const { EXEC, run, main, SRCHSTATE } = summaryFixture(2, 1);
      main.data.row.Score.svalues = [2, 'NA'];
      SRCHSTATE.setAxisSearchResultsVec('Row', [1, invalid]);
      assert.deepEqual(Array.from(SRCHSTATE.getAxisSearchResults('row')), [1, invalid]);
      const before = main.snapshot();
      const input = request(operation, { ...score, value: 2 });
      assert.equal(run(input, { parseOnly: true }).result, undefined);
      assertCommandError(EXEC.execCommand(input), 'INDEX_OUT_OF_RANGE',
        `Selection index ${position} is outside the row covariate.`);
      assert.deepEqual(main.snapshot(), before);
    }
  });
}

test('covar set leaves all persisted state unchanged when summary metadata is invalid', () => {
  for (const ratio of [undefined, 0, -2, 1.5, Infinity]) {
    const { EXEC, main } = summaryFixture(ratio, 1);
    main.data.row.Score = { values: [1, 3, 'NA'], svalues: [91, 'NA'] };
    const before = main.snapshot();
    const response = EXEC.execCommand('covar set --row --all Score 7');
    assert.equal(response.error?.code, 'EXECUTION_ERROR', `summary ratio: ${ratio}`);
    assert.deepEqual(main.snapshot(), before, `summary ratio: ${ratio}`);
  }
});

test('identical and skipped-only covariate edits preserve saved summaries and dirty state', () => {
  const { run, main, SRCHSTATE } = summaryFixture(2, 1);
  main.data.row.Score = { values: [3, '3', '!CUT!', 'NA'], svalues: [91, 92] };
  main.data.row['Group Name'] = { values: ['A', 'A', '!CUT!'], svalues: ['B', '!CUT!'] };
  const before = main.snapshot();
  SRCHSTATE.setAxisSearchResultsVec('Row', [1]);
  run('covar set --row Score 3');
  assert.deepEqual(main.snapshot(), before);
  SRCHSTATE.clearAllSearchResults();
  SRCHSTATE.setAxisSearchResultsVec('Row', [2, 3]);
  run('covar set --row Score 3');
  run('covar scale --row Score 1');
  assert.deepEqual(main.snapshot(), before);
  SRCHSTATE.clearAllSearchResults();
  SRCHSTATE.setAxisSearchResultsVec('Row', [3, 4]);
  run('covar add --row Score 5');
  run('covar set --row --all "Group Name" A');
  assert.deepEqual(main.snapshot(), before);
});

test('editing continuous values recomputes fixed-size row windows from mixed storage types', () => {
  const { run, main, SRCHSTATE } = summaryFixture(3, 2);
  main.data.row.Score = { values: ['27', '33', '33', null, '  ', 'NA'], svalues: [0, 0] };
  SRCHSTATE.setAxisSearchResultsVec('Row', [2]);
  run('covar set --row Score 41');
  const { values, svalues } = main.data.row.Score;
  assert.deepEqual(values, ['27', 41, '33', null, '  ', 'NA']);
  assert.deepEqual(Array.from(svalues), [101 / 3, 'NA']);  // [0, 3), [3, 6)
});

test('column summary windows use the column interval and include the partial final window', () => {
  const { run, main, SRCHSTATE } = summaryFixture(2, 3);
  main.data.column.Score = { values: [1, '3', 5, 7, 'NA', 9, 11, 13], svalues: [0, 0, 0] };
  SRCHSTATE.setAxisSearchResultsVec('Column', [8]);
  run('covar set --column Score 17');
  assert.deepEqual(Array.from(main.data.column.Score.svalues), [3, 8, 14]);  // [0, 3), [3, 6), [6, 8)
});

test('continuous summary windows distinguish structural cuts, missing data, and numerical zero', () => {
  const { run, main, SRCHSTATE } = summaryFixture(3, 1);
  main.data.row.Score = {
    values: ['!CUT!', '!CUT!', '!CUT!', '!CUT!', 'NA', null, '!CUT!', '2', '  ', '2', '-2', '?'],
    svalues: [0, 0, 0, 0],
  };
  SRCHSTATE.setAxisSearchResultsVec('Row', [8]);
  run('covar set --row Score 4');
  assert.deepEqual(Array.from(main.data.row.Score.svalues), ['!CUT!', 'NA', 4, 0]);
});

test('continuous summary means stay finite at both ends of the numeric range', () => {
  const { run, main, SRCHSTATE } = summaryFixture(2, 1);
  const max = Number.MAX_VALUE;
  const min = Number.MIN_VALUE;
  main.data.row.Score = {
    values: [1, '1e308', max, max, -max, -max, min, min],
    svalues: [0, 0, 0, 0],
  };
  const expected = main.snapshot();
  expected.data.row.Score.values[0] = 1e308;
  expected.data.row.Score.svalues = [1e308, max, -max, min];
  expected.version++;
  SRCHSTATE.setAxisSearchResultsVec('Row', [1]);
  const response = run('covar set --row Score 1e308');
  assert.equal(response.result, undefined);
  assert.equal(response.error, undefined);
  assert.deepEqual(main.snapshot(), expected);
});

test('continuous summary means retain mixed-sign cancellation after a partial sum overflows', () => {
  const { run, main, SRCHSTATE } = summaryFixture(5, 1);
  const max = Number.MAX_VALUE;
  const min = Number.MIN_VALUE;
  main.data.row.Score = {
    values: [0, max, -max, 5, -max, -max, -max, max, 'N/A', null,
      max, max, 5 * min, -max, -max, max, max, max, max, max],
    svalues: [0, 0, 0, 0],
  };
  const expected = main.snapshot();
  expected.data.row.Score.values[0] = max;
  expected.data.row.Score.svalues = [1, -max / 3, min, max];
  expected.version++;
  SRCHSTATE.setAxisSearchResultsVec('Row', [1]);
  const response = run(request('set', { ...score, value: max }));
  assert.equal(response.result, undefined);
  assert.equal(response.error, undefined);
  assert.deepEqual(main.snapshot(), expected);
});

test('new covariates initialize axis gaps before selected or all edits', () => {
  for (const axis of ['row', 'column']) for (const type of ['continuous', 'discrete']) for (const text of [false, true]) {
    const env = summaryFixture(2, 2);
    const { main, NgChm: { HEAT }, run, SRCHSTATE } = env;
    const proto = HEAT.HeatMap.prototype;
    main.map.getAxisLabels = () => ({ labels: ['L1', '', 'L3'] });
    main.map.getAxisConfig = a => ({ classifications_order: main.order[a], classifications: main.configs[a] });
    main.map.getNumAxisElements = (_a, level) => level === 'd' ? 3 : 2;
    main.map.addCovariate = proto.addCovariate;
    run(request('create', { axis, name: 'New', datatype: type }));
    assert.deepEqual(Array.from(main.data[axis].New.values), ['NA', '!CUT!', 'NA']);
    if (type === 'discrete') run(request('add-break', { axis, covariateName: 'New', changePt: 'A', color: '#112233' }));
    const value = type === 'discrete' ? 'A' : 4;
    const originalSelection = SRCHSTATE.getAxisSearchResults;
    SRCHSTATE.getAxisSearchResults = () => [2];
    const before = main.snapshot();
    run(text ? `covar set --${axis} New ${value}` : request('set', { axis, covariateName: 'New', value }));
    SRCHSTATE.getAxisSearchResults = originalSelection;
    assert.deepEqual(main.snapshot(), before);
    SRCHSTATE.getAxisSearchResults = () => [1];
    run(text ? `covar set --${axis} New ${value}` : request('set', { axis, covariateName: 'New', value }));
    SRCHSTATE.getAxisSearchResults = originalSelection;
    assert.deepEqual(Array.from(main.data[axis].New.values), [value, '!CUT!', 'NA']);
    assert.deepEqual(Array.from(main.data[axis].New.svalues), [value, 'NA']);
    run(text ? `covar set --${axis} --all New ${value}` : request('set', { axis, covariateName: 'New', all: true, value }));
    assert.deepEqual(Array.from(main.data[axis].New.values), [value, '!CUT!', value]);
    assert.deepEqual(Array.from(main.data[axis].New.svalues), [value, value]);
  }
});

test('new covariates preserve missing values on an axis without cuts', () => {
  for (const axis of ['row', 'column']) {
    const { main, NgChm: { HEAT }, run } = summaryFixture(2, 2);
    main.map.getAxisLabels = () => ({ labels: ['L1', 'L2', 'L3'] });
    main.map.getAxisConfig = a => ({ classifications_order: main.order[a], classifications: main.configs[a] });
    main.map.getNumAxisElements = (_a, level) => level === 'd' ? 3 : 2;
    main.map.addCovariate = HEAT.HeatMap.prototype.addCovariate;
    run(request('create', { axis, name: 'No cuts', datatype: 'continuous' }));
    assert.deepEqual(Array.from(main.data[axis]['No cuts'].values), ['NA', 'NA', 'NA']);
    assert.deepEqual(Array.from(main.data[axis]['No cuts'].svalues), ['NA', 'NA']);
  }
});

test('summary excludes cuts from discrete modes and retains finite cancellation', () => {
  const { main } = summaryFixture(3, 3);
  const summarize = (values, type) => Array.from(main.map.computeCovariateSummary('row', values, type));
  assert.deepEqual(summarize(['A', '!CUT!', '!CUT!', '!CUT!', '!CUT!', '!CUT!'], 'discrete'), ['A', '!CUT!']);
  assert.equal(summarize([1e16, 1, -1e16], 'continuous')[0], 1 / 3);
});

test('discrete summary windows retain the existing mode and first-seen tie break', () => {
  const { run, main, SRCHSTATE } = summaryFixture(3, 1);
  main.data.row['Group Name'] = { values: ['A', 'B', 'B', 'A', 'B', 'B', 'A', 'B'], svalues: ['A', 'A', 'A'] };
  SRCHSTATE.setAxisSearchResultsVec('Row', [5]);
  run('covar set --row "Group Name" A');
  assert.deepEqual(Array.from(main.data.row['Group Name'].svalues), ['B', 'A', 'A']);  // [ABB], [AAB], [AB]
});

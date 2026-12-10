import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { loadCommands } from './load-commands.mjs';

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const request = (subCommand, args = {}) => ({ command: 'search', arguments: { subCommand, ...args } });
const searchManager = new Script(readFileSync(new URL('../../NGCHM/WebContent/javascript/SearchManager.js', import.meta.url), 'utf8'), { filename: 'SearchManager.js' });

function fixture({ realSearch = false } = {}) {
  const viewer = loadCommands();
  const { EXEC, MMGR, SRCH, SRCHSTATE } = viewer.NgChm;
  const map = MMGR.getHeatMap();
  const labels = { row: ['match r0', 'skip r1', 'match r2'], column: ['skip c0', 'match c1', 'skip c2'] };
  map.getAxisLabels = axis => ({ labels: labels[axis.toLowerCase()] });
  map.getNumAxisElements = axis => labels[axis.toLowerCase()].length;
  let redraws = 0;
  if (realSearch) {
    // SearchManager only needs element placeholders at startup.
    searchManager.runInNewContext({ NgChm: viewer.NgChm, document: { getElementById: () => ({}) } });
  } else {
    SRCH.setAxisSearchResultsVec = SRCHSTATE.setAxisSearchResultsVec;
    SRCH.searchForLabel = (string, { axis, regex }) => {
      for (const key of ['Row', 'Column']) {
        if (axis !== key && axis !== 'Both') continue;
        SRCHSTATE.clearAllAxisSearchItems(key);
        const values = labels[key.toLowerCase()];
        const matches = values.flatMap((label, i) => (regex ? new RegExp(string).test(label) : label.includes(string)) ? [i + 1] : []);
        SRCHSTATE.setAxisSearchResultsVec(key, matches);
      }
    };
  }
  // Exercise real selection storage without rendering.
  SRCH.clearSearchItems = axis => SRCHSTATE.clearAllAxisSearchItems(axis);
  SRCH.redrawSearchResults = () => redraws++;
  const selection = () => ['Row', 'Column'].map(axis => Array.from(SRCHSTATE.getAxisSearchResults(axis)));
  const run = (input, options) => {
    const response = EXEC.execCommand(input, options);
    assert.equal(response.status, options?.parseOnly ? 'parsed' : 'success', JSON.stringify(response));
    return response;
  };
  return { ...viewer, EXEC, run, selection, redraws: () => redraws };
}

test('label search selects only the requested axes for each input form', () => {
  const { run, selection, redraws } = fixture();
  const examples = [
    ['search labels --row match', [[1, 3], []]],
    [['search', 'labels', '--column', 'match'], [[], [2]]],
    [request('labels', { rowAxis: true, columnAxis: false, string: 'match' }), [[1, 3], []]],
    [request('labels', { columnAxis: true, regex: true, string: '^match' }), [[], [2]]],
    [{ command: 'search', arguments: { tokens: ['labels', '--column', 'match'] } }, [[], [2]]],
    ['search labels match', [[1, 3], [2]]],
    ['search labels --column --row match', [[1, 3], [2]]],
  ];
  for (const [input, expected] of examples) {
    assert.equal(run('search clear').result, undefined);
    assert.equal(run(input).result, undefined);
    assert.deepEqual(selection(), expected, JSON.stringify(input));
  }
  assert.equal(redraws(), 2 * examples.length);
});

test('single-axis label search preserves an existing selection on the other axis', () => {
  const { run, selection } = fixture();
  run('search select column 0');
  run('search labels --row match');
  assert.deepEqual(selection(), [[1, 3], [1]]);
});

test('select normalizes decimal indices before converting to viewer indices', () => {
  const { run, selection, linkouts } = fixture();
  const input = request('select', { axis: 'c', indices: ['0', 2, '02'] });
  const before = structuredClone(input);
  const expected = request('select', { axis: 'column', indices: [0, 2, 2] });
  assert.deepEqual(plain(run(input, { parseOnly: true }).input.inputJSON), expected);
  assert.deepEqual(selection(), [[], []]);
  assert.deepEqual(plain(run(input).input.inputJSON), expected);
  assert.deepEqual(input, before);
  assert.deepEqual(selection(), [[], [1, 3]]);
  assert.deepEqual(Array.from(linkouts.execCommand(request('get-selected', { axis: 'c' }))), [0, 2]);
  assert.equal(run('search select column 1').result, undefined);
  assert.deepEqual(plain(run(['search', 'get-selected', 'column']).result), [1]);
});

test('select rejects malformed and out-of-bounds indices before replacing the selection', () => {
  const { EXEC, run, selection, redraws } = fixture();
  run('search select row 1');
  const before = selection();
  for (const indices of [[], null, '1', [-1], ['1x'], [''], ['  '], [true], [null], [[1]], [1.5], [2 ** 53], Array(1)]) {
    for (const parseOnly of [true, false]) {
      assert.equal(EXEC.execCommand(request('select', { axis: 'row', indices }), { parseOnly }).error?.code, 'INVALID_ARGUMENTS');
    }
  }
  assert.equal(EXEC.execCommand('search select row 1tail').error?.code, 'INVALID_ARGUMENTS');
  const tooLarge = request('select', { axis: 'row', indices: [0, 3] });
  assert.equal(run(tooLarge, { parseOnly: true }).status, 'parsed');
  assert.equal(EXEC.execCommand(tooLarge).error?.code, 'INDEX_OUT_OF_RANGE');
  assert.deepEqual(selection(), before);
  assert.equal(redraws(), 1);
});

test('clear defaults to both axes and allows a single axis without clearing the other', () => {
  const { run, selection, redraws } = fixture();
  run('search labels match');
  assert.equal(run(request('clear', { axis: 'r' }), { parseOnly: true }).input.inputJSON.arguments.axis, 'row');
  assert.deepEqual(selection(), [[1, 3], [2]]);
  run(request('clear', { axis: 'r' }));
  assert.deepEqual(selection(), [[], [2]]);
  run('search clear');
  assert.deepEqual(selection(), [[], []]);
  assert.equal(redraws(), 3);
});

test('covariate search retains single-term, unique-name lookup and does not mutate on errors', () => {
  const { EXEC, NgChm: { MMGR, SRCH }, run, selection, redraws } = fixture();
  const discrete = { color_map: { type: 'discrete' } };
  const continuous = { color_map: { type: 'linear' } };
  const map = MMGR.getHeatMap();
  map.getAxisCovariateConfig = axis => axis === 'row'
    ? { Group: discrete, Shared: discrete }
    : { Score: continuous, Shared: discrete };
  map.getAxisCovariateData = () => ({ Group: { values: ['A', 'B', 'A'] } });
  SRCH.getSelectedDiscreteSelections = (terms, values) => {
    assert.deepEqual(plain(terms), ['A']);
    return values.flatMap((value, i) => terms.includes(value) ? [i + 1] : []);
  };
  SRCH.continuousCovarSearch = (_map, axis, name, value) => {
    assert.deepEqual([_map, axis, name], [map, 'column', 'Score']);
    return value === '>2' ? [true, [2]] : [false, []];
  };
  run('search covariate Group A');
  run(request('covariate', { covariateName: 'Score', string: '>2' }));
  assert.deepEqual(selection(), [[1, 3], [2]]);
  const rejects = [
    ['search covariate --row Shared A', 'AMBIGUOUS_COVARIATE'],
    ['search covariate NotFound A', 'UNKNOWN_COVARIATE'],
    ['search covariate Score bad', 'INVALID_SEARCH'],
    ['search covariate Group A B', 'INVALID_ARGUMENTS'],
  ];
  for (const [input, code] of rejects) assert.equal(EXEC.execCommand(input).error?.code, code);
  assert.deepEqual(selection(), [[1, 3], [2]]);
  assert.equal(redraws(), 2);
});

for (const [leaf, positionals, fields] of [
  ['labels', [], {}],
  ['covariate', ['Group'], { covariateName: 'Group' }],
]) {
  const tokens = [leaf, ...positionals, ''];
  for (const [form, input] of [
    ['text', `search ${[leaf, ...positionals].join(' ')} ""`],
    ['token array', ['search', ...tokens]],
    ['arguments.tokens', { command: 'search', arguments: { tokens } }],
    ['structured', request(leaf, { ...fields, string: '' })],
  ]) {
    test(`search ${leaf} rejects an empty query (${form})`, () => {
      const { EXEC, NgChm: { MMGR }, run, selection, redraws } = fixture({ realSearch: true });
      const map = MMGR.getHeatMap();
      map.getAxisCovariateConfig = axis => axis === 'row' ? { Group: { color_map: { type: 'discrete' } } } : {};
      map.getAxisCovariateData = () => ({ Group: { values: ['A', '', 'B'] } });
      run('search select row 0');
      run('search select column 1');

      const unchanged = { status: 'error', code: 'INVALID_ARGUMENTS', selection: selection(), redraws: redraws() };
      const attempt = options => {
        const { status, error } = EXEC.execCommand(input, options);
        return { status, code: error?.code, selection: selection(), redraws: redraws() };
      };
      assert.deepEqual(
        { parseOnly: attempt({ parseOnly: true }), execution: attempt() },
        { parseOnly: unchanged, execution: unchanged },
      );
    });
  }
}

test('search help and metadata describe only real flags, results, and effects', () => {
  const { EXEC, NgChm: { MMGR }, runDialog } = fixture();
  MMGR.getHeatMap = MMGR.getHeatMapByName = () => assert.fail('help and argument validation must not look up a map');
  const help = runDialog('search labels --row --help');
  assert.deepEqual(help.errors, []);
  assert.ok(help.lines.includes('Usage: search labels [--map name] [--row] [--column] [--regex] string'));
  assert.ok(help.lines.some(line => line.startsWith('--row:')));
  assert.ok(runDialog('help search').lines.includes('search select [--map name] axis index ...'));
  const routes = plain(EXEC.getRouteMetadata('search')).subCommands;
  const getSelected = routes.find(route => route.subCommand === 'get-selected');
  assert.deepEqual(getSelected.result, { type: 'array', items: { type: 'integer', minimum: 0 } });
  assert.equal(getSelected.sideEffects.readOnly, true);
  assert.equal(routes.find(route => route.subCommand === 'select').result, null);
  assert.equal(routes.find(route => route.subCommand === 'labels').sideEffects.changesViewerState, true);
  for (const input of [
    'search labels --wat match', 'search labels --row --row match',
    request('labels', { rowAxis: 1, string: 'match' }), 'search get-selected both',
  ]) {
    for (const parseOnly of [true, false]) assert.equal(EXEC.execCommand(input, { parseOnly }).error?.code, 'INVALID_ARGUMENTS');
  }
});

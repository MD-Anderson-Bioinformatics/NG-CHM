import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { loadCommands } from './load-commands.mjs';

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const request = (subCommand, args = {}) => ({ command: 'search', arguments: { subCommand, ...args } });
const searchManager = new Script(readFileSync(new URL('../../NGCHM/WebContent/javascript/SearchManager.js', import.meta.url), 'utf8'), { filename: 'SearchManager.js' });

function fixture({ render = false } = {}) {
  const viewer = loadCommands();
  const { EXEC, MMGR, SRCH, SRCHSTATE, SUM, UTIL, PIM } = viewer.NgChm;
  const map = MMGR.getHeatMap();
  const labels = { row: ['match', 'match suffix', 'MATCH'], column: ['skip c0', 'match', 'skip c2'] };
  map.actualLabels = axis => labels[axis.toLowerCase()];
  map.getAxisLabels = axis => ({ labels: labels[axis.toLowerCase()] });
  map.getNumAxisElements = axis => labels[axis.toLowerCase()].length;
  map.getAxisCovariateOrder = () => [];
  map.getSearchOptions = () => [];
  let redraws = 0;
  const notifications = [];
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { style: {}, options: [{}], selectedIndex: 0, value: 'Both' });
    return elements.get(id);
  } };
  searchManager.runInNewContext({ NgChm: viewer.NgChm, document });
  // Exercise the real matcher and selection storage without rendering.
  UTIL.closeCheckBoxDropdown = () => {};
  SUM.clearSelectionMarks = SUM.redrawSelectionMarks = SUM.drawTopItems = () => {};
  PIM.postSelectionToPlugins = (axis, type) => notifications.push([axis, type]);
  if (render) {
    viewer.NgChm.DVW.detailMaps = [];
    viewer.NgChm.DET.updateDisplayedLabels = viewer.NgChm.DET.updateSelections = () => {};
    const redraw = SRCH.redrawSearchResults;
    SRCH.redrawSearchResults = (...args) => { redraws++; redraw(...args); };
  } else {
    SRCH.showSearchResults = () => {};
    SRCH.redrawSearchResults = () => redraws++;
  }
  SRCH.clearSearchItems = axis => SRCHSTATE.clearAllAxisSearchItems(axis);
  SRCH.configSearchInterface(map);
  const selection = () => ['Row', 'Column'].map(axis => Array.from(SRCHSTATE.getAxisSearchResults(axis)));
  const run = (input, options) => {
    const response = EXEC.execCommand(input, options);
    assert.equal(response.status, options?.parseOnly ? 'parsed' : 'success', JSON.stringify(response));
    return response;
  };
  return { ...viewer, EXEC, run, selection, labels, notifications, elements, redraws: () => redraws };
}

test('label searches report zero matches after redraw and recover on later hits', () => {
  for (const structured of [false, true]) {
    const { run, selection, elements, labels } = fixture({ render: true });
    labels.row.push('unique');
    const command = (value, extra = {}) => structured
      ? request('labels', { string: value, ...extra })
      : `search labels ${extra.rowAxis ? '--row ' : ''}${value}`;
    const display = () => elements.get('search_display_text').innerText;
    const toolbar = () => ['search_on', 'search_text', 'search_target'].map(id => elements.get(id).value);
    const before = toolbar();
    assert.equal(run(command('absent')).result, 0);
    assert.deepEqual(selection(), [[], []]);
    assert.match(display(), /no matches/i);
    assert.match(display(), /Rows - 0 Columns - 0/);
    assert.equal(run(command('match')).result, 3);
    assert.deepEqual(selection(), [[1, 3], [2]]);
    assert.equal(display(), 'Selected: Rows - 2 Columns - 1');
    assert.equal(run(command('absent', { rowAxis: true })).result, 0);
    assert.deepEqual(selection(), [[], [2]]);
    assert.match(display(), /no matches/i);
    assert.match(display(), /Rows - 0 Columns - 1/);
    assert.equal(run(command('match')).result, 3);
    assert.equal(display(), 'Selected: Rows - 2 Columns - 1');
    assert.equal(run(command('unique')).result, 1);
    assert.deepEqual(selection(), [[4], []]);
    assert.equal(display(), 'Selected: Rows - 1 Columns - 0');
    assert.deepEqual(toolbar(), before);
  }
});

test('label search counts surviving non-gap matches only on searched axes', () => {
  const { run, selection, elements, labels } = fixture({ render: true });
  labels.row = ['', 'gene'];
  labels.column = ['sample'];
  const query = (string, extra = {}) => request('labels', { rowAxis: true, regex: true, string, ...extra });
  assert.equal(run(query('^$')).result, 0);
  assert.deepEqual(selection(), [[], []]);
  assert.match(elements.get('search_display_text').innerText, /no matches/i);
  assert.equal(run(query('.*')).result, 1);
  assert.deepEqual(selection(), [[2], []]);
  run('search select column 0');
  assert.equal(run(query('^$')).result, 0);
  assert.deepEqual(selection(), [[], [1]]);
  assert.match(elements.get('search_display_text').innerText, /no matches/i);
  assert.equal(run(query('.*')).result, 1);
  assert.deepEqual(selection(), [[2], [1]]);
});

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
    assert.equal(run(input).result, expected[0].length + expected[1].length);
    assert.deepEqual(selection(), expected, JSON.stringify(input));
  }
  assert.equal(redraws(), 2 * examples.length);
});

test('single-axis label search preserves an existing selection on the other axis', () => {
  const { run, selection, notifications } = fixture();
  run('search select column 0');
  run('search labels --map "Second Map" --row match');
  assert.deepEqual(selection(), [[1, 3], [1]]);
  assert.deepEqual(notifications, [['column', 'standardClick'], ['row', 'standardClick']]);
});

test('label search uses one regex and invalid regex preserves selection during parse and execution', () => {
  const { EXEC, run, labels, selection, redraws, notifications } = fixture();
  labels.row = ['Tumor sample', 'Tumor sample 2', 'sample', 'unrelated'];
  run('search select column 1');
  run(request('labels', { rowAxis: true, regex: true, string: String.raw`^tumor sample \d$|^sample$` }));
  assert.deepEqual(selection(), [[2, 3], [2]]);
  const before = { selection: selection(), redraws: redraws(), notifications: notifications.slice() };
  for (const parseOnly of [true, false]) {
    const response = EXEC.execCommand('search labels --row --regex "["', { parseOnly });
    assert.equal(response.status, 'error');
    assert.equal(response.error?.code, 'INVALID_SEARCH');
    assert.deepEqual({ selection: selection(), redraws: redraws(), notifications }, before);
  }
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
      const { EXEC, NgChm: { MMGR }, run, selection, redraws } = fixture();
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
  const labelsRoute = routes.find(route => route.subCommand === 'labels');
  assert.equal(labelsRoute.result.type, 'integer');
  assert.equal(labelsRoute.result.minimum, 0);
  assert.equal(labelsRoute.sideEffects.changesViewerState, true);
  assert.ok(labelsRoute.errors.includes('INVALID_SEARCH'));
  for (const input of [
    'search labels --wat match', 'search labels --row --row match',
    request('labels', { rowAxis: 1, string: 'match' }), 'search get-selected both',
  ]) {
    for (const parseOnly of [true, false]) assert.equal(EXEC.execCommand(input, { parseOnly }).error?.code, 'INVALID_ARGUMENTS');
  }
});

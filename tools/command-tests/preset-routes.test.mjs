import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const request = (subCommand, args = {}) => ({ command: 'preset', arguments: { subCommand, ...args } });
const name = 'Test palette';
const args = { datatype: 'continuous', name };
const colors = ['#AaBbCc', '#123DEF'];

function run(EXEC, input, options) {
  const response = EXEC.execCommand(input, options);
  assert.equal(response.status, options?.parseOnly ? 'parsed' : 'success', JSON.stringify(response));
  return plain(response.result);
}

test('preset creation and replacement work without an output sink', () => {
  const { NgChm: { EXEC }, linkouts, messages } = loadCommands();
  const create = request('set-colors', { datatype: 'c', name, colors });
  const preview = EXEC.execCommand(create, { parseOnly: true });
  assert.equal(preview.status, 'parsed');
  assert.deepEqual(plain(preview.input.inputJSON), request('set-colors', { ...args, colors }));
  assert.equal(EXEC.execCommand(request('get-colors', args)).error?.code, 'UNKNOWN_PRESET');
  assert.equal(run(EXEC, create), undefined);
  assert.deepEqual(create.arguments.colors, colors);
  assert.deepEqual(run(EXEC, request('get-colors', args)), colors);
  assert.equal(run(EXEC, request('get-missing', args)), '#000000');
  assert.equal(run(EXEC, request('set-missing', { ...args, color: '#FF0099' })), undefined);
  const replacement = ['#fffAAA', '#ABCDEF'];
  run(EXEC, ['preset', 'set-colors', 'continuous', name, ...replacement]);
  assert.deepEqual(Array.from(linkouts.execCommand(`preset get-colors c "${name}"`)), replacement);
  assert.equal(run(EXEC, request('get-missing', args)), '#FF0099');
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('preset mutations preserve their confirmations with an output sink', () => {
  const { runDialog, NgChm: { EXEC } } = loadCommands();
  const examples = [
    [`preset set-colors continuous "${name}" ${colors.join(' ')}`, `Added continuous preset '${name}'`],
    [`preset set-colors continuous "${name}" #110022 #ff8800`, `Replaced colors in continuous preset '${name}'`],
    [`preset set-missing continuous "${name}" #123456`, `Replaced missing color in continuous preset '${name}'`],
  ];
  for (const [input, line] of examples) {
    assert.deepEqual(runDialog(input), { lines: [line], errors: [] });
  }
  assert.deepEqual(run(EXEC, request('get-colors', args)), ['#110022', '#ff8800']);
  assert.equal(run(EXEC, request('get-missing', args)), '#123456');
  assert.deepEqual(runDialog(`preset remove continuous "${name}"`), { lines: [`Removed continuous preset '${name}'`], errors: [] });
  assert.equal(EXEC.execCommand(request('get-colors', args)).error?.code, 'UNKNOWN_PRESET');
  run(EXEC, request('set-colors', { ...args, colors }));
  assert.equal(run(EXEC, request('remove', args)), undefined);
  assert.equal(EXEC.execCommand(request('get-missing', args)).error?.code, 'UNKNOWN_PRESET');
});

for (const route of ['text', 'structured']) {
  test(`remove deletes only the named middle preset via ${route}`, () => {
    const { NgChm: { EXEC }, linkouts, runDialog } = loadCommands();
    const target = { datatype: 'discrete', name: 'Palette 3' };
    const neighbors = ['Palette 2', 'Greyscale', 'Cyan Yellow'];
    const snapshot = () => neighbors.map(name => run(EXEC, request('get-colors', { datatype: 'discrete', name })));
    const beforeNeighbors = snapshot();
    const beforeList = runDialog('preset list');
    const matching = beforeList.lines.filter(line => line.trim().startsWith('Palette 3:'));
    assert.equal(matching.length, 1);
    const input = route === 'text' ? 'preset remove discrete "Palette 3"' : request('remove', target);
    const response = route === 'text' ? EXEC.execCommand(input) : linkouts.execCommand2(input);
    assert.equal(response.status, 'success');
    assert.equal(EXEC.execCommand(request('get-colors', target)).error?.code, 'UNKNOWN_PRESET');
    assert.deepEqual(snapshot(), beforeNeighbors);
    const afterList = runDialog('preset list');
    assert.deepEqual(afterList, { ...beforeList, lines: beforeList.lines.filter(line => line !== matching[0]) });
    const missing = route === 'text' ? 'preset remove discrete "No such preset"' : request('remove', { ...target, name: 'No such preset' });
    assert.equal(EXEC.execCommand(missing).error?.code, 'UNKNOWN_PRESET');
    assert.deepEqual(runDialog('preset list'), afterList);
  });
}

test('missing presets produce one structured error and maintain legacy getter return values', () => {
  const { NgChm: { EXEC }, linkouts, messages } = loadCommands();
  for (const [subCommand, extra] of [['show'], ['get-colors'], ['get-missing'], ['set-missing', { color: '#112233' }], ['remove']]) {
    const input = request(subCommand, { ...args, ...extra });
    const preview = EXEC.execCommand(input, { parseOnly: true });
    assert.equal(preview.status, 'parsed');
    const expected = subCommand.startsWith('get-') ? null : undefined;
    const failure = EXEC.execCommand(input);
    assert.equal(failure.status, 'error');
    assert.equal(failure.error.code, 'UNKNOWN_PRESET');
    assert.equal(failure.result, expected);
    assert.equal(linkouts.execCommand(input), expected);
  }
  assert.equal(messages.errors.length, 5);
  assert.ok(messages.errors.every(message => message === 'Continuous preset Test palette does not exist.'));
});

test('invalid or parse-only changes cannot alter a preset or create one', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  const current = { datatype: 'continuous', name: 'Blue Red' };
  const snapshot = () => [run(EXEC, request('get-colors', current)), run(EXEC, request('get-missing', current)), runDialog('preset list')];
  const before = snapshot();
  for (const input of [
    request('set-colors', { ...current, colors: ['#123456'] }),
    request('set-colors', { ...current, colors: ['#123456', 'invalid'] }),
    request('set-colors', { ...current, colors: ['#123456', null] }),
    request('set-colors', { ...current, colors: ['#123456', , '#123456'] }),
    request('set-colors', { ...current, colors: '#123456' }),
    request('set-colors', { ...args, colors: [] }),
    request('set-colors', { ...args, datatype: 'wrong', colors }),
    request('set-colors', { ...args, name: '', colors }),
    request('set-missing', { ...current, color: 42 }),
    'preset set-missing continuous "Blue Red" #123456 excess',
    { command: 'preset', arguments: { tokens: ['remove', 'continuous', 'Blue Red'], name } },
    'preset list excess',
  ]) {
    for (const parseOnly of [true, false]) {
      assert.equal(EXEC.execCommand(input, { parseOnly }).error?.code, 'INVALID_ARGUMENTS', JSON.stringify(input));
    }
  }
  run(EXEC, request('set-colors', { ...args, colors }), { parseOnly: true });
  run(EXEC, request('remove', current), { parseOnly: true });
  assert.deepEqual(snapshot(), before);
});

test('preset help, results and token compatibility are backed by route metadata', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  const existing = { datatype: 'continuous', name: 'Blue Red' };
  const inputs = [
    'preset get-colors c "Blue Red"', ['preset', 'get-colors', 'continuous', 'Blue Red'],
    { command: 'preset', arguments: { tokens: ['get-colors', 'continuous', 'Blue Red'] } }, request('get-colors', existing),
  ];
  for (const input of inputs) {
    const result = EXEC.execCommand(input);
    assert.equal(result.status, 'success');
    assert.deepEqual(plain(result.input.inputJSON), request('get-colors', existing));
    assert.deepEqual(plain(result.result), ['#0000FF', '#FFFFFF', '#FF0000']);
    result.result[0] = '#fab123';
  }
  assert.equal(run(EXEC, request('get-colors', existing))[0], '#0000FF');
  const routes = plain(EXEC.getRouteMetadata('preset')).subCommands;
  assert.deepEqual(routes.map(route => route.subCommand).sort(), ['get-colors', 'get-missing', 'list', 'remove', 'set-colors', 'set-missing', 'show']);
  assert.equal(routes.find(route => route.subCommand === 'get-colors').result.type, 'array');
  assert.equal(routes.find(route => route.subCommand === 'set-colors').sideEffects.changesViewerState, true);
  assert.equal(routes.find(route => route.subCommand === 'show').result, null);
  assert.ok(runDialog('preset set-colors --help').lines.includes('Usage: preset set-colors datatype name color ...'));
  assert.ok(runDialog('help preset').lines.includes('preset remove datatype name'));
  assert.ok(runDialog('preset show continuous "Blue Red"').lines.includes('Missing: #000000'));
});

test('preference palette names from commands are passed to the table as text nodes, not markup', () => {
  const { NgChm: { EXEC, PALETTES } } = loadCommands();
  const label = 'Blue <b>and</b> Red';
  assert.equal(EXEC.execCommand(['preset', 'set-colors', 'continuous', label, ...colors]).status, 'success');
  const cells = [];
  const table = { addRow: row => cells.push(...row), addBlankSpace() {}, addIndent() {}, popIndent() {} };
  PALETTES.addPredefinedPalettes(table, 'dl1', () => {}, 'row', 'continuous');
  assert.equal(cells.some(value => typeof value === 'string' && value.includes(label)), false);
  assert.ok(cells.some(value => typeof value === 'object' && value.textContent?.trim() === label));
});

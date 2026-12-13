import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const plain = value => JSON.parse(JSON.stringify(value));

function output() {
  const lines = [];
  return { lines, write: line => lines.push(line), error() {}, indent() {}, unindent() {} };
}

test('explicit and flag help share a validated named request and render the same option help', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const request = { command: 'help', arguments: { topic: 'search', leaf: 'labels' } };
  const expected = output();
  assert.equal(EXEC.execCommand('help search labels', { output: expected }).status, 'success');
  assert.ok(expected.lines.includes('Options:'));
  assert.ok(expected.lines.some(line => line.startsWith('--regex: ')));
  for (const input of [request, ['help', 'search', 'labels'], 'search labels --row --help',
    'help search labels --help', { command: 'help', arguments: { tokens: ['search', 'labels'] } }]) {
    const sink = output();
    const response = EXEC.execCommand(input, { output: sink });
    assert.equal(response.status, 'success');
    assert.deepEqual(plain(response.input.inputJSON), request);
    assert.deepEqual(sink.lines, expected.lines);
  }
});

test('an explicitly empty subcommand must not redirect to group help', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  for (const input of [
    'heatmap "" --help', ['heatmap', '', '--help'],
    { command: 'heatmap', arguments: { tokens: ['', '--help'] } },
    { command: 'heatmap', arguments: { subCommand: '' } },
  ]) {
    for (const parseOnly of [false, true]) {
      const sink = output();
      const reply = EXEC.execCommand(input, { parseOnly, output: sink });
      assert.equal(reply.status, 'error', JSON.stringify(input));
      assert.equal(reply.error?.code, 'INVALID_ARGUMENTS');
      assert.deepEqual(sink.lines, []);
    }
  }
  const rejected = runDialog('heatmap "" --help');
  assert.deepEqual(rejected.errors, ['heatmap: a subcommand is required.']);
  assert.ok(!rejected.lines.includes('Usage:'));
  assert.ok(runDialog('heatmap --help').lines.includes('heatmap list'));
});

test('explicit help rejects unknown targets and excess arguments even without an output sink', () => {
  const { NgChm: { EXEC } } = loadCommands();
  for (const [input, code] of [
    ['help search labels extra', 'INVALID_ARGUMENTS'],
    [{ command: 'help', arguments: { leaf: 'labels' } }, 'INVALID_ARGUMENTS'],
    ['help heatmap nonexistent', 'UNKNOWN_SUBCOMMAND'],
    ['help nonexistent', 'UNKNOWN_COMMAND'],
  ]) {
    for (const parseOnly of [false, true]) assert.equal(EXEC.execCommand(input, { parseOnly }).error?.code, code);
  }
});

for (const leaf of [undefined, 'registered', 'handled-by-legacy-help']) {
  test(`explicit legacy help delegates ${leaf ?? 'the command'} with the original request and result`, () => {
    const { NgChm: { EXEC, UTIL }, linkouts } = loadCommands();
    const command = 'legacy';
    const args = leaf === undefined ? [command] : [command, leaf];
    const received = [];
    const raw = { legacyHelp: true };
    UTIL.registerCommand(command, () => assert.fail('help must not execute the command'), (req, res) => {
      received.push({ command: req.command, args: [...req.args] });
      res.output.write('Legacy help.');
      res.value = raw;
    }, new Map([['registered', {}]]));
    const tokens = ['help', ...args];
    const request = { command: 'help', arguments: { topic: command, ...(leaf === undefined ? {} : { leaf }) } };
    for (const input of [tokens.join(' '), tokens, request]) {
      assert.equal(EXEC.execCommand(input, { parseOnly: true }).status, 'parsed');
      assert.deepEqual(received, []);
      const sink = output();
      const response = EXEC.execCommand(input, { output: sink, showResult: false });
      assert.equal(response.status, 'success', response.error?.message);
      assert.deepEqual(received.splice(0), [{ command, args }]);
      assert.equal(response.result, raw);
      assert.deepEqual(sink.lines, ['Legacy help.']);
    }
    assert.equal(linkouts.execCommand(tokens), raw);
  });
}

// Token behavior inherited from the Stage 7 parent (4254fd9030666eccb99351391134d151063867d0).
for (const [label, tail] of [
  ['an empty leaf', ['']],
  ['a trailing --help', ['registered', '--help']],
  ['a long tail', ['custom-leaf', '--format', 'long form', '--', 'extra']],
]) {
  test(`explicit legacy token help preserves ${label}`, () => {
    const { NgChm: { EXEC, UTIL }, linkouts } = loadCommands();
    const command = 'legacy';
    const args = [command, ...tail];
    const tokens = ['help', ...args];
    const request = { command: 'help', arguments: { tokens: args } };
    const received = [];
    const raw = { legacyHelp: true };
    UTIL.registerCommand(command, () => assert.fail('help must not execute the command'), (req, res) => {
      received.push({ command: req.command, args: [...req.args] });
      res.output.write('Legacy help.');
      res.value = raw;
    }, new Map([['registered', {}]]));
    for (const input of [tokens.map(token => JSON.stringify(token)).join(' '), tokens, request]) {
      const sink = output();
      const response = EXEC.execCommand(input, { output: sink, showResult: false });
      assert.equal(response.status, 'success', response.error?.message);
      assert.deepEqual(received.splice(0), [{ command, args }]);
      assert.deepEqual(plain(response.input.inputJSON), request);
      assert.equal(response.result, raw);
      assert.deepEqual(sink.lines, ['Legacy help.']);

      const drySink = output();
      const parsed = EXEC.execCommand(input, { parseOnly: true, output: drySink });
      assert.equal(parsed.status, 'parsed', parsed.error?.message);
      assert.deepEqual(plain(parsed.input.inputJSON), request);
      assert.equal(parsed.result, undefined);
      assert.deepEqual(received, []);
      assert.deepEqual(drySink.lines, []);
    }
    assert.equal(linkouts.execCommand(tokens), raw);
    assert.deepEqual(received, [{ command, args }]);
  });
}

test('explicit legacy token help returns the exact Promise stored in res.value', () => {
  const { NgChm: { EXEC, UTIL }, linkouts } = loadCommands();
  const raw = Promise.resolve('legacy help');
  UTIL.registerCommand('legacy', () => assert.fail('help must not execute the command'), (_req, res) => {
    res.value = raw;
  });
  const tokens = ['help', 'legacy'];
  const response = EXEC.execCommand(tokens);
  assert.equal(response.status, 'success', response.error?.message);
  assert.equal(response.result, raw);
  assert.equal(linkouts.execCommand(tokens), raw);
});

test('all three inputs discover the same detached viewer catalog, including discovery itself', () => {
  const { NgChm: { EXEC, CM, MMGR }, linkouts } = loadCommands();
  // Discovery is also available at startup, before the viewer has a map.
  MMGR.getHeatMap = MMGR.getAllHeatMaps = () => { assert.fail('discovery must not read the map store'); };
  const input = { command: '*metadata', arguments: {} };
  const expected = EXEC.execCommand('*metadata');
  assert.equal(expected.status, 'success');
  assert.equal(expected.result.name, '*metadata');
  assert.equal(expected.result.kind, 'command-group');
  assert.equal(expected.result.version, CM.version);
  assert.deepEqual(plain(expected.result.commands.map(entry => entry.command).sort()),
    ['*metadata', 'covar', 'heatmap', 'help', 'preset', 'redraw', 'search']);
  for (const form of [['*metadata'], input]) {
    const response = EXEC.execCommand(form);
    assert.deepEqual(plain(response.input.inputJSON), input);
    assert.equal(response.status, 'success');
    assert.deepEqual(plain(response.result), plain(expected.result));
  }
  const raw = linkouts.execCommand(['*metadata']);
  assert.deepEqual(plain(raw), plain(expected.result));
  raw.commands[0].description = 'changed';
  assert.deepEqual(plain(EXEC.execCommand('*metadata').result), plain(expected.result));
  assert.equal(EXEC.execCommand(input, { parseOnly: true }).status, 'parsed');
  assert.equal(EXEC.execCommand(input, { parseOnly: true }).result, undefined);
  for (const bad of ['*metadata extra', { ...input, arguments: { extra: true } }]) {
    assert.equal(EXEC.execCommand(bad).error?.code, 'INVALID_ARGUMENTS');
    assert.equal(EXEC.execCommand(bad, { parseOnly: true }).error?.code, 'INVALID_ARGUMENTS');
  }
});

test('the serialized catalog covers each canonical built-in route and describes only leaves as executable', () => {
  const { NgChm: { EXEC, UTIL }, runDialog } = loadCommands();
  const catalog = plain(EXEC.execCommand('*metadata').result);
  for (const group of catalog.commands) {
    const routes = UTIL.getCommand(group.command).routes;
    const leaves = group.subCommands ?? [group];
    if (group.subCommands) {
      assert.deepEqual(Object.keys(group).sort(), ['command', 'description', 'subCommands']);
      assert.ok(runDialog(`help ${group.command}`).lines.includes(group.description));
    }
    assert.deepEqual(leaves.map(leaf => leaf.subCommand ?? ''),
      [...routes].filter(([key, route]) => key === route.subCommand).map(([key]) => key));
    for (const leaf of leaves) {
      assert.equal(typeof leaf.description, 'string');
      assert.ok(Array.isArray(leaf.arguments));
      assert.ok(Array.isArray(leaf.errors));
      assert.ok(Array.isArray(leaf.preconditions));
      assert.ok(Array.isArray(leaf.examples));
      assert.equal(typeof leaf.sideEffects.changesViewerState, 'boolean');
      assert.ok(Object.hasOwn(leaf, 'result'));
      assert.ok(runDialog(`help ${group.command}${leaf.subCommand ? ' ' + leaf.subCommand : ''}`).lines.includes(`Usage: ${leaf.usage}`));
    }
  }
  const discovery = catalog.commands.find(entry => entry.command === '*metadata');
  assert.equal(discovery.result.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.ok(discovery.result.properties.commands.items.oneOf.length >= 2);
  assert.equal(catalog.execution, 'synchronous');
  assert.ok(Object.hasOwn(catalog.commonErrors, 'PARSE_ERROR'));
  assert.ok(Object.hasOwn(catalog.commonErrors, 'OUTPUT_ERROR'));
  assert.deepEqual(catalog.errorSchema.required, ['code', 'message']);
});

test('published examples round-trip to their advertised route in every input form', () => {
  const { NgChm: { EXEC } } = loadCommands();
  for (const group of plain(EXEC.execCommand('*metadata').result).commands) {
    const examples = (group.subCommands ?? [group]).flatMap(leaf => leaf.examples.map(example => ({ leaf, ...example })));
    assert.ok(examples.length > 0, `${group.command} has no example`);
    for (const { leaf, text, tokens, object } of examples) {
      assert.equal(object.arguments.subCommand, leaf.subCommand);
      for (const form of [text, tokens, object]) {
        const parsed = EXEC.execCommand(form, { parseOnly: true });
        assert.equal(parsed.status, 'parsed', JSON.stringify(form));
        assert.deepEqual(plain(parsed.input.inputJSON), object);
      }
    }
  }
});

for (const [kind, metadata] of [
  ['no contract', undefined],
  ['no examples', { description: 'Extension without examples.' }],
  ['partial example', { examples: [{ arguments: {} }] }],
  ['malformed example', { examples: [{ text: 'extension "' }] }],
  ['disagreeing example', { examples: [{ text: 'extension text-value', arguments: { value: 'object-value' } }] }],
]) {
  test(`late routes with ${kind} cannot change the serialized built-in catalog`, () => {
    const { NgChm: { EXEC } } = loadCommands();
    const baseline = JSON.stringify(EXEC.execCommand('*metadata').result);
    let calls = 0;
    EXEC.registerRoute('extension', {
      metadata,
      parse: ([value]) => ({ value }),
      execute: ({ value }) => { calls++; return value; },
      help: sink => sink.write('Extension help.'),
    });
    const discovery = EXEC.execCommand('*metadata');
    assert.equal(discovery.status, 'success', discovery.error?.message);
    assert.ok(JSON.stringify(discovery.result) === baseline, 'discovery must be byte-identical');
    assert.equal(calls, 0);
    assert.equal(EXEC.execCommand('extension text-value').result, 'text-value');
    const sink = output();
    assert.equal(EXEC.execCommand('help extension', { output: sink }).status, 'success');
    assert.deepEqual(sink.lines, ['Extension help.']);
  });
}

test('late leaves in built-in groups remain executable but are not published', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const baseline = JSON.stringify(EXEC.execCommand('*metadata').result);
  EXEC.registerRoute('search', {
    execute: () => 'custom result',
    metadata: { description: 'Search extension.', examples: [{ text: 'search extension' }] },
  }, 'extension');
  const discovery = EXEC.execCommand('*metadata');
  assert.equal(discovery.status, 'success');
  assert.ok(JSON.stringify(discovery.result) === baseline, 'discovery must be byte-identical');
  assert.equal(EXEC.execCommand('search extension').result, 'custom result');
  const sink = output();
  assert.equal(EXEC.execCommand('search extension --help', { output: sink }).status, 'success');
  assert.ok(sink.lines.includes('Search extension.'));
});

test('a late leaf cannot replace the built-in group description', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const baseline = JSON.stringify(EXEC.execCommand('*metadata').result);
  const before = output();
  EXEC.execCommand('help search', { output: before });
  EXEC.registerRoute('search', {
    execute: () => 'custom result',
    groupDescription: 'Replacement description.',
  }, 'extension');
  const after = output();
  assert.equal(EXEC.execCommand('help search', { output: after }).status, 'success');
  assert.deepEqual(after.lines, [...before.lines, 'search extension']);
  assert.ok(JSON.stringify(EXEC.execCommand('*metadata').result) === baseline, 'discovery must be byte-identical');
});

const axes = ['row', 'column'];
const datatypes = ['discrete', 'continuous'];
for (const [command, subCommand, name, canonical, args, tail] of [
  ['heatmap', 'get-labels', 'axis', axes, {}, value => [value]],
  ['search', 'clear', 'axis', [...axes, 'both'], {}, value => [value]],
  ['covar', 'create', 'datatype', datatypes, { axis: 'row', name: 'Group' }, value => ['row', 'Group', value]],
  ['covar', 'set', 'axis', axes, { all: true, covariateName: 'Group', value: '2' }, value => ['--all', '--axis', value, 'Group', '2']],
  ['preset', 'get-colors', 'datatype', datatypes, {}, (value, { name }) => [value, name]],
]) {
  test(`published prefixes for ${command} ${subCommand} ${name} match command normalization`, () => {
    const { NgChm: { EXEC, MMGR, SRCH } } = loadCommands();
    const map = MMGR.getHeatMap();
    map.getAxisCovariateConfig = () => subCommand === 'set' ? { Group: { color_map: { type: 'continuous' } } } : {};
    map.getAxisCovariateData = () => ({ Group: { values: [1] } });
    map.getAxisCovariateOrder = () => [];
    map.addCovariate = map.setUnAppliedChanges = map.summarizeCovariate = () => {};
    SRCH.clearSearchItems = SRCH.redrawSearchResults = () => {};

    const catalog = plain(EXEC.execCommand('*metadata').result);
    const leaf = catalog.commands.find(entry => entry.command === command).subCommands.find(entry => entry.subCommand === subCommand);
    const schema = leaf.arguments.find(arg => arg.name === name).schema;
    const prefixes = canonical.flatMap(full => Array.from(full, (_, index) => full.slice(0, index + 1)));
    assert.deepEqual([...schema.enum].sort(), prefixes.sort());

    for (const spelling of [...schema.enum, '', 'unknown', canonical[0].toUpperCase()]) {
      const full = canonical.find(value => spelling && value.startsWith(spelling));
      const otherArgs = command === 'preset' ? { name: full === 'discrete' ? 'Palette 1' : 'Blue Red' } : args;
      const tokens = [command, subCommand, ...tail(spelling, otherArgs)];
      const request = { command, arguments: { subCommand, ...otherArgs, [name]: spelling } };
      for (const input of [tokens.map(token => JSON.stringify(token)).join(' '), tokens, request]) {
        const response = EXEC.execCommand(input);
        assert.equal(response.status, full ? 'success' : 'error', `${JSON.stringify(input)}: ${response.error?.message}`);
        if (full) assert.equal(response.input.inputJSON.arguments[name], full);
        else assert.equal(response.error.code, 'INVALID_ARGUMENTS');
      }
    }
  });
}

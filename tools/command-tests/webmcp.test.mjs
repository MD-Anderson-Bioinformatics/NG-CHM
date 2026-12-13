import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const plain = value => JSON.parse(JSON.stringify(value));

function loadWebMCP({ search = '?webmcp=1', top, register = () => {} } = {}) {
  const tools = [];
  const modelContext = {
    registerTool(tool, options) {
      assert.equal(this, modelContext);
      tools.push(tool);
      return register(tool, options);
    },
  };
  const env = loadCommands({ location: { search }, top, modelContext });
  return { ...env, tools };
}

test('opted-in viewers register one browser tool that reads the real command result without UI output', async () => {
  const { tools, NgChm: { EXEC }, messages } = loadWebMCP();
  assert.equal(tools.length, 1);
  const [tool] = tools;
  assert.equal(tool.name, 'ng-chm-viewer-command');
  assert.equal(tool.annotations.readOnlyHint, true);
  const expected = { status: 'success', result: plain(EXEC.execCommand('heatmap get-labels row').result) };
  const inputs = [
    'heatmap get-labels row',
    ['heatmap', 'get-labels', 'row'],
    { command: 'heatmap', arguments: { subCommand: 'get-labels', axis: 'row' } },
  ];
  for (const command of inputs) {
    assert.deepEqual(plain(await tool.execute({ command })), expected);
  }
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('WebMCP is only enabled by the opt-in URL in a top-level viewer', () => {
  for (const options of [{ search: '' }, { search: '?webmcp=0' }, { top: {} }]) {
    const { tools, NgChm: { EXEC } } = loadWebMCP(options);
    assert.deepEqual(tools, []);
    assert.equal(EXEC.execCommand('heatmap list').status, 'success');
  }
  const { messages, NgChm: { EXEC } } = loadCommands({ location: { search: '?webmcp=1' } });
  assert.deepEqual(messages, { logs: [], errors: [] });
  assert.equal(EXEC.execCommand('heatmap list').status, 'success');
});

test('registration failures do not stop viewer startup or cause an unhandled rejection', async () => {
  for (const register of [
    () => { throw new Error('unavailable'); },
    () => Promise.reject(new Error('duplicate tool')),
  ]) {
    const { tools, NgChm: { EXEC } } = loadWebMCP({ register });
    assert.equal(tools.length, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(EXEC.execCommand('heatmap list').status, 'success');
  }
});

test('the advertised WebMCP heatmap leaf and alias inventory matches live callable routes', async () => {
  const { tools, NgChm: { EXEC } } = loadWebMCP();
  const [tool] = tools;
  const [text, tokens, structured] = tool.inputSchema.properties.command.oneOf;
  assert.equal(text.type, 'string');
  assert.equal(tokens.items.type, 'string');
  const selectors = ['list', 'info', 'show', 'get-label-types', 'get-labels'];
  assert.deepEqual(plain(tokens.prefixItems[1].enum), selectors);
  assert.deepEqual(plain(structured.properties.arguments.oneOf.map(schema => schema.properties.subCommand.const)), selectors);
  for (const subCommand of selectors) {
    const command = { command: 'heatmap', arguments: { subCommand } };
    if (subCommand.startsWith('get-')) command.arguments.axis = 'r';
    const expected = EXEC.execCommand(command);
    assert.equal(expected.status, 'success');
    assert.deepEqual(plain(await tool.execute({ command })), { status: 'success', result: plain(expected.result) });
  }
});

test('WebMCP never enters the middleware for unadvertised routes', async () => {
  const { tools, NgChm: { EXEC } } = loadWebMCP();
  const [tool] = tools;
  let calls = 0;
  EXEC.registerRoute('heatmap', {
    parse() { calls++; return {}; },
    middleware: [args => { calls++; return args; }],
    execute() { calls++; },
  }, 'custom');
  for (const command of [
    'heatmap custom', ['heatmap', 'custom'], { command: 'heatmap', arguments: { subCommand: 'custom' } },
    'redraw --map "Current Map"', ['search', 'select', 'row', '0'], 'preset list', '*metadata list',
    { command: 'search', arguments: { subCommand: 'select', axis: 'row', indices: [0] } },
  ]) {
    assert.equal((await tool.execute({ command })).error?.code, 'COMMAND_NOT_EXPOSED');
  }
  for (const command of [
    { command: 'heatmap', arguments: { subCommand: 'list', tokens: ['custom'] } },
    { command: 'heatmap', arguments: { tokens: ['custom'] } },
  ]) assert.equal((await tool.execute({ command })).error?.code, 'INVALID_ARGUMENTS');
  assert.equal(calls, 0);
});

test('WebMCP rejects help redirects before entering the help route', async t => {
  for (const [form, command] of [
    ['text', 'heatmap list --help'],
    ['tokens', ['heatmap', 'get-labels', '--help', 'row']],
  ]) {
    await t.test(form, async () => {
      const { tools: [tool], NgChm: { UTIL } } = loadWebMCP();
      const help = UTIL.getCommand('help').routes.get('');
      const { parse, middleware } = help;
      const calls = { parse: 0, middleware: 0 };
      help.parse = tokens => { calls.parse++; return parse(tokens); };
      help.middleware = [args => { calls.middleware++; return args; }, ...middleware];

      const response = await tool.execute({ command });
      assert.equal(response.error?.code, 'COMMAND_NOT_EXPOSED');
      assert.deepEqual(calls, { parse: 0, middleware: 0 });
    });
  }
});

test('late replacements of advertised route names do not become WebMCP tools', async () => {
  const { tools, NgChm: { UTIL } } = loadWebMCP();
  const [tool] = tools;
  let calls = 0;
  UTIL.registerCommand('heatmap', () => { calls++; }, () => {});
  const response = await tool.execute({ command: 'heatmap list' });
  assert.equal(response.error?.code, 'COMMAND_NOT_EXPOSED');
  assert.equal(calls, 0);
});

test('WebMCP reports command failures as structured data without an output sink', async () => {
  const { tools, NgChm: { MMGR } } = loadWebMCP();
  const [tool] = tools;
  MMGR.getHeatMap = () => null;
  MMGR.getAllHeatMaps = () => [];
  for (const [command, code] of [
    ['heatmap info', 'NO_MAPS'],
    [['heatmap', 'info', '--map', 'missing'], 'MAP_NOT_FOUND'],
    ['heatmap get-labels bad-axis', 'INVALID_ARGUMENTS'],
    [{ command: 'heatmap', arguments: { subCommand: 'list', extra: true } }, 'INVALID_ARGUMENTS'],
    ['heatmap info "', 'PARSE_ERROR'],
    [['heatmap', 'get-labels', 0], 'INVALID_ARGUMENTS'],
  ]) {
    const response = await tool.execute({ command });
    assert.equal(response.status, 'error');
    assert.equal(response.error.code, code);
    assert.equal(typeof response.error.message, 'string');
  }
  assert.equal((await tool.execute({ command: 'heatmap list', showResult: true })).error.code, 'INVALID_ARGUMENTS');
  assert.deepEqual(plain(await tool.execute({ command: 'heatmap list' })), { status: 'success', result: [] });
});

test('an option value spelled --help remains data, not a help request', async () => {
  const { tools, NgChm: { MMGR } } = loadWebMCP();
  const [tool] = tools;
  const map = MMGR.getHeatMapByName('Second Map');
  MMGR.getHeatMapByName = name => name === '--help' ? map : undefined;
  const response = await tool.execute({ command: 'heatmap get-labels --map "--help" row' });
  assert.deepEqual(plain(response), { status: 'success', result: ['gene B'] });
  const trailing = await tool.execute({ command: ['heatmap', 'show', '--map', '--help'] });
  assert.equal(trailing.status, 'success');
  assert.equal(trailing.result.mapName, 'Second Map');
});

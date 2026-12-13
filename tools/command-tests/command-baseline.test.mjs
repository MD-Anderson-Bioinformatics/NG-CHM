import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const tokens = ['heatmap', 'get-labels', '--map', 'Second Map', 'column'];
const columnLabels = ['sample B', 'sample C'];

function assertIncludesLine(lines, expected) {
  assert.ok(lines.includes(expected), `Missing ${JSON.stringify(expected)} in ${JSON.stringify(lines)}`);
}

test('the command dialog parses quoted text and displays the result', () => {
  const { runDialog } = loadCommands();
  const { lines, errors } = runDialog('heatmap get-labels --map "Second Map" column');

  assert.deepEqual(errors, []);
  assert.equal(lines[0], 'Result:');
  assert.deepEqual(JSON.parse(lines.slice(1).join('\n')), columnLabels);
});

test('linkouts.execCommand returns raw labels for token-array input', () => {
  const { linkouts, messages } = loadCommands();
  const result = linkouts.execCommand(tokens);

  assert.ok(Array.isArray(result));
  assert.deepEqual(Array.from(result), columnLabels);
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('linkouts.execCommand2 is the structured engine alias without changing the raw adapter', () => {
  const { NgChm, linkouts, messages } = loadCommands();
  assert.equal(linkouts.execCommand2, NgChm.EXEC.execCommand);

  const response = linkouts.execCommand2(tokens);
  assert.equal(response.status, 'success');
  assert.deepEqual(Array.from(response.result), columnLabels);
  assert.equal(response.input.inputJSON.arguments.subCommand, 'get-labels');
  const preview = linkouts.execCommand2(tokens, { parseOnly: true });
  assert.equal(preview.status, 'parsed');
  assert.equal(preview.result, undefined);
  const failure = linkouts.execCommand2(['not-a-command']);
  assert.equal(failure.status, 'error');
  assert.equal(failure.error.code, 'UNKNOWN_COMMAND');
  assert.deepEqual(Array.from(linkouts.execCommand(tokens)), columnLabels);
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('linkouts.execCommand can print the result without changing its return value', () => {
  const { linkouts, messages } = loadCommands();
  linkouts.showLinkoutOutput(true);
  const result = linkouts.execCommand(tokens);

  assert.deepEqual(Array.from(result), columnLabels);
  assert.deepEqual(messages.errors, []);
  assert.equal(messages.logs[0], 'Result:');
  assert.deepEqual(JSON.parse(messages.logs.slice(1).join('\n')), columnLabels);
});

test('linkouts.execCommand returns undefined for an output-only command', () => {
  const { linkouts, messages } = loadCommands();

  assert.equal(linkouts.execCommand(['help']), undefined);
  const lines = messages.logs.map((line) => line.trim());
  assertIncludesLine(lines, 'Available commands:');
  assertIncludesLine(lines, 'heatmap');
  assert.deepEqual(messages.errors, []);
});

test('linkouts.execCommand returns a raw scalar for a preset query', () => {
  const { linkouts, messages } = loadCommands();

  assert.equal(linkouts.execCommand(['preset', 'get-missing', 'continuous', 'Blue Red']), '#000000');
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('linkouts.execCommand returns null for a missing preset', () => {
  const { linkouts, messages } = loadCommands();

  assert.equal(linkouts.execCommand(['preset', 'get-missing', 'continuous', 'Not a preset']), null);
  assert.deepEqual(messages.errors, ['Continuous preset Not a preset does not exist.']);
});

test('linkouts.execCommand returns undefined and reports an unknown command', () => {
  const { linkouts, messages } = loadCommands();

  assert.equal(linkouts.execCommand(['not-a-command']), undefined);
  assert.deepEqual(messages.errors, ['Unknown command: not-a-command']);
  assertIncludesLine(messages.logs, 'Available commands:');
});

test('linkouts.execCommand accepts text and preserves the raw return value', () => {
  const { linkouts, messages } = loadCommands();
  assert.deepEqual(Array.from(linkouts.execCommand('heatmap get-labels --map "Second Map" column')), columnLabels);
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('linkouts.execCommand accepts the legacy token bridge in a structured command', () => {
  const { linkouts, messages } = loadCommands();
  const command = {
    command: 'heatmap',
    arguments: { tokens: tokens.slice(1) },
  };

  assert.deepEqual(Array.from(linkouts.execCommand(command)), columnLabels);
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('the command dialog shows the available commands for bare help', () => {
  const { runDialog } = loadCommands();
  const { lines, errors } = runDialog('help');

  assert.deepEqual(errors, []);
  for (const line of ['Available commands:', 'help', 'heatmap', 'preset', 'covar', 'search']) {
    assertIncludesLine(lines, line);
  }
});

test('the command dialog shows subcommands for help heatmap', () => {
  const { runDialog } = loadCommands();
  const { lines, errors } = runDialog('help heatmap');

  assert.deepEqual(errors, []);
  assertIncludesLine(lines, 'Usage:');
  assertIncludesLine(lines, 'heatmap info [--map name]');
  assertIncludesLine(lines, 'heatmap get-labels [--map name] axis');
});

test('the command dialog shows leaf usage and options for --help', () => {
  const { runDialog } = loadCommands();
  const { lines, errors } = runDialog('heatmap get-labels --help');

  assert.deepEqual(errors, []);
  assertIncludesLine(lines, 'Usage: heatmap get-labels [--map name] axis');
  assertIncludesLine(lines, 'Options:');
  assert.ok(lines.some((line) => line.startsWith('--map name')));
});

test('the command dialog displays parse errors as errors, not results', () => {
  const { runDialog } = loadCommands();
  const { lines, errors } = runDialog('heatmap get-labels --map "Second Map');

  assert.deepEqual(errors, ['Parser: Unterminated double-quote string']);
  assert.ok(!lines.includes('Result:'));
});

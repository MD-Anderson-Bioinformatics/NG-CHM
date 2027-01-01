import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCommands } from './load-commands.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));

test('unexpected exceptions are logged by identity and validation is not logged', () => {
  const { NgChm: { EXEC, UTIL }, rawErrors } = loadCommands();
  const failure = new Error('private detail');
  EXEC.registerRoute('throws', { execute() { throw failure; } });
  UTIL.registerCommand('old-throws', () => { throw failure; }, () => {});
  for (const command of ['throws', 'old-throws']) {
    const response = EXEC.execCommand(command);
    assert.equal(response.error.code, 'EXECUTION_ERROR');
    assert.equal(response.error.message, 'Command execution failed.');
  }
  EXEC.execCommand('missing');
  assert.equal(rawErrors.length, 2);
  assert.equal(rawErrors[0][0], failure);
  assert.equal(rawErrors[1][0], failure);
});

test('large typed arrays are cloned without enumerating their indices', () => {
  let enumerated = 0;
  function TrackedObject(value) { return Object(value); }
  Object.setPrototypeOf(TrackedObject, Object);
  TrackedObject.prototype = Object.prototype;
  TrackedObject.keys = value => {
    if (ArrayBuffer.isView(value)) enumerated++;
    return Object.keys(value);
  };
  const { NgChm: { EXEC } } = loadCommands({ Object: TrackedObject });
  EXEC.registerRoute('large-typed', { middleware: [args => args], execute(args) { args.value[0] = 9; } });
  const value = new Uint8Array(100000);
  value[0] = 3;
  const response = EXEC.execCommand({ command: 'large-typed', arguments: { value } });
  assert.equal(response.status, 'success', JSON.stringify(response.error));
  assert.equal(value[0], 3);
  assert.equal(enumerated, 0);
});

test('ordinary typed arrays stay isolated from caller and canonical input', () => {
  const { NgChm: { EXEC } } = loadCommands();
  EXEC.registerRoute('typed', { middleware: [args => args], execute(args) { args.value[0] = 9; } });
  const value = new Uint8Array([3]);
  const response = EXEC.execCommand({ command: 'typed', arguments: { value } });
  assert.equal(response.status, 'success');
  assert.equal(value[0], 3);
  assert.equal(response.input.inputJSON.arguments.value[0], 3);
});

test('the first output failure wins over a subsequent handler exception', () => {
  const { NgChm: { EXEC }, rawErrors } = loadCommands();
  const sinkError = new Error('sink detail');
  const handlerError = new Error('handler detail');
  EXEC.registerRoute('both-fail', { execute(_args, output) { output.write('x'); throw handlerError; } });
  const output = { write() { throw sinkError; }, error() {}, indent() {}, unindent() {} };
  const response = EXEC.execCommand('both-fail', { output });
  assert.equal(response.error.code, 'OUTPUT_ERROR');
  assert.equal(response.error.message, 'Command output failed.');
  assert.deepEqual(rawErrors.map(args => args[0]), [sinkError, handlerError]);
});

test('shared parser and middleware results never reach the next callback', () => {
  const { NgChm: { EXEC } } = loadCommands();
  let calls = 0;
  const value = () => ({ data: new Uint8Array(new SharedArrayBuffer(8)) });
  EXEC.registerRoute('parser-shared', { parse: value, middleware: [args => { calls++; return args; }], execute() { calls++; } });
  EXEC.registerRoute('middleware-shared', { middleware: [value, args => { calls++; return args; }], execute() { calls++; } });
  for (const command of ['parser-shared', 'middleware-shared']) {
    assert.equal(EXEC.execCommand(command).error?.code, 'INVALID_ARGUMENTS');
  }
  assert.equal(calls, 0);
});

test('serialization failure preserves executed raw results and reports output error', () => {
  const { NgChm: { EXEC, UTIL }, messages } = loadCommands();
  let effects = 0;
  const raw = { value: 1n };
  EXEC.registerRoute('raw', { execute() { effects++; return raw; } });
  UTIL.registerCommand('old-raw', (_req, res) => { effects++; res.value = raw; }, () => {});
  const output = { write() {}, error() {}, indent() {}, unindent() {} };
  for (const command of ['raw', 'old-raw']) {
    const response = EXEC.execCommand(command, { output });
    assert.equal(response.error?.code, 'OUTPUT_ERROR');
    assert.equal(response.result, raw);
    assert.equal(EXEC.execCommand(command, { output, showResult: false }).status, 'success');
    assert.equal(EXEC.execCommand(command).status, 'success');
  }
  assert.equal(effects, 6);
  assert.equal(messages.errors.length, 2);
});

test('shared-backed structured arguments are rejected before middleware', () => {
  const { NgChm: { EXEC } } = loadCommands();
  let calls = 0;
  EXEC.registerRoute('shared', { middleware: [args => { calls++; return args; }], execute() { calls++; } });
  const shared = new SharedArrayBuffer(8);
  for (const value of [shared, new Uint8Array(shared), new DataView(shared), new Map([['x', new Uint8Array(shared)]])]) {
    const request = { command: 'shared', arguments: { nested: [value] } };
    assert.equal(EXEC.execCommand(request).error?.code, 'INVALID_ARGUMENTS');
    assert.equal(request.arguments.nested[0], value);
  }
  assert.equal(calls, 0);
});

function registerCounter(exec) {
  let count = 0;
  exec.registerRoute('counter', {
    parse(tokens) {
      if (tokens.length !== 1) throw new exec.CommandError('INVALID_ARGUMENTS', 'Expected one increment.');
      return { amount: Number(tokens[0]) };
    },
    middleware: [
      (args) => {
        if (Object.keys(args).length !== 1 || !Number.isSafeInteger(args.amount)) {
          throw new exec.CommandError('INVALID_ARGUMENTS', 'Expected an integer amount.');
        }
        return args;
      },
    ],
    execute({ amount }) {
      count += amount;
      return count;
    },
  }, 'add');
  return () => count;
}

test('registered routes normalize text, tokens and structured arguments and run once per call', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const count = registerCounter(EXEC);
  const arguments_ = Object.freeze({ subCommand: 'add', amount: 2 });
  const command = Object.freeze({ command: 'counter', arguments: arguments_ });
  const inputs = ['counter add 2', ['counter', 'add', '2'], command];
  const results = inputs.map((input) => EXEC.execCommand(input));

  assert.deepEqual(results.map(({ status }) => status), ['success', 'success', 'success']);
  assert.deepEqual(results.map(({ input }) => plain(input.inputJSON)), [command, command, command]);
  assert.deepEqual(results.map(({ result }) => result), [2, 4, 6]);
  assert.equal(count(), 6);
  assert.deepEqual(plain(command), { command: 'counter', arguments: { subCommand: 'add', amount: 2 } });
});

test('parseOnly validates a mutating route without running it', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const count = registerCounter(EXEC);
  const response = EXEC.execCommand('counter add 2', { parseOnly: true });
  assert.equal(response.status, 'parsed');
  assert.deepEqual(plain(response.input.inputJSON), { command: 'counter', arguments: { subCommand: 'add', amount: 2 } });
  assert.equal(response.result, undefined);
  assert.equal(EXEC.execCommand('counter add bad', { parseOnly: true }).error?.code, 'INVALID_ARGUMENTS');
  assert.equal(count(), 0);
});

test('malformed input yields a structured error without running a handler', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const count = registerCounter(EXEC);
  const inputs = [
    [null, 'INVALID_COMMAND'],
    [Object.create({ command: 'counter' }), 'INVALID_COMMAND'],
    [new Date(), 'INVALID_COMMAND'],
    [[], 'INVALID_COMMAND'],
    [['counter', , '2'], 'INVALID_ARGUMENTS'],
    [['counter', 'add', 2], 'INVALID_ARGUMENTS'],
    ['  ', 'INVALID_COMMAND'],
    ['counter "', 'PARSE_ERROR'],
    ['wrong', 'UNKNOWN_COMMAND'],
    ['counter', 'INVALID_ARGUMENTS'],
    [{ command: 'counter', arguments: null }, 'INVALID_ARGUMENTS'],
    [{ command: 'counter', arguments: [] }, 'INVALID_ARGUMENTS'],
    [{ command: 'counter', arguments: { subCommand: ['add'], amount: 2 } }, 'INVALID_ARGUMENTS'],
    [{ command: 'counter', arguments: { subCommand: 'wrong', amount: 2 } }, 'UNKNOWN_SUBCOMMAND'],
    ['counter wrong 2', 'UNKNOWN_SUBCOMMAND'],
    ['counter add 2 extra', 'INVALID_ARGUMENTS'],
    [{ command: 'counter', arguments: { subCommand: 'add', amount: 2, extra: true } }, 'INVALID_ARGUMENTS'],
  ];
  for (const [input, code] of inputs) {
    const response = EXEC.execCommand(input);
    assert.equal(response.status, 'error');
    assert.equal(response.error.code, code);
    assert.equal(typeof response.error.message, 'string');
  }
  assert.equal(count(), 0);
});

test('unexpected handler exceptions use a serializable execution error', () => {
  const { NgChm: { EXEC } } = loadCommands();
  EXEC.registerRoute('broken', {
    execute() { throw new Error('implementation detail'); },
  });
  const response = EXEC.execCommand('broken');
  assert.equal(response.status, 'error');
  assert.deepEqual(plain(response.error), { code: 'EXECUTION_ERROR', message: 'Command execution failed.' });
});

test('registration rejects async handlers and duplicate or conflicting names', () => {
  const { NgChm: { EXEC } } = loadCommands();
  registerCounter(EXEC);
  const standalone = { execute: () => 1 };
  assert.throws(() => EXEC.registerRoute('async', { async execute() {} }), /synchronous/);
  assert.throws(() => EXEC.registerRoute('counter', standalone, 'add'), /conflicting/);
  assert.throws(() => EXEC.registerRoute('counter', standalone), /conflicting/);
  assert.throws(() => EXEC.registerRoute('help', standalone, 'extra'), /conflicting/);
  assert.throws(() => EXEC.registerRoute('heatmap', standalone, 'show'), /conflicting/);
  assert.throws(() => EXEC.registerRoute('heatmap', { ...standalone, metadata: { aliases: ['info'] } }, 'extra'), /conflicting/);
  assert.equal(EXEC.execCommand('heatmap extra').error.code, 'UNKNOWN_SUBCOMMAND');
  EXEC.registerRoute('counter', { ...standalone, execute: () => 2 }, 'size');
  assert.equal(EXEC.execCommand('counter size').result, 2);
});

test('middleware cannot mutate caller-owned nested arguments', () => {
  const { NgChm: { EXEC } } = loadCommands();
  EXEC.registerRoute('repeat', {
    middleware: [({ words }) => { words.push('done'); return { words }; }],
    execute({ words }) { return words.join(' '); },
  });
  const request = { command: 'repeat', arguments: { words: ['go'] } };
  assert.equal(EXEC.execCommand(request).result, 'go done');
  assert.deepEqual(request.arguments.words, ['go']);
});

test('the normalized request is independent of execution-time edits', () => {
  const { NgChm: { EXEC } } = loadCommands();
  EXEC.registerRoute('take', {
    parse: (words) => ({ words }),
    execute: ({ words }) => words.shift(),
  });
  const response = EXEC.execCommand('take first second');
  assert.equal(response.result, 'first');
  assert.deepEqual(plain(response.input.inputJSON.arguments), { words: ['first', 'second'] });
});

test('invalid execution options do not run a handler', () => {
  const { NgChm: { EXEC } } = loadCommands();
  const count = registerCounter(EXEC);
  for (const options of [null, [], { parseOnly: 'false' }, { showResult: 1 }]) {
    assert.equal(EXEC.execCommand('counter add 2', options).error.code, 'INVALID_OPTIONS');
  }
  assert.equal(count(), 0);
});

test('a returned promise is rejected without advertising a pending result', () => {
  const { NgChm: { EXEC } } = loadCommands();
  EXEC.registerRoute('promise', { execute: () => Promise.reject(new Error('fixture')) });
  const response = EXEC.execCommand('promise');
  assert.equal(response.status, 'error');
  assert.equal(response.error.code, 'ASYNC_UNSUPPORTED');
  assert.equal(response.result, undefined);
});

test('legacy commands share the envelope and preserve raw results without an output sink', () => {
  const { NgChm: { EXEC, UTIL }, messages } = loadCommands();
  const leaves = new Map([['list', { route: (_req, res) => { res.value = ['Example']; } }]]);
  const help = () => {};
  UTIL.registerCommand('legacy', (req, res, next) => EXEC.doSubCommand(leaves, help, req, res, next), help, leaves);
  const command = { command: 'legacy', arguments: { tokens: ['list'] } };
  for (const input of ['legacy list', ['legacy', ...command.arguments.tokens], command]) {
    const response = EXEC.execCommand(input);
    assert.equal(response.status, 'success');
    assert.deepEqual(plain(response.input.inputJSON), command);
    assert.deepEqual(plain(response.result), ['Example']);
  }
  const missing = EXEC.execCommand('legacy wrong');
  assert.equal(missing.error.code, 'UNKNOWN_SUBCOMMAND');
  assert.equal(missing.result, undefined);
  assert.equal(EXEC.execCommand({ command: 'legacy', arguments: { tokens: ['wrong'] } }).error.code, 'UNKNOWN_SUBCOMMAND');
  assert.equal(EXEC.execCommand({ command: 'legacy', arguments: { tokens: ['list', 1] } }).error.code, 'INVALID_ARGUMENTS');
  assert.deepEqual(messages, { logs: [], errors: [] });
});

test('parseOnly does not add a preset through the legacy token input form', () => {
  const { NgChm: { EXEC }, linkouts, messages } = loadCommands();
  const mutation = ['preset', 'set-colors', 'continuous', 'Parse-only fixture', '#000000', '#ffffff'];
  assert.equal(EXEC.execCommand(mutation, { parseOnly: true, output: NgChmOutput() }).status, 'parsed');
  assert.equal(EXEC.execCommand('preset unknown', { parseOnly: true }).error.code, 'UNKNOWN_SUBCOMMAND');
  assert.deepEqual(messages, { logs: [], errors: [] });
  assert.equal(linkouts.execCommand(['preset', 'get-missing', 'continuous', 'Parse-only fixture']), null);
  assert.equal(EXEC.execCommand(mutation).status, 'success');
  assert.equal(linkouts.execCommand(['preset', 'get-missing', 'continuous', 'Parse-only fixture']), '#000000');

  function NgChmOutput() {
    const fail = () => { assert.fail('parseOnly must not use the output sink'); };
    return { write: fail, error: fail, indent: fail, unindent: fail };
  }
});

test('new route help works in the dialog without executing the route', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  let executions = 0;
  EXEC.registerRoute('counter', {
    execute() { executions++; },
    help(output) { output.write('Add to the counter.'); },
  }, 'add');
  assert.ok(runDialog('help counter').lines.some((line) => /counter add/.test(line)));
  for (const text of ['help counter add', 'counter add --help']) {
    assert.deepEqual(runDialog(text), { lines: ['Add to the counter.'], errors: [] });
  }
  assert.equal(executions, 0);
});

test('parseOnly and execution reject the same non-cloneable normalized arguments', () => {
  const { NgChm: { EXEC } } = loadCommands();
  let executions = 0;
  EXEC.registerRoute('bad-parser', {
    parse: () => ({ value: () => 1 }),
    execute() { executions++; },
  });
  const parsed = EXEC.execCommand('bad-parser', { parseOnly: true });
  const executed = EXEC.execCommand('bad-parser');
  assert.equal(parsed.status, 'error');
  assert.deepEqual(parsed.error, executed.error);
  assert.equal(executions, 0);
});

test('parseOnly validates help targets without calling a help or execution handler', () => {
  const { NgChm: { EXEC } } = loadCommands();
  let calls = 0;
  EXEC.registerRoute('counter', {
    execute() { calls++; },
    help() { calls++; },
  }, 'add');
  const inputs = [
    ['counter wrong --help', 'UNKNOWN_SUBCOMMAND'],
    ['help counter wrong', 'UNKNOWN_SUBCOMMAND'],
    [{ command: 'help', arguments: { tokens: ['counter', 'wrong'] } }, 'UNKNOWN_SUBCOMMAND'],
    ['help not-registered', 'UNKNOWN_COMMAND'],
  ];
  for (const [input, code] of inputs) {
    assert.equal(EXEC.execCommand(input, { parseOnly: true }).error?.code, code);
    assert.equal(EXEC.execCommand(input).error?.code, code);
  }
  assert.equal(EXEC.execCommand('counter add --help', { parseOnly: true }).status, 'parsed');
  assert.equal(calls, 0);
});

test('help can describe itself without redispatching', () => {
  const { NgChm: { EXEC }, runDialog } = loadCommands();
  assert.equal(EXEC.execCommand('help help', { parseOnly: true }).status, 'parsed');
  assert.equal(EXEC.execCommand('help help').status, 'success');
  const { lines, errors } = runDialog('help help');
  assert.ok(lines.includes('Usage: help [command [subcommand]]'));
  assert.deepEqual(errors, []);
});

test('throwing output callbacks cannot escape the envelope or replace the original command error', () => {
  const { NgChm: { EXEC } } = loadCommands();
  let executions = 0;
  EXEC.registerRoute('with-output', {
    execute(_args, output) {
      executions++;
      output.indent();
      return 'done';
    },
  });
  const fail = () => { throw new Error('output fixture'); };
  const usable = { write() {}, error() {}, indent() {}, unindent() {} };
  for (const key of ['write', 'unindent']) {
    const res = EXEC.execCommand('with-output', { output: { ...usable, [key]: fail } });
    assert.equal(res.status, 'error');
    assert.equal(res.error.code, 'OUTPUT_ERROR');
    assert.equal(res.result, 'done');
  }
  const res = EXEC.execCommand('not-registered', { output: { ...usable, error: fail } });
  assert.equal(res.status, 'error');
  assert.equal(res.error.code, 'UNKNOWN_COMMAND');
  assert.equal(executions, 2);
});

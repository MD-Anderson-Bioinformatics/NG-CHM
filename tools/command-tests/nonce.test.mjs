import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCommands } from './load-commands.mjs';

const nonce = '01af101112131415161718191a1b';
const crypto = {
  getRandomValues(bytes) {
    assert.equal(bytes.length, 16);
    assert.equal(bytes.BYTES_PER_ELEMENT, 1);
    bytes.set([0, 1, 10, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
    return bytes;
  },
};

test('the shared nonce helper retains the existing byte encoding', () => {
  const { NgChm } = loadCommands({ crypto });
  assert.equal(NgChm.UTIL.getNewNonce(), nonce);
});

test('the legacy plugin nonce export still provides the same encoding', () => {
  const { NgChm } = loadCommands({ crypto });
  assert.equal(NgChm.PIM.getNewNonce(), nonce);
});

test('a regular plugin uses the shared nonce for its URL and registration', () => {
  const { NgChm } = loadCommands({ crypto });
  NgChm.UTIL.getNewNonce = () => 'sharednonce';
  const plugin = { src: 'https://example.test/plugin?mode=plot', name: 'Test plugin' };
  const iframe = NgChm.PIM.createPluginInstance('panel-plugin', plugin);

  assert.equal(iframe.dataset.nonce, 'sharednonce');
  assert.equal(new URL(iframe.src).searchParams.get('nonce'), iframe.dataset.nonce);
  assert.equal(NgChm.PIM.getPluginInstance(iframe.dataset.nonce).iframe, iframe);
});

test('a blob plugin receives its registered nonce as a load message', () => {
  const { NgChm } = loadCommands({ crypto });
  const iframe = NgChm.PIM.createPluginInstance('panel-plugin', {
    src: 'blob:https://example.test/plugin', name: 'Test blob plugin',
  });
  const messages = [];
  iframe.contentWindow = { postMessage: (message) => messages.push(message.vanodi) };
  iframe.onload();

  assert.equal(iframe.src, 'blob:https://example.test/plugin');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].op, 'nonce');
  assert.equal(messages[0].nonce, nonce);
  assert.equal(iframe.dataset.nonce, nonce);
});
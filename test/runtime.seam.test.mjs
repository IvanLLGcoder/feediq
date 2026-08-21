import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as client from '../extension/src/runtime/client-runtime.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the client facade throws clearly before a runtime is installed', () => {
  const calls = [
    () => client.getClientRuntime(),
    () => client.bridgeGet('/health'),
    () => client.bridgePost('/grades', {}),
    () => client.getPrefs(),
    () => client.setPrefs({}),
    () => client.onPrefsChanged(() => {}),
    () => client.youtubeRequest('https://www.youtube.com/', {}),
    () => client.openSettings(),
    () => client.copyText('x'),
    () => client.reportClientError(new Error('x')),
    () => client.capabilities.mainWorldFetch,
  ];
  for (const call of calls) assert.throws(call, /client runtime is not installed/i);
});

test('the client facade forwards calls and capabilities to an installed fake', async () => {
  const calls = [];
  const record = (name, value) => (...args) => {
    calls.push([name, args]);
    return value;
  };
  const fake = {
    bridgeGet: record('bridgeGet', Promise.resolve('get-result')),
    bridgePost: record('bridgePost', Promise.resolve('post-result')),
    getPrefs: record('getPrefs', Promise.resolve({ enabled: true })),
    setPrefs: record('setPrefs', Promise.resolve({ enabled: false })),
    onPrefsChanged: record('onPrefsChanged', 'unsubscribe'),
    youtubeRequest: record('youtubeRequest', Promise.resolve({ status: 200 })),
    openSettings: record('openSettings', 'opened'),
    copyText: record('copyText', Promise.resolve(true)),
    reportClientError: record('reportClientError', undefined),
    capabilities: { mainWorldFetch: true },
  };
  client.installClientRuntime(fake);

  assert.equal(client.getClientRuntime(), fake);
  assert.equal(await client.bridgeGet('/health', { timeoutMs: 1 }), 'get-result');
  assert.equal(await client.bridgePost('/grade', { id: 1 }, { timeoutMs: 2 }), 'post-result');
  assert.deepEqual(await client.getPrefs(), { enabled: true });
  assert.deepEqual(await client.setPrefs({ enabled: false }), { enabled: false });
  assert.equal(client.onPrefsChanged(() => {}), 'unsubscribe');
  assert.deepEqual(await client.youtubeRequest('https://www.youtube.com/x', { method: 'POST' },
    { mainWorld: true }), { status: 200 });
  assert.equal(client.openSettings(), 'opened');
  assert.equal(await client.copyText('copy me'), true);
  client.reportClientError(new Error('boom'), 'test');
  assert.equal(client.capabilities.mainWorldFetch, true);
  assert.deepEqual(calls.map(([name]) => name), [
    'bridgeGet', 'bridgePost', 'getPrefs', 'setPrefs', 'onPrefsChanged',
    'youtubeRequest', 'openSettings', 'copyText', 'reportClientError',
  ]);
});

test('the client facade source contains no platform globals', () => {
  const source = readFileSync(
    path.join(ROOT, 'extension', 'src', 'runtime', 'client-runtime.js'), 'utf8');
  for (const name of ['chrome', 'browser', 'GM']) {
    assert.equal(new RegExp(`\\b${name}\\b`).test(source), false,
      `client-runtime.js references ${name}`);
  }
});

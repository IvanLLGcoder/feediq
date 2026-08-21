// Preference validation is neutral; extension storage is exercised through the
// installed client runtime seam.

import test from 'node:test';
import assert from 'node:assert/strict';

import { installFakeRuntime } from './helpers/fake-runtime.mjs';

const runtime = installFakeRuntime({
  storage: { threshold: 'not a number', goodScore: 8, bogusKey: 1 },
});
const model = await import('../extension/src/shared/pref-model.js');
const extension = await import('../extension/src/runtime/extension-runtime.js');
const client = await import('../extension/src/runtime/client-runtime.js');
client.installClientRuntime(extension.extensionRuntime);

test('DEFAULT_PREFS matches the pinned shape and holds no credential field', () => {
  assert.deepEqual(model.DEFAULT_PREFS, {
    enabled: true,
    bridgePort: 8490,
    bridgeToken: '',
    threshold: 5,
    goodScore: 6.5,
    autoGradeCount: 12,
    hideShorts: true,
    showWatchPanel: true,
    factcheckEnabled: true,
  });
  // Invariant 6: API keys never touch extension storage.
  assert.equal(
    Object.keys(model.DEFAULT_PREFS).some((key) => /apikey|secret/i.test(key)),
    false,
  );
});

test('getPrefs merges over the defaults and drops wrongly-typed stored values', async () => {
  const read = await client.getPrefs();
  assert.equal(read.threshold, 5, 'a wrongly-typed stored value must fall back');
  assert.equal(read.goodScore, 8);
  assert.equal(Object.hasOwn(read, 'bogusKey'), false);
});

test('setPrefs writes only known keys with matching types', async () => {
  const written = await client.setPrefs({ threshold: 6, nonsense: 'x', hideShorts: 'yes' });
  assert.equal(written.threshold, 6);
  assert.equal(written.hideShorts, true, 'a type mismatch must not be written');
  assert.equal(Object.hasOwn(written, 'nonsense'), false);
});

test('onPrefsChanged fires for pref keys only', async () => {
  /** @type {any[]} */
  const seen = [];
  const off = client.onPrefsChanged((next, keys) => seen.push([next.threshold, keys]));
  await runtime.api.storage.local.set({ threshold: 7 });
  // The background's own bookkeeping key must not wake pref subscribers.
  await runtime.api.storage.local.set({ lastYtCallAt: 1 });
  await new Promise((r) => { setTimeout(r, 25); });
  off();
  assert.equal(seen.length, 1, 'a non-pref write notified a pref subscriber');
  assert.deepEqual(seen[0], [7, ['threshold']]);

  await runtime.api.storage.local.set({ threshold: 9 });
  await new Promise((r) => { setTimeout(r, 25); });
  assert.equal(seen.length, 1, 'unsubscribing did not remove the listener');
});

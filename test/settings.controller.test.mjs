import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSettingsPatch, clampNumber, healthState, readSettings, round05,
} from '../extension/src/settings/controller.js';
import { ERR } from '../extension/src/shared/protocol.js';

test('settings normalization keeps defaults and fingerprint-only key state', () => {
  const settings = readSettings({
    provider: 'anthropic', models: { anthropic: 'claude-test' },
    keys: { anthropic: { set: true, source: 'file', fingerprint: 'abcdef012345' } },
  });
  assert.equal(settings.provider, 'anthropic');
  assert.equal(settings.models.anthropic, 'claude-test');
  assert.deepEqual(settings.keys.anthropic,
    { set: true, source: 'file', fingerprint: 'abcdef012345' });
  assert.equal(Object.values(settings.keys).some((value) => 'value' in value), false);
});

test('settings patch validates models and custom endpoints without storing keys as prefs', () => {
  const form = {
    provider: 'openai-compat',
    models: {
      codex: 'gpt-5.6-luna', claude: 'haiku', anthropic: 'claude-opus-5',
      fireworks: 'accounts/fireworks/models/deepseek-v4-flash-0731',
      'openai-compat': 'model-1',
    },
    baseUrls: { 'openai-compat': 'https://api.example.com/v1' },
    codexPath: '', claudePath: '', secrets: { 'openai-compat': 'example-secret' },
  };
  const patch = buildSettingsPatch(form);
  assert.deepEqual(patch.keys, { 'openai-compat': 'example-secret' });
  assert.throws(() => buildSettingsPatch({ ...form,
    baseUrls: { 'openai-compat': 'http://127.0.0.1:9000/v1' } }), /non-loopback HTTPS/);
  assert.throws(() => buildSettingsPatch({ ...form,
    models: { ...form.models, 'openai-compat': 'bad model' } }), /valid model/);
});

test('grading input helpers clamp and preserve half-point steps', () => {
  assert.equal(clampNumber('99', 1, 10, 5), 10);
  assert.equal(clampNumber('bad', 1, 10, 5), 5);
  assert.equal(round05(6.26), 6.5);
});

test('health states distinguish connected, unpaired, provider-not-ready and offline', () => {
  assert.equal(healthState({ ok: true, paired: false, version: '0.2.0' }, null, 8490).text,
    'Running, but unpaired v0.2.0');
  assert.match(healthState({ ok: true, paired: true, providerReady: false,
    reason: 'binary missing' }, null, 8490).text, /provider not ready/);
  assert.equal(healthState({ ok: true, paired: true, providerReady: true }, null, 8490).state, 'ok');
  assert.match(healthState(null, { code: ERR.UNREACHABLE }, 9123).detail, /9123/);
  assert.equal(healthState(null, { code: ERR.HTTP, status: 401 }, 8490).text,
    'Running, but unpaired');
});

test('the settings controller is platform-free', async () => {
  const source = await import('node:fs').then(({ readFileSync }) =>
    readFileSync(new URL('../extension/src/settings/controller.js', import.meta.url), 'utf8'));
  assert.equal(/\b(document|window)\b/.test(source), false);
});

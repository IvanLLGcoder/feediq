import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const values = new Map();
const broadcasts = [];

class FakeBroadcastChannel {
  constructor(name) { this.name = name; this.listeners = []; }
  addEventListener(name, listener) { if (name === 'message') this.listeners.push(listener); }
  postMessage(value) { broadcasts.push(value); }
  unref() {}
}

globalThis.BroadcastChannel = FakeBroadcastChannel;
globalThis.GM = {
  getValue: async (key, fallback) => values.has(key) ? values.get(key) : fallback,
  setValue: async (key, value) => { values.set(key, value); },
  addStyle() {},
  xmlHttpRequest() { throw new Error('test transport was not installed'); },
};

const runtime = await import('../extension/src/runtime/userscript-runtime.js');
const { ERR, ROUTES, TIMEOUTS } = await import('../extension/src/shared/protocol.js');

test('userscript bridge transport validates routes before storage or I/O', async () => {
  let calls = 0;
  globalThis.__fiqTransport = () => { calls += 1; };
  await assert.rejects(() => runtime.bridgeGet('/admin'), (error) => error.code === ERR.HTTP);
  assert.equal(calls, 0);
});

test('userscript bridge builds loopback URLs, GET params and headers', async () => {
  values.set('feediq:bridge-token:v1', 'paired-token');
  values.set('feediq:prefs:v1', { bridgePort: 9123 });
  let seen;
  globalThis.__fiqTransport = (details) => {
    seen = details;
    queueMicrotask(() => details.onload({ status: 200, response: { ok: true } }));
    return { abort() {} };
  };
  assert.deepEqual(await runtime.bridgeGet(ROUTES.TRANSCRIPT, { query: { v: 'abcdefghijk' } }),
    { ok: true });
  assert.equal(seen.url, 'http://127.0.0.1:9123/transcript?v=abcdefghijk');
  assert.equal(seen.headers['X-FeedIQ-Token'], 'paired-token');
  assert.equal(seen.timeout, TIMEOUTS.transcript);
  assert.equal('Content-Type' in seen.headers, false);

  await runtime.bridgePost(ROUTES.GRADES, { ids: [] });
  assert.equal(seen.headers['Content-Type'], 'application/json');
  assert.equal(seen.data, '{"ids":[]}');
});

test('userscript transport maps unreachable, timeout, abort and HTTP failures', async () => {
  for (const [event, response, code] of [
    ['onerror', { status: 0 }, ERR.UNREACHABLE],
    ['ontimeout', {}, ERR.TIMEOUT],
    ['onabort', {}, ERR.INTERRUPTED],
  ]) {
    globalThis.__fiqTransport = (details) => queueMicrotask(() => details[event](response));
    await assert.rejects(() => runtime.bridgeGet(ROUTES.HEALTH), (error) => error.code === code);
  }
  globalThis.__fiqTransport = (details) => queueMicrotask(() => details.onload({
    status: 401, response: { error: 'bad token' },
  }));
  await assert.rejects(() => runtime.bridgeGet(ROUTES.HEALTH), (error) =>
    error.code === ERR.HTTP && error.status === 401 && error.body.error === 'bad token');
});

test('userscript preferences isolate the token and broadcast key names only', async () => {
  broadcasts.length = 0;
  const prefs = await runtime.setPrefs({ threshold: 7, bridgeToken: 'new-token', bogus: 'x' });
  assert.equal(prefs.threshold, 7);
  assert.equal(values.get('feediq:bridge-token:v1'), 'new-token');
  const publicPrefs = values.get('feediq:prefs:v1');
  assert.equal(Object.hasOwn(publicPrefs, 'bridgeToken'), false);
  assert.deepEqual(broadcasts, [['threshold']]);
  assert.equal(JSON.stringify(broadcasts).includes('new-token'), false);
});

test('userscript YouTube requests hold a persisted Web Lock only through call start', async () => {
  const sequence = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { async request(name, callback) {
      sequence.push(`lock:${name}`);
      await callback();
      sequence.push('released');
    } },
  } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sequence.push(`fetch:${init.credentials}`);
    return { ok: true, status: 200, text: async () => { sequence.push('body'); return 'ok'; } };
  };
  values.set('feediq:last-youtube-call:v1', 0);
  try {
    assert.deepEqual(await runtime.youtubeRequest('https://www.youtube.com/x', { method: 'GET' }),
      { ok: true, status: 200, text: 'ok' });
    assert.deepEqual(sequence, [
      'lock:feediq:youtube-network:v1', 'fetch:include', 'released', 'body',
    ]);
  } finally { globalThis.fetch = originalFetch; }
});

test('userscript refuses YouTube I/O and reports persistently without Web Locks', async () => {
  const errors = [];
  runtime.setUserscriptSurface({ reportError: (message) => errors.push(message) });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(() => runtime.youtubeRequest('https://www.youtube.com/x', {}), /Web Locks/);
    await assert.rejects(() => runtime.youtubeRequest('https://www.youtube.com/x', {}), /Web Locks/);
  } finally {
    console.error = originalError;
  }
  assert.equal(errors.length, 1);
});

test('the userscript runtime is the only extension source allowed to name the manager API', () => {
  const sourceRoot = path.join(ROOT, 'extension', 'src');
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      // `\bGM\b`, not `GM.`: Safari's manager exposes GM as a SCOPED
      // identifier, so the runtime reads the bare name — and a second file
      // doing the same must still be caught.
      else if (entry.endsWith('.js') && /\bGM\b/.test(readFileSync(full, 'utf8'))) {
        found.push(path.relative(ROOT, full));
      }
    }
  };
  walk(sourceRoot);
  assert.deepEqual(found, ['extension/src/runtime/userscript-runtime.js']);
});

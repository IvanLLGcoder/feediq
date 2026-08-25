import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const values = new Map();
const broadcasts = [];

class FakeLocks {
  constructor() { this.chains = new Map(); }
  request(name, callback) {
    const previous = this.chains.get(name) || Promise.resolve();
    const run = previous.then(callback);
    this.chains.set(name, run.then(() => {}, () => {}));
    return run;
  }
}

const installLocks = () => Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { locks: new FakeLocks() },
});

class FakeBroadcastChannel {
  constructor(name) { this.name = name; this.listeners = []; }
  addEventListener(name, listener) { if (name === 'message') this.listeners.push(listener); }
  postMessage(value) { broadcasts.push(value); }
  unref() {}
}

globalThis.BroadcastChannel = FakeBroadcastChannel;
installLocks();
globalThis.GM = {
  getValue: async (key, fallback) => values.has(key) ? values.get(key) : fallback,
  setValue: async (key, value) => { values.set(key, value); },
  addStyle() {},
  xmlHttpRequest() { throw new Error('test transport was not installed'); },
};

const runtime = await import('../extension/src/runtime/userscript-runtime.js');
const { ERR, ROUTES, TIMEOUTS } = await import('../extension/src/shared/protocol.js');
const { restoreModalFocus, trapModalTab } = await import('../extension/src/userscript/modal.js');
const { runUserscriptStartup } = await import('../extension/src/userscript/startup.js');
const { addUserscriptStyle } = runtime;
const { syncGearVisibility } = await import('../extension/src/userscript/gear.js');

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

test('userscript preference read-merge-write is serialized across tabs', async () => {
  installLocks();
  values.set('feediq:prefs:v1', { threshold: 5, hideShorts: true });
  await Promise.all([
    runtime.setPrefs({ threshold: 8 }),
    runtime.setPrefs({ hideShorts: false }),
  ]);
  const prefs = await runtime.getPrefs();
  assert.equal(prefs.threshold, 8);
  assert.equal(prefs.hideShorts, false);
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

test('userscript ignores a future YouTube timestamp after a clock correction', async () => {
  installLocks();
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const now = Date.now();
  values.set('feediq:last-youtube-call:v1', now + 60_000);
  globalThis.setTimeout = (callback, ms, ...args) => {
    if (ms > TIMEOUTS.transcript) throw new Error(`unexpected spacing wait: ${ms}`);
    return originalSetTimeout(callback, ms, ...args);
  };
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => 'ok' });
  try {
    const response = await runtime.youtubeRequest('https://www.youtube.com/x', {}, { timeoutMs: 20 });
    assert.equal(response.text, 'ok');
    assert.ok(values.get('feediq:last-youtube-call:v1') < now + 60_000);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('userscript modal traps Tab and restores the element that opened it', () => {
  const focused = [];
  const first = { disabled: false, hidden: false, getAttribute: () => null,
    focus: () => focused.push('first') };
  const last = { disabled: false, hidden: false, getAttribute: () => null,
    focus: () => focused.push('last') };
  const dialog = {
    querySelectorAll: () => [first, last],
    contains: (node) => node === first || node === last,
    focus: () => focused.push('dialog'),
  };
  let prevented = 0;
  assert.equal(trapModalTab({ key: 'Tab', shiftKey: false,
    preventDefault: () => { prevented += 1; } }, dialog, last), true);
  assert.equal(trapModalTab({ key: 'Tab', shiftKey: true,
    preventDefault: () => { prevented += 1; } }, dialog, first), true);
  assert.deepEqual(focused, ['first', 'last']);
  assert.equal(prevented, 2);

  const opener = { isConnected: true, focus: () => focused.push('opener') };
  const gear = { isConnected: true, focus: () => focused.push('gear') };
  assert.equal(restoreModalFocus(opener, gear), opener);
  opener.isConnected = false;
  assert.equal(restoreModalFocus(opener, gear), gear);
  assert.deepEqual(focused.slice(-2), ['opener', 'gear']);
});

test('the userscript settings gear is shown on feed pages only', () => {
  const gear = { hidden: false };
  const at = (pathname) => { globalThis.location = { pathname }; };
  try {
    at('/watch');
    assert.equal(syncGearVisibility(gear), false);
    assert.equal(gear.hidden, true);
    at('/');
    assert.equal(syncGearVisibility(gear), true);
    assert.equal(gear.hidden, false);
    at('/feed/subscriptions');
    assert.equal(syncGearVisibility(gear), true);
    assert.equal(gear.hidden, false);
    at('/shorts/abc123');
    assert.equal(syncGearVisibility(gear), false);
    assert.equal(gear.hidden, true);
  } finally {
    delete globalThis.location;
  }
});

test('userscript CSS is injected as an author-origin <style>, GM.addStyle only as fallback', async () => {
  // Safari's Userscripts app applies GM.addStyle at user-stylesheet origin,
  // where YouTube's own `div, span, … { background: transparent }` reset wins
  // over every FeedIQ rule. A real <style> element is author origin.
  const managerCalls = [];
  const original = globalThis.GM.addStyle;
  globalThis.GM.addStyle = (css) => { managerCalls.push(css); };
  const makeDocument = ({ blocked = false } = {}) => {
    const head = { children: [], appendChild(el) { this.children.push(el); if (!blocked) el.sheet = {}; el.isConnected = true; } };
    return {
      head,
      createElement: (tag) => ({ tagName: tag.toUpperCase(), textContent: '', sheet: null, isConnected: false, attrs: {},
        setAttribute(name, value) { this.attrs[name] = value; },
        remove() { head.children = head.children.filter((c) => c !== this); this.isConnected = false; } }),
    };
  };
  try {
    globalThis.document = makeDocument();
    await addUserscriptStyle('.fiq-chip{background:red}');
    assert.equal(globalThis.document.head.children.length, 1);
    const style = globalThis.document.head.children[0];
    assert.equal(style.tagName, 'STYLE');
    assert.equal(style.textContent, '.fiq-chip{background:red}');
    assert.equal(style.attrs['data-fiq-userscript-style'], '1');
    assert.deepEqual(managerCalls, []);

    // A stylesheet the page refuses (no .sheet after insertion) falls back.
    globalThis.document = makeDocument({ blocked: true });
    await addUserscriptStyle('.fiq-tip{color:blue}');
    assert.equal(globalThis.document.head.children.length, 0);
    assert.deepEqual(managerCalls, ['.fiq-tip{color:blue}']);

    // No document at all (harness) → manager only.
    delete globalThis.document;
    await addUserscriptStyle('.x{}');
    assert.deepEqual(managerCalls, ['.fiq-tip{color:blue}', '.x{}']);
  } finally {
    delete globalThis.document;
    globalThis.GM.addStyle = original;
  }
});

test('a rejected manager stylesheet stops startup and becomes a visible failure', async () => {
  const events = [];
  const started = await runUserscriptStartup({
    missing: [],
    installRuntime: () => events.push('runtime'),
    installStyle: async () => { throw new Error('manager refused stylesheet'); },
    mount: () => events.push('mount'),
    startContent: () => events.push('content'),
    fail: (message) => events.push(message),
  });
  assert.equal(started, false);
  assert.deepEqual(events, [
    'runtime',
    'FeedIQ cannot start: manager refused stylesheet',
  ]);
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

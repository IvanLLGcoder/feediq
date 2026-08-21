// Contract tests: the REAL extension runtime talks to the REAL background handlers
// through a stubbed runtime, and the background talks to a REAL bridge.
//
// This is the seam where three streams meet, so nothing is mocked out except
// the browser APIs themselves. The background registers its listeners exactly
// once per process (that is the point of `registerListeners` being idempotent),
// so the whole file shares ONE fake runtime and swaps the storage values and
// the sender per test.

import test from 'node:test';
import assert from 'node:assert/strict';

import { TRANSCRIPT, createBridge } from './helpers/harness.mjs';
import { CONTENT_SENDER, OPTIONS_SENDER, installFakeRuntime } from './helpers/fake-runtime.mjs';

const { MSG, PORT_NAME } = await import('../extension/src/shared/messages.js');
const { ERR, ROUTES, TIMEOUTS } = await import('../extension/src/shared/protocol.js');
const { DEFAULT_BRIDGE_PORT } = await import('../extension/src/shared/constants.js');

const runtime = installFakeRuntime({ sender: OPTIONS_SENDER });
const extension = await import('../extension/src/runtime/extension-runtime.js');
const client = await import('../extension/src/runtime/client-runtime.js');
client.installClientRuntime(extension.extensionRuntime);
const background = await import('../extension/src/background/main.js');
assert.equal(background.registerListeners(), true);

/**
 * Point the stubbed storage at a fresh bridge, run `fn`, then tear both down.
 * @param {{sender?: any, token?: string|null, port?: number}} [options]
 */
async function withWiring(options, fn) {
  const { sender = OPTIONS_SENDER, token = undefined, port = undefined } = options || {};
  const bridge = await createBridge({ provider: 'claude' });
  runtime.setSender(sender);
  await runtime.api.storage.local.set({
    bridgePort: port ?? bridge.port,
    bridgeToken: token === undefined ? bridge.token : token,
  });
  try {
    await fn({ bridge });
  } finally {
    extension.disconnectBridge();
    runtime.setSender(OPTIONS_SENDER);
    await bridge.close();
  }
}

/** Open a raw Port and expose a request/await helper over it. */
function rawPort() {
  const port = globalThis.chrome.runtime.connect({ name: PORT_NAME });
  /** @type {any[]} */
  const replies = [];
  port.onMessage.addListener((frame) => replies.push(frame));
  return {
    port,
    /** @param {string} id @param {string} route */
    ask(id, route, method = 'POST', body = {}) {
      return new Promise((resolve, reject) => {
        const deadline = Date.now() + 8000;
        const timer = setInterval(() => {
          const found = replies.find((frame) => frame.id === id);
          if (found) { clearInterval(timer); resolve(found); return; }
          if (Date.now() > deadline) {
            clearInterval(timer);
            reject(new Error(`no port reply for ${route}`));
          }
        }, 5);
        port.postMessage({ id, route, method, body });
      });
    },
  };
}

test('the pinned messaging contract has exactly the pinned values', () => {
  assert.deepEqual(ROUTES, {
    GRADES: '/grades',
    GRADE: '/grade',
    RATE: '/rate',
    INTEREST: '/interest',
    FACTCHECK: '/factcheck',
    TRANSCRIPT: '/transcript',
    SETTINGS: '/settings',
    HEALTH: '/health',
  });
  assert.equal(PORT_NAME, 'feediq-bridge');
  assert.deepEqual(MSG, { BG_PING: 'feediq:bg-ping', YT_SLOT: 'feediq:yt-slot' });
  assert.deepEqual(ERR, {
    UNREACHABLE: 'UNREACHABLE', HTTP: 'HTTP', TIMEOUT: 'TIMEOUT', INTERRUPTED: 'INTERRUPTED',
  });
  assert.equal(DEFAULT_BRIDGE_PORT, 8490);
  assert.deepEqual(TIMEOUTS, {
    health: 5000, settings: 5000, grades: 10000, transcript: 10000,
    rate: 10000, interest: 10000, grade: 180000, factcheck: 600000,
  });
});

test('a bridge call travels over the Port and returns parsed JSON', async () => {
  await withWiring({}, async ({ bridge }) => {
    const seeded = await bridge.post('/grade', {
      videoId: 'TESTwire001', title: 'Wired', transcript: { text: TRANSCRIPT },
    });
    assert.equal(seeded.status, 200);

    const grades = await client.bridgePost(ROUTES.GRADES, { ids: ['TESTwire001'] });
    assert.equal(grades.grades.TESTwire001.grade.iq, 6.5);

    const health = await client.bridgeGet(ROUTES.HEALTH);
    assert.equal(health.paired, true);
    assert.equal(health.gradedCount, 1);

    // GET query params are appended by the background via URL, not concatenation.
    const transcript = await client.bridgeGet(ROUTES.TRANSCRIPT, { query: { v: 'TESTwire001' } });
    assert.match(transcript.text, /measured experiment/);
  });
});

test('a route outside the closed enum is rejected before any I/O', async () => {
  await withWiring({}, async () => {
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (...args) => { fetches += 1; return originalFetch(...args); };
    try {
      await assert.rejects(() => client.bridgePost('/admin', {}), (error) => {
        assert.equal(error.name, 'BridgeError');
        assert.equal(error.code, ERR.HTTP);
        return true;
      });
      // A frame that bypasses the client must still be refused by the background.
      const reply = await rawPort().ask('x1', '/etc/passwd', 'GET', null);
      assert.equal(reply.ok, false);
      assert.equal(reply.code, ERR.HTTP);
      assert.match(reply.error, /route not allowed/);
      assert.equal(fetches, 0, 'a rejected route must not reach the network');
    } finally { globalThis.fetch = originalFetch; }
  });
});

test('a route with anything appended is not an enum member', async () => {
  await withWiring({}, async () => {
    const channel = rawPort();
    // The URL is built from the VALIDATED value, so nothing may be smuggled
    // along on the route string — enum membership is exact, not "starts with".
    for (const route of ['/grades?x=1', '/grades#frag', '/grades/', ' /grades', '/GRADES']) {
      const reply = await channel.ask(`r-${route}`, route, 'POST', { ids: [] });
      assert.equal(reply.ok, false, `accepted the non-member route ${JSON.stringify(route)}`);
      assert.match(reply.error, /route not allowed/);
    }
  });
});

test('the MAIN-world fetch escape hatch is off in a default build', async () => {
  // The flag gates the CAPABILITY, not just the caller: an isolated-world bug
  // must not be able to run an authenticated fetch inside the page's own world.
  assert.equal(extension.mainWorldEnabled(), false, 'the default build must not enable it');
  const reply = await background.handleMessage(
    { type: extension.MAIN_WORLD_FETCH_MSG, url: 'https://www.youtube.com/youtubei/v1/get_panel' },
    CONTENT_SENDER,
  );
  assert.deepEqual(reply, { ok: false, error: 'main-world fetch disabled' });
});

test('a content-script sender may not use SETTINGS or HEALTH', async () => {
  await withWiring({ sender: CONTENT_SENDER }, async () => {
    const channel = rawPort();

    const settings = await channel.ask('s1', ROUTES.SETTINGS, 'GET', null);
    assert.equal(settings.ok, false);
    assert.match(settings.error, /not permitted for content scripts/);

    const health = await channel.ask('s2', ROUTES.HEALTH, 'GET', null);
    assert.equal(health.ok, false);

    // The routes a content script IS allowed to use still work.
    const grades = await channel.ask('s3', ROUTES.GRADES, 'POST', { ids: [] });
    assert.equal(grades.ok, true);
    assert.equal(grades.status, 200);
    assert.deepEqual(grades.data.grades, {});
  });
});

test('the options page keeps SETTINGS/HEALTH access even though it runs in a tab', async () => {
  // options_ui.open_in_tab gives the sender a real tab; the URL, not tab
  // presence, is what grants extension-page privilege.
  await withWiring({ sender: OPTIONS_SENDER }, async () => {
    const health = await rawPort().ask('h1', ROUTES.HEALTH, 'GET', null);
    assert.equal(health.ok, true, health.error);
    assert.equal(health.status, 200);
  });
});

test('an unknown sender (neither tab nor extension page) is refused', async () => {
  await withWiring({ sender: { url: 'https://evil.example/' } }, async () => {
    const reply = await rawPort().ask('e1', ROUTES.GRADES, 'POST', { ids: [] });
    assert.equal(reply.ok, false);
    assert.match(reply.error, /sender not permitted/);
  });
});

test('an HTTP failure surfaces as ERR.HTTP with the status and body', async () => {
  await withWiring({ token: 'not-the-pairing-token' }, async () => {
    await assert.rejects(() => client.bridgePost(ROUTES.GRADES, { ids: [] }), (error) => {
      assert.equal(error.code, ERR.HTTP);
      assert.equal(error.status, 401);
      assert.match(String(error.body.error), /X-FeedIQ-Token/);
      return true;
    });
  });
});

test('an unreachable bridge surfaces as ERR.UNREACHABLE', async () => {
  // Port 1 is reserved and never listening.
  await withWiring({ port: 1 }, async () => {
    await assert.rejects(() => client.bridgePost(ROUTES.GRADES, { ids: [] }), (error) => {
      assert.equal(error.code, ERR.UNREACHABLE);
      return true;
    });
  });
});

test('a port disconnect mid-request surfaces as ERR.INTERRUPTED', async () => {
  await withWiring({}, async () => {
    const pending = client.bridgePost(ROUTES.GRADES, { ids: [] });
    extension.disconnectBridge();
    await assert.rejects(() => pending, (error) => {
      assert.equal(error.code, ERR.INTERRUPTED);
      return true;
    });
    // The client reconnects transparently on the next call.
    const after = await client.bridgePost(ROUTES.GRADES, { ids: [] });
    assert.deepEqual(after.grades, {});
  });
});

test("an old port's delayed disconnect cannot reject a new port generation", async () => {
  extension.disconnectBridge();
  const originalConnect = runtime.api.runtime.connect;
  const ports = [];
  runtime.api.runtime.connect = () => {
    const messageListeners = [];
    const disconnectListeners = [];
    const index = ports.length;
    const fake = {
      sent: null,
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
      onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
      postMessage(frame) {
        if (index === 0) throw new Error('stale port write');
        this.sent = frame;
      },
      reply(frame) { for (const fn of messageListeners) fn(frame); },
      disconnectLate() { for (const fn of disconnectListeners) fn(); },
      disconnect() { this.disconnectLate(); },
    };
    ports.push(fake);
    return fake;
  };
  try {
    await assert.rejects(() => client.bridgePost(ROUTES.GRADES, { ids: [] }), (error) => {
      assert.equal(error.code, ERR.INTERRUPTED);
      return true;
    });
    const healthy = client.bridgePost(ROUTES.GRADES, { ids: [] });
    assert.equal(ports.length, 2);
    ports[0].disconnectLate();
    ports[1].reply({ id: ports[1].sent.id, ok: true, data: { grades: {} } });
    assert.deepEqual(await healthy, { grades: {} });
  } finally {
    extension.disconnectBridge();
    runtime.api.runtime.connect = originalConnect;
  }
});

test('one-shot messages answer through sendResponse, never a returned promise', async () => {
  await withWiring({}, async () => {
    assert.deepEqual(await background.handleMessage(MSG.BG_PING, OPTIONS_SENDER), { ok: true });
    assert.deepEqual(await background.handleMessage({ type: MSG.BG_PING }, OPTIONS_SENDER),
      { ok: true });
    const unknown = await background.handleMessage({ type: 'feediq:nope' }, OPTIONS_SENDER);
    assert.equal(unknown.ok, false);

    // Through the registered listener, which returns `true` synchronously.
    const reply = await globalThis.chrome.runtime.sendMessage({ type: MSG.BG_PING });
    assert.deepEqual(reply, { ok: true });
  });
});

test('extension youtubeRequest gets a slot and keeps page-origin credentials', async () => {
  const originalSendMessage = runtime.api.runtime.sendMessage;
  const originalFetch = globalThis.fetch;
  const sent = [];
  const fetched = [];
  runtime.api.runtime.sendMessage = (message) => {
    sent.push(message);
    return originalSendMessage(message);
  };
  globalThis.fetch = async (url, init) => {
    fetched.push([url, init]);
    return { ok: true, status: 200, text: async () => '{"ok":true}' };
  };
  await runtime.api.storage.local.set({ lastYtCallAt: 0 });
  try {
    const response = await client.youtubeRequest(
      'https://www.youtube.com/youtubei/v1/get_panel',
      { method: 'POST', headers: {}, body: '{}' },
    );
    assert.deepEqual(response, { ok: true, status: 200, text: '{"ok":true}' });
    assert.deepEqual(sent, [{ type: MSG.YT_SLOT }]);
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0][1].credentials, 'include');
  } finally {
    runtime.api.runtime.sendMessage = originalSendMessage;
    globalThis.fetch = originalFetch;
  }
});

test('YT slot grants are serialized at least two seconds apart and persisted', async () => {
  const seeded = Date.now() - 1500;
  await runtime.api.storage.local.set({ lastYtCallAt: seeded });
  const first = await background.grantYtSlot();
  assert.ok(first >= seeded + 2000, `slot granted ${first - seeded}ms after the last call`);
  const stored = await runtime.api.storage.local.get('lastYtCallAt');
  assert.equal(stored.lastYtCallAt, first);
});

test('two tabs preserve global spacing through shared storage when the worker is asleep', async () => {
  const originalSendMessage = runtime.api.runtime.sendMessage;
  const originalFetch = globalThis.fetch;
  const starts = [];
  runtime.api.runtime.sendMessage = async () => { throw new Error('worker asleep'); };
  globalThis.fetch = async () => {
    starts.push(Date.now());
    return { ok: true, status: 200, text: async () => 'ok' };
  };
  await runtime.api.storage.local.set({ lastYtCallAt: 0 });
  const moduleUrl = new URL('../extension/src/runtime/extension-runtime.js', import.meta.url);
  try {
    const tabA = await import(`${moduleUrl.href}?tab=a-${Math.random()}`);
    const tabB = await import(`${moduleUrl.href}?tab=b-${Math.random()}`);
    await Promise.all([
      tabA.youtubeRequest('https://www.youtube.com/a', { method: 'POST', headers: {}, body: '{}' }),
      tabB.youtubeRequest('https://www.youtube.com/b', { method: 'POST', headers: {}, body: '{}' }),
    ]);
    assert.equal(starts.length, 2);
    starts.sort((a, b) => a - b);
    assert.ok(starts[1] - starts[0] >= 2000,
      `workerless tab starts were only ${starts[1] - starts[0]}ms apart`);
    // The stamp is written just before the request goes out, so it lands on or
    // a hair before the recorded start. Pinning it to the exact millisecond
    // made this test fail on a slower machine for no real reason; what matters
    // is that the second grant, not the first, is what the next tab will wait
    // behind.
    const stored = await runtime.api.storage.local.get('lastYtCallAt');
    assert.ok(
      stored.lastYtCallAt >= starts[0] + 2000 && stored.lastYtCallAt <= starts[1] + 50,
      `stored stamp ${stored.lastYtCallAt} is not the second grant (${starts.join(', ')})`,
    );
  } finally {
    runtime.api.runtime.sendMessage = originalSendMessage;
    globalThis.fetch = originalFetch;
  }
});

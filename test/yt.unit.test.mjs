// YouTube data layer: the InnerTube params vector, panel parsing, the
// consecutive-duplicate dedup and the INNERTUBE_CONTEXT extractor.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TranscriptTimeout, TranscriptUnavailable, authHeaders, createTranscriptQueue,
  dedupeSegments, fetchTranscript, paramsFor, parsePanel,
} from '../extension/src/yt/transcript.js';
import { extractJson, hasCachedContext, invalidateContext } from '../extension/src/yt/context.js';
import { installClientRuntime } from '../extension/src/runtime/client-runtime.js';
import { youtubeRequest as extensionYoutubeRequest } from '../extension/src/runtime/extension-runtime.js';
import { youtubeRequest as userscriptYoutubeRequest } from '../extension/src/runtime/userscript-runtime.js';
import { ERR } from '../extension/src/shared/protocol.js';

// Golden vector, copied ONCE from the reference prototype's paramsFor and
// pasted here as a literal: the reference path is never read at test time.
const GOLDEN = Object.freeze({
  dQw4w9WgXcQ: 'qgkPCgtkUXc0dzlXZ1hjURgC',
  aaaaaaaaaaa: 'qgkPCgthYWFhYWFhYWFhYRgC',
  'a-b_c1234XY': 'qgkPCgthLWJfYzEyMzRYWRgC',
});

test('paramsFor matches the golden protobuf vector', () => {
  for (const [videoId, expected] of Object.entries(GOLDEN)) {
    assert.equal(paramsFor(videoId), expected, `params for ${videoId}`);
  }
  // base64url alphabet only: a '+' or '/' would break the query string.
  for (const value of Object.values(GOLDEN)) assert.match(value, /^[A-Za-z0-9_-]+$/);
});

test('paramsFor validates the video id before building anything', () => {
  for (const bad of ['short', 'twelvechars1', 'has space!!', '', null]) {
    assert.throws(() => paramsFor(/** @type {any} */ (bad)), TranscriptUnavailable);
  }
});

test('parsePanel reads the modern view model and the legacy renderer', () => {
  const modern = {
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          { payload: { transcriptSegmentViewModel: { timestamp: '0:10', simpleText: 'second' } } },
          { payload: { transcriptSegmentViewModel: { timestamp: '0:00', simpleText: '  first  line ' } } },
        ],
      },
    },
  };
  assert.deepEqual(parsePanel(modern), [
    { t: 0, text: 'first line' },
    { t: 10, text: 'second' },
  ]);

  const legacy = {
    body: [{ transcriptSegmentRenderer: { startMs: '5000', snippet: { runs: [{ text: 'a' }, { text: 'b' }] } } }],
  };
  assert.deepEqual(parsePanel(legacy), [{ t: 5, text: 'a b' }]);

  assert.deepEqual(parsePanel({}), []);
  assert.deepEqual(parsePanel(null), []);
  // Timestamps are parsed as h:mm:ss.
  const long = { x: { transcriptSegmentViewModel: { timestamp: '1:02:03', simpleText: 'late' } } };
  assert.equal(parsePanel(long)[0].t, 3723);
});

test('consecutive duplicates are removed exactly once, here and nowhere else', () => {
  const segments = [
    { t: 0, text: 'rolling caption' },
    { t: 1, text: 'rolling caption' },
    { t: 2, text: 'rolling caption' },
    { t: 3, text: 'next line' },
    { t: 4, text: 'rolling caption' },
  ];
  assert.deepEqual(dedupeSegments(segments), [
    { t: 0, text: 'rolling caption' },
    { t: 3, text: 'next line' },
    { t: 4, text: 'rolling caption' },
  ]);
  // Idempotent, and a non-consecutive repeat is preserved (it is real speech).
  assert.deepEqual(dedupeSegments(dedupeSegments(segments)), dedupeSegments(segments));
  assert.deepEqual(dedupeSegments([]), []);
});

test('extractJson survives braces and escapes inside strings', () => {
  const script = 'ytcfg.set({"INNERTUBE_CONTEXT": {"client": {"clientName": "WEB",'
    + ' "note": "a } brace and a \\" quote"}}, "OTHER": 1});';
  const context = extractJson(script, '"INNERTUBE_CONTEXT":');
  assert.equal(context.client.clientName, 'WEB');
  assert.equal(context.client.note, 'a } brace and a " quote');

  assert.equal(extractJson('nothing here', '"INNERTUBE_CONTEXT":'), null);
  assert.equal(extractJson('"INNERTUBE_CONTEXT": {unclosed', '"INNERTUBE_CONTEXT":'), null);
  assert.equal(extractJson('"INNERTUBE_CONTEXT": {"bad": }', '"INNERTUBE_CONTEXT":'), null);
});

test('the context cache starts empty and can be invalidated', () => {
  invalidateContext();
  assert.equal(hasCachedContext(), false);
});

test('SAPISID auth is independent of cookie order and the 3P hash uses the 3P cookie', async () => {
  const origin = 'https://www.youtube.com';
  const ts = 1700000000;
  const forward = 'SAPISID=primary-cookie; __Secure-3PAPISID=three-p-cookie';
  const reverse = '__Secure-3PAPISID=three-p-cookie; SAPISID=primary-cookie';

  const singleForward = await authHeaders('single', origin, forward, ts);
  const singleReverse = await authHeaders('single', origin, reverse, ts);
  assert.deepEqual(singleForward, singleReverse);
  assert.deepEqual(singleForward,
    await authHeaders('single', origin, 'SAPISID=primary-cookie', ts),
    'the primary cookie wins even when the 3P fallback appears first');

  const dualForward = await authHeaders('dual', origin, forward, ts);
  const dualReverse = await authHeaders('dual', origin, reverse, ts);
  assert.deepEqual(dualForward, dualReverse);
  const hashes = dualForward.Authorization.match(/[0-9a-f]{40}/g);
  assert.equal(hashes.length, 2);
  assert.notEqual(hashes[0], hashes[1], 'SAPISID3PHASH must be derived from the 3P cookie');
});

test('a runtime deadline surfaces as TranscriptTimeout', async () => {
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  globalThis.document = {
    cookie: '',
    scripts: [{ textContent: 'x "INNERTUBE_CONTEXT":{"client":{"clientVersion":"1"}}' }],
  };
  globalThis.location = { origin: 'https://www.youtube.com' };
  invalidateContext();
  installClientRuntime({
    capabilities: { mainWorldFetch: false },
    youtubeRequest: async () => { throw Object.assign(new Error('deadline'), { code: ERR.TIMEOUT }); },
  });
  try {
    await assert.rejects(() => fetchTranscript('dQw4w9WgXcQ'), (error) => {
      assert.ok(error instanceof TranscriptTimeout);
      assert.equal(error.code, ERR.TIMEOUT);
      return true;
    });
  } finally {
    invalidateContext();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test('transcript auth escalates isolated single -> isolated dual -> MAIN world', async () => {
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  globalThis.document = {
    cookie: '',
    scripts: [{ textContent: 'x "INNERTUBE_CONTEXT":{"client":{"clientVersion":"1"}}' }],
  };
  globalThis.location = { origin: 'https://www.youtube.com' };
  invalidateContext();
  const calls = [];
  installClientRuntime({
    capabilities: { mainWorldFetch: true },
    youtubeRequest: async (_url, _init, opts) => {
      calls.push(opts);
      if (calls.length < 3) return { ok: false, status: 401, text: 'denied' };
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({ x: { transcriptSegmentViewModel: { timestamp: '0:00', simpleText: 'ok' } } }),
      };
    },
  });
  try {
    const transcript = await fetchTranscript('dQw4w9WgXcQ');
    assert.equal(transcript.text, 'ok');
    assert.deepEqual(calls.map((opts) => opts.mainWorld), [false, false, true]);
  } finally {
    invalidateContext();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test('a stalled YouTube fetch times out and the transcript queue advances', async () => {
  const previousChrome = globalThis.chrome;
  const previousBrowser = globalThis.browser;
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.chrome = { runtime: { sendMessage: async () => ({ ok: true }) } };
  delete globalThis.browser;
  globalThis.fetch = async (_url, init) => {
    fetches += 1;
    if (fetches === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')),
          { once: true });
      });
    }
    return { ok: true, status: 200, text: async () => 'second completed' };
  };
  const queued = createTranscriptQueue((id) => extensionYoutubeRequest(
    `https://www.youtube.com/${id}`,
    { method: 'POST', headers: {}, body: '{}' },
    { timeoutMs: 15 },
  ));
  try {
    const stalled = queued('first');
    const later = queued('second');
    await assert.rejects(() => stalled, (error) => {
      assert.equal(error.name, 'YouTubeRequestTimeout');
      assert.equal(error.code, ERR.TIMEOUT);
      return true;
    });
    assert.equal((await later).text, 'second completed');
    assert.equal(fetches, 2);
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
    if (previousBrowser === undefined) delete globalThis.browser;
    else globalThis.browser = previousBrowser;
    globalThis.fetch = previousFetch;
  }
});

test('a stalled userscript fetch times out and the transcript queue advances', async () => {
  const previousNavigator = globalThis.navigator;
  const previousGm = globalThis.GM;
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { async request(_name, callback) { return callback(); } },
  } });
  globalThis.GM = {
    getValue: async (_key, fallback) => fallback,
    setValue: async () => {},
  };
  globalThis.fetch = async (_url, init) => {
    fetches += 1;
    if (fetches === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')),
          { once: true });
      });
    }
    return { ok: true, status: 200, text: async () => 'second completed' };
  };
  const queued = createTranscriptQueue((id) => userscriptYoutubeRequest(
    `https://www.youtube.com/${id}`,
    { method: 'POST', headers: {}, body: '{}' },
    { timeoutMs: 15 },
  ));
  try {
    const stalled = queued('first');
    const later = queued('second');
    await assert.rejects(() => stalled, (error) => {
      assert.equal(error.name, 'YouTubeRequestTimeout');
      assert.equal(error.code, ERR.TIMEOUT);
      return true;
    });
    assert.equal((await later).text, 'second completed');
    assert.equal(fetches, 2);
  } finally {
    if (previousNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator });
    if (previousGm === undefined) delete globalThis.GM;
    else globalThis.GM = previousGm;
    globalThis.fetch = previousFetch;
  }
});

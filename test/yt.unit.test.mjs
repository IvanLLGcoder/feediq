// YouTube data layer: the InnerTube params vector, panel parsing, the
// consecutive-duplicate dedup and the INNERTUBE_CONTEXT extractor.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TranscriptUnavailable, dedupeSegments, paramsFor, parsePanel,
} from '../extension/src/yt/transcript.js';
import { extractJson, hasCachedContext, invalidateContext } from '../extension/src/yt/context.js';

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

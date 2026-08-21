// The pure content-script helpers SPEC asks I2 to export for unit testing:
// chip<->href revalidation, live-consumer cancellation, live-badge detection,
// band mapping, the client-side re-application of the bridge's caps and the
// Discuss clipboard message.

import test from 'node:test';
import assert from 'node:assert/strict';

import { Element, makeChip, makeTile } from './helpers/mini-dom.mjs';
import {
  gradeConfidence,
  CAPS, HOST_POSITION_ATTR, bandFor, chipView, cleanText, clampScore, hasLiveConsumer,
  hasCompleteUserScores, hasUserScores, isLiveTile, liveChipId, modelComposite, normalizeGrade,
  overlayComposite, releaseHostPosition, round1, tileVideoId, videoIdFromHref,
} from '../extension/src/content/chips.js';
import {
  MAX_INACTIVE_VIDEO_RECORDS, evictInactiveRecords, sweepDisconnectedChips,
} from '../extension/src/content/retention.js';
import { ratingBody } from '../extension/src/content/rating.js';
import {
  SCAN_MUTATION_OPTIONS, SKIP_MARK, handleScanMutations, isSkippableTile,
  isoDurationToSec, revalidateTiles, textOf, tileBinding, tileInfo, tsToSec,
} from '../extension/src/content/scanner.js';
import {
  TRANSCRIPT_CHAR_CAP, TRUNCATION_MARKER, buildClaudeMessage, capTranscript, countWords,
  createDiscussButton,
} from '../extension/src/content/discuss.js';
import {
  assessmentOf, cachedFactcheckOf, requestFactcheck, scoresLine, trustBand,
} from '../extension/src/content/watch-panel.js';
import {
  BridgeError, bridgeErrorText, isPermanentBridgeError,
} from '../extension/src/shared/bridge-errors.js';
import { ERR } from '../extension/src/shared/protocol.js';
import { interestPayload, isWatchLaterAdd, labelOf } from '../extension/src/content/interest.js';
import {
  createBridgeOfflineCircuit, hideBridgeOfflineNotice, showBridgeOfflineNotice,
} from '../extension/src/content/offline.js';
import {
  MAX_TRANSCRIPT_ATTEMPTS, isAutoEligible, transcriptFailureDecision,
} from '../extension/src/content/reliability.js';

test('videoIdFromHref accepts only an 11-character id', () => {
  assert.equal(videoIdFromHref('/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFromHref('https://www.youtube.com/watch?list=X&v=abcdefghijk&t=3'),
    'abcdefghijk');
  assert.equal(videoIdFromHref('?v=short'), null);
  assert.equal(videoIdFromHref('/shorts/dQw4w9WgXcQ'), null);
  assert.equal(videoIdFromHref(null), null);
});

test('live tiles are detected by attribute and by localized badge text', () => {
  assert.equal(isLiveTile(makeTile({ liveAttr: true })), true);
  assert.equal(isLiveTile(makeTile({ liveText: 'LIVE' })), true);
  assert.equal(isLiveTile(makeTile({ liveText: 'en direct' })), true);
  assert.equal(isLiveTile(makeTile({ liveText: 'ПРЯМОЙ ЭФИР' })), true);
  assert.equal(isLiveTile(makeTile({ liveText: '12:34' })), false);
  assert.equal(isLiveTile(makeTile({ liveText: 'LIVE from the studio' })), false,
    'the badge regex is anchored: prose must not count as a live badge');
  assert.equal(isLiveTile(null), false);
});

test('chip<->href revalidation refuses a Polymer-recycled tile', () => {
  const tile = makeTile({ videoId: 'dQw4w9WgXcQ' });
  const chip = makeChip(tile, 'dQw4w9WgXcQ');
  assert.equal(tileVideoId(tile), 'dQw4w9WgXcQ');
  assert.equal(liveChipId(chip), 'dQw4w9WgXcQ');

  // Polymer rebinds the same DOM to another video: the chip is now stale.
  tile.querySelector('a[href*="/watch?v="]').setAttribute('href', '/watch?v=abcdefghijk');
  assert.equal(liveChipId(chip), null);

  // A tile that became a Short, or a live stream, is never actionable.
  const shortTile = makeTile({ shorts: true, videoId: 'dQw4w9WgXcQ' });
  const shortChip = makeChip(shortTile, 'dQw4w9WgXcQ');
  assert.equal(liveChipId(shortChip), null);

  const liveTile = makeTile({ videoId: 'dQw4w9WgXcQ', liveAttr: true });
  const liveChip = makeChip(liveTile, 'dQw4w9WgXcQ');
  assert.equal(liveChipId(liveChip), null);

  // A detached chip is dead.
  const gone = makeChip(makeTile({ videoId: 'dQw4w9WgXcQ' }), 'dQw4w9WgXcQ');
  gone.remove();
  assert.equal(liveChipId(gone), null);
  assert.equal(liveChipId(null), null);
});

test('an attribute-only href rewrite schedules and performs tile revalidation', () => {
  const tile = makeTile({ videoId: 'dQw4w9WgXcQ' });
  tile.setAttribute('data-fiq-seen', 'dQw4w9WgXcQ');
  const chip = makeChip(tile, 'dQw4w9WgXcQ');
  const chipsById = new Map([['dQw4w9WgXcQ', new Set([chip])]]);
  const link = tile.querySelector('a[href*="/watch?v="]');
  link.setAttribute('href', '/watch?v=abcdefghijk');
  let scheduled = 0;
  assert.equal(handleScanMutations([
    { type: 'attributes', attributeName: 'href', target: link },
  ], () => { scheduled += 1; }), true);
  assert.equal(scheduled, 1, 'the existing throttle is invoked once per mutation batch');
  assert.ok(SCAN_MUTATION_OPTIONS.attributeFilter.includes('href'));

  const previousDocument = globalThis.document;
  globalThis.document = { querySelectorAll: () => [tile] };
  try {
    revalidateTiles({ chipsById, hideShorts: true });
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
  assert.equal(chip.isConnected, false);
  assert.equal(tile.dataset.fiqSeen, undefined);
});

test('hasLiveConsumer cancels work nobody is waiting for any more', () => {
  const tile = makeTile({ videoId: 'dQw4w9WgXcQ' });
  const chip = makeChip(tile, 'dQw4w9WgXcQ');
  const chipsById = new Map([['dQw4w9WgXcQ', new Set([chip])]]);

  assert.equal(hasLiveConsumer('dQw4w9WgXcQ', { chipsById, watchId: null }), true);
  // The open watch page counts even with no chip at all.
  assert.equal(hasLiveConsumer('abcdefghijk', { chipsById: new Map(), watchId: 'abcdefghijk' }),
    true);
  assert.equal(hasLiveConsumer('abcdefghijk', { chipsById, watchId: null }), false);
  assert.equal(hasLiveConsumer('', { chipsById, watchId: 'dQw4w9WgXcQ' }), false);

  // Navigating away from the tile kills the consumer.
  chip.remove();
  assert.equal(hasLiveConsumer('dQw4w9WgXcQ', { chipsById, watchId: null }), false);
  assert.equal(hasLiveConsumer('dQw4w9WgXcQ', { chipsById, watchId: 'dQw4w9WgXcQ' }), true);
});

test('band mapping follows threshold and goodScore exactly', () => {
  const prefs = { threshold: 5, goodScore: 6.5 };
  assert.equal(bandFor(4.9, prefs), 'low');
  assert.equal(bandFor(5, prefs), 'mid');
  assert.equal(bandFor(6.4, prefs), 'mid');
  assert.equal(bandFor(6.5, prefs), 'high');
  assert.equal(bandFor(10, prefs), 'high');
  assert.equal(bandFor(null, prefs), 'low');
  assert.equal(bandFor('nonsense', prefs), 'low');
  // Defaults match DEFAULT_PREFS.
  assert.equal(bandFor(6.5), 'high');
});

test('a below-the-bar chip is a bare cross and never carries the audio sticker', () => {
  const prefs = { threshold: 5, goodScore: 6.5 };
  const low = chipView({
    status: 'done',
    grade: {
      iq: 3.2, insight: 3, depth: 3, craft: 3, novelty: 4, listenable: true,
      // The cross is an assertion, so it needs a grade the model stood behind.
      confidence: 0.9,
    },
  }, prefs);
  assert.equal(low.state, 'low');
  assert.equal(low.text, '✗');
  assert.equal(low.stick, '', 'a filtered video must never show the audio sticker');

  const high = chipView({
    status: 'done',
    grade: { iq: 8.2, insight: 8, depth: 8, craft: 8, novelty: 9, listenable: true },
  }, prefs);
  assert.equal(high.state, 'high');
  assert.equal(high.text, '8');
  assert.equal(high.stick, '🔊');

  assert.equal(chipView({ status: 'idle' }, prefs).text, '✨');
  assert.equal(chipView({ status: 'grading' }, prefs).spin, true);
  assert.equal(chipView({ status: 'nocap' }, prefs).text, '∅');
  assert.equal(chipView({ status: 'error' }, prefs).text, '!');
  assert.equal(chipView(null, prefs).state, 'idle');
});

test('the user overlay changes the displayed composite but not the model one', () => {
  const grade = { iq: 6.5, insight: 8, depth: 7, craft: 6, novelty: 5 };
  assert.equal(modelComposite(grade), 6.5);
  assert.equal(hasUserScores(null), false);
  assert.equal(hasUserScores({ insight: 3 }), true);
  assert.equal(hasCompleteUserScores({ insight: 3 }), false);
  assert.equal(hasCompleteUserScores({ insight: 3, depth: 4, craft: 5, novelty: 6 }), true);
  assert.equal(overlayComposite(grade, { insight: 4 }), 5.5);
  assert.equal(overlayComposite(grade, null), 6.5);
  assert.equal(modelComposite(grade), 6.5, 'the model composite must be untouched');
  // A row that predates `iq` still averages.
  assert.equal(modelComposite({ insight: 8, depth: 8, craft: 8, novelty: 8 }), 8);
  assert.equal(modelComposite({ insight: 8 }), null);
  assert.equal(round1(6.449), 6.4);
});

test('the client re-applies the bridge caps to model-authored strings', () => {
  const normalized = normalizeGrade({
    iq: 99,
    insight: 12,
    depth: -1,
    craft: '6',
    novelty: null,
    glance: `a${'g'.repeat(300)}`,
    tldr: `b${'t'.repeat(900)}`,
    title: `c${'i'.repeat(900)}`,
    channel: `d${'h'.repeat(900)}`,
    listenable: 1,
    userScores: 'not an object',
  });
  assert.equal(normalized.insight, 10);
  assert.equal(normalized.depth, 1);
  assert.equal(normalized.craft, 6);
  assert.equal(normalized.novelty, null);
  assert.equal(normalized.iq, 10);
  assert.equal(normalized.glance.length, CAPS.glance);
  assert.equal(normalized.tldr.length, CAPS.tldr);
  assert.equal(normalized.title.length, CAPS.title);
  assert.equal(normalized.channel.length, CAPS.channel);
  assert.equal(normalized.listenable, true);
  assert.equal(normalized.userScores, null);
  assert.equal(normalizeGrade(null), null);

  // Control and bidi characters never survive to the DOM.
  assert.equal(cleanText('a b​c‮d'), 'abcd');
  assert.equal(cleanText('   spaced   out  '), 'spaced out');
  assert.equal(cleanText('x'.repeat(50), 10).length, 10);
  assert.equal(cleanText(null), '');
  // A null axis must not become a legitimate-looking 1.
  assert.equal(clampScore(null), null);
  assert.equal(clampScore('7'), 7);
});

test('tile classification: shorts and lives are skipped, everything else binds to its id', () => {
  assert.equal(tileBinding(makeTile({ videoId: 'dQw4w9WgXcQ' })), 'dQw4w9WgXcQ');
  assert.equal(tileBinding(makeTile({ shorts: true })), SKIP_MARK);
  assert.equal(tileBinding(makeTile({ liveAttr: true })), SKIP_MARK);
  assert.equal(tileBinding(makeTile({ videoId: null })), SKIP_MARK);
  assert.equal(isSkippableTile(makeTile({ videoId: 'dQw4w9WgXcQ' })), false);
  assert.equal(isSkippableTile(null), false);
});

test('durations are parsed only from real timestamps', () => {
  assert.equal(tsToSec('1:02:03'), 3723);
  assert.equal(tsToSec('12:34'), 754);
  assert.equal(tsToSec('LIVE'), null);
  assert.equal(tsToSec('SPONSORED'), null);
  assert.equal(tsToSec('0:00'), null);
  assert.equal(tsToSec(null), null);
});

test('tileInfo reads the tile and refuses ads', () => {
  const tile = makeTile({ videoId: 'dQw4w9WgXcQ', duration: '10:00' });
  tile.append(new Element('div', { id: 'video-title' }, ['  A   spaced title ']));
  const info = tileInfo(tile);
  assert.equal(info.id, 'dQw4w9WgXcQ');
  assert.equal(info.title, 'A spaced title');
  assert.equal(info.durationSec, 600);

  const ad = makeTile({ videoId: 'dQw4w9WgXcQ' });
  ad.append(new Element('ytd-ad-slot-renderer'));
  assert.equal(tileInfo(ad), null);
  assert.equal(tileInfo(makeTile({ videoId: null })), null);
  assert.equal(textOf(tile, '#nothing-here'), null);
});

test('buildClaudeMessage drops only null lines and never carries profile or grades', () => {
  const message = buildClaudeMessage('dQw4w9WgXcQ', 'A title', 'A channel', 'the words');
  assert.match(message, /Title: A title/);
  assert.match(message, /Channel: A channel/);
  assert.match(message, /URL: https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ/);
  assert.match(message, /--- TRANSCRIPT ---\nthe words$/);
  // Blank spacer lines survive; only `null` entries are dropped.
  assert.ok(message.includes('\n\n'));

  const noChannel = buildClaudeMessage('dQw4w9WgXcQ', 'A title', null, 'the words');
  assert.equal(noChannel.includes('Channel:'), false);

  const noTranscript = buildClaudeMessage('dQw4w9WgXcQ', null, 'A channel', null);
  assert.match(noTranscript, /Title: \(unknown\)/);
  assert.match(noTranscript, /No transcript was available/);
  assert.equal(noTranscript.includes('--- TRANSCRIPT ---'), false);

  // An empty-string channel is kept as an empty spacer, not dropped as null.
  const emptyChannel = buildClaudeMessage('dQw4w9WgXcQ', 'A title', '', 'x');
  assert.equal(emptyChannel.includes('Channel:'), false);

  for (const forbidden of ['profile', 'userScores', 'insight', 'iq ']) {
    assert.equal(message.toLowerCase().includes(forbidden.toLowerCase()), false,
      `the clipboard message leaked "${forbidden}"`);
  }
});

test('the clipboard transcript is capped and the cut is flagged', () => {
  assert.equal(capTranscript(null), null);
  assert.equal(capTranscript('short'), 'short');
  const long = 'x'.repeat(TRANSCRIPT_CHAR_CAP + 100);
  const capped = capTranscript(long);
  assert.ok(capped.endsWith(TRUNCATION_MARKER));
  assert.equal(capped.slice(0, TRANSCRIPT_CHAR_CAP), 'x'.repeat(TRANSCRIPT_CHAR_CAP));
  assert.equal(countWords('  one two   three '), 3);
  assert.equal(countWords(''), 0);
});

test('fact-check pills derive from the enum and from clamped numbers only', () => {
  assert.equal(assessmentOf('false'), 'false');
  assert.equal(assessmentOf('MISLEADING'), 'misleading');
  assert.equal(assessmentOf('catastrophically-wrong'), 'unverified');
  assert.equal(assessmentOf(null), 'unverified');
  assert.equal(assessmentOf('<script>'), 'unverified');

  assert.equal(trustBand(1), 'low');
  assert.equal(trustBand(4), 'low');
  assert.equal(trustBand(5), 'mid');
  assert.equal(trustBand(8), 'high');
  assert.equal(trustBand(99), 'high');
  assert.equal(trustBand('not a number'), 'low');
});

test('scoresLine shows the model axes and the user overlay side by side', () => {
  const grade = {
    iq: 6.5, insight: 8, depth: 7, craft: 6, novelty: 5, listenable: true, glance: 'talking head',
  };
  const plain = scoresLine(grade, null);
  assert.match(plain, /insight 8 · depth 7 · craft 6 · novelty 5 · iq 6\.5/);
  assert.match(plain, /🔊/);
  assert.match(plain, /talking head/);

  const overlaid = scoresLine(grade, { insight: 4 });
  assert.match(overlaid, /you: insight 4/);
  assert.match(overlaid, /iq 5\.5$/);
  assert.equal(scoresLine(null, null), '');
});

test('Watch Later is an ADD-only signal', () => {
  assert.equal(isWatchLaterAdd('Save to Watch later'), true);
  assert.equal(isWatchLaterAdd('Regarder plus tard'), true);
  assert.equal(isWatchLaterAdd('Смотреть позже'), true);
  assert.equal(isWatchLaterAdd('Remove from Watch later'), false);
  assert.equal(isWatchLaterAdd('Retirer de Regarder plus tard'), false);
  assert.equal(isWatchLaterAdd('Save to playlist'), false);
  assert.equal(isWatchLaterAdd(''), false);

  const button = new Element('button', { 'aria-label': 'Save to Watch later' }, ['clock']);
  assert.match(labelOf(button), /Save to Watch later/);
  assert.equal(labelOf(null), '');

  assert.deepEqual(interestPayload({
    id: 'dQw4w9WgXcQ', title: 'A title', channel: 'A channel',
  }), {
    videoId: 'dQw4w9WgXcQ', title: 'A title', channel: 'A channel',
  });
});

test('transcript retry policy stops permanent failures and bounds transport retries', () => {
  const auth = transcriptFailureDecision({ kind: 'auth', status: 401 }, 1);
  assert.equal(auth.retry, false);
  assert.equal(auth.retryable, false);
  assert.equal(auth.action, 'settings');
  assert.match(auth.message, /Open FeedIQ settings/);

  const malformed = transcriptFailureDecision({ kind: 'malformed' }, 1);
  assert.equal(malformed.retry, false);
  assert.equal(malformed.retryable, false);
  assert.match(malformed.message, /Reload/);

  for (let attempt = 1; attempt < MAX_TRANSCRIPT_ATTEMPTS; attempt += 1) {
    assert.equal(transcriptFailureDecision({ kind: 'transport' }, attempt).retry, true);
  }
  const exhausted = transcriptFailureDecision({ kind: 'transport' }, MAX_TRANSCRIPT_ATTEMPTS);
  assert.equal(exhausted.retry, false);
  assert.equal(exhausted.state, 'error');
});

test('auto eligibility expires when the page generation changes', () => {
  assert.equal(isAutoEligible(4, 4, true), true);
  assert.equal(isAutoEligible(4, 5, true), false);
  assert.equal(isAutoEligible(4, 4, false), false,
    'a watch-page/sidebar consumer cannot spend the feed budget');
});

test('the offline breaker shows one page notice and recovers on the shared probe', async () => {
  const notices = [];
  const host = {
    appendChild(node) {
      notices.push(node);
      node.remove = () => {
        const at = notices.indexOf(node);
        if (at >= 0) notices.splice(at, 1);
      };
    },
  };
  const doc = {
    body: host,
    documentElement: host,
    querySelector: (selector) => selector === '.fiq-offline-notice'
      ? (notices.find((node) => node.className === 'fiq-offline-notice') || null)
      : null,
    createElement: () => ({
      className: '', textContent: '', children: [],
      setAttribute() {},
      addEventListener(_type, fn) { this.click = fn; },
      append(...children) { this.children.push(...children); },
    }),
  };
  let settingsOpened = 0;
  let scheduled = null;
  let stopped = 0;
  let resumed = 0;
  const circuit = createBridgeOfflineCircuit({
    retryMs: 1,
    retry: async () => ({ grades: {} }),
    show: () => showBridgeOfflineNotice(/** @type {any} */ (doc), () => { settingsOpened += 1; }),
    hide: () => hideBridgeOfflineNotice(/** @type {any} */ (doc)),
    onOpen: () => { stopped += 1; },
    onRecover: () => { resumed += 1; },
    setTimer: (fn) => { scheduled = fn; return 1; },
    clearTimer: () => { scheduled = null; },
  });
  const unreachable = new BridgeError('offline', { code: ERR.UNREACHABLE });
  circuit.recordFailure(unreachable);
  circuit.recordFailure(unreachable);
  assert.equal(notices.length, 0);
  circuit.recordFailure(unreachable);
  circuit.recordFailure(unreachable);
  assert.equal(circuit.isOpen(), true);
  assert.equal(stopped, 1);
  assert.equal(notices.length, 1, 'one notice per page, never one per failure/tile');
  assert.match(notices[0].children[0].textContent, /bridge is not running/i);
  notices[0].children[1].click();
  assert.equal(settingsOpened, 1);

  scheduled();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(circuit.isOpen(), false);
  assert.equal(notices.length, 0);
  assert.equal(resumed, 1);
});

test('Discuss reserves its tab synchronously before transcript preparation', async () => {
  const previousDocument = globalThis.document;
  let clickHandler = null;
  globalThis.document = {
    createElement: () => ({
      textContent: '', disabled: false,
      addEventListener: (_type, fn) => { clickHandler = fn; },
    }),
  };
  const order = [];
  let releaseTranscript;
  const transcript = new Promise((resolve) => { releaseTranscript = resolve; });
  const preparedWindow = {
    opener: {},
    location: { replace: (url) => order.push(`navigate:${url}`) },
    close: () => order.push('close'),
  };
  try {
    createDiscussButton({
      getContext: () => ({ videoId: 'dQw4w9WgXcQ', title: 'Title', channel: 'Channel' }),
      getTranscript: () => { order.push('transcript'); return transcript; },
      isCurrent: () => true,
      openWindow: () => { order.push('open'); return preparedWindow; },
      copy: async () => { order.push('copy'); return true; },
      notify: () => order.push('toast'),
    });
    clickHandler({ stopPropagation() {} });
    assert.deepEqual(order, ['open', 'transcript']);
    assert.equal(preparedWindow.opener, null);
    releaseTranscript('words');
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(order.indexOf('open') < order.indexOf('copy'));
    assert.ok(order.includes('navigate:https://claude.ai/new'));
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('a cached fact-check is selected when the watch panel opens', () => {
  const cached = { trust: 8, summary: 'Previously checked', issues: [] };
  assert.equal(cachedFactcheckOf({ factcheck: cached }), cached);
  assert.equal(cachedFactcheckOf({ grade: { factcheck: cached } }), cached);
  assert.equal(cachedFactcheckOf({ grade: {} }), null);
});

test('isoDurationToSec reads the watch-page microformat and rejects guesses', () => {
  assert.equal(isoDurationToSec('PT1H2M3S'), 3723);
  assert.equal(isoDurationToSec('PT12M34S'), 754);
  assert.equal(isoDurationToSec('PT45S'), 45);
  assert.equal(isoDurationToSec('PT2H'), 7200);
  // Anything that is not a duration must be null, never a number: a guessed
  // duration would poison the words/min evidence the rubric is calibrated on.
  assert.equal(isoDurationToSec('PT0S'), null);
  assert.equal(isoDurationToSec('P1D'), null);
  assert.equal(isoDurationToSec('12:34'), null);
  assert.equal(isoDurationToSec(''), null);
  assert.equal(isoDurationToSec(null), null);
});

test('the inline position FeedIQ writes on a YouTube element is reverted', () => {
  // attachChip needs a containing block for the chip; that is the ONE style it
  // writes outside its own nodes, so it is marked and given back on teardown.
  const host = new Element('ytd-thumbnail');
  host.style.position = 'relative';
  host.setAttribute(HOST_POSITION_ATTR, '1');

  assert.equal(releaseHostPosition(host), true);
  assert.equal(host.style.position, '');
  assert.equal(host.getAttribute(HOST_POSITION_ATTR), null);
  assert.equal(releaseHostPosition(host), false, 'a second release is a no-op');

  // A host we never touched keeps whatever YouTube gave it.
  const untouched = new Element('ytd-thumbnail');
  untouched.style.position = 'absolute';
  assert.equal(releaseHostPosition(untouched), false);
  assert.equal(untouched.style.position, 'absolute');
  assert.equal(releaseHostPosition(null), false);
});

test('a 4xx from the bridge is permanent; everything else is retried', () => {
  const http = (status) => new BridgeError(`bridge HTTP ${status}`, { code: ERR.HTTP, status });
  // An unpaired bridge answers 401 to every call: retrying it forever would
  // leave the whole feed showing an analyze button that silently does nothing.
  assert.equal(isPermanentBridgeError(http(401)), true);
  assert.equal(isPermanentBridgeError(http(403)), true);
  assert.equal(isPermanentBridgeError(http(404)), true);
  assert.equal(isPermanentBridgeError(http(415)), true);
  // Rate limiting and server faults ARE transient.
  assert.equal(isPermanentBridgeError(http(429)), false);
  assert.equal(isPermanentBridgeError(http(500)), false);
  assert.equal(isPermanentBridgeError(http(503)), false);
  for (const code of [ERR.UNREACHABLE, ERR.TIMEOUT, ERR.INTERRUPTED]) {
    assert.equal(isPermanentBridgeError(new BridgeError('x', { code })), false);
  }
  // A route rejected before any I/O carries no status and is permanent.
  assert.equal(isPermanentBridgeError(new BridgeError('unknown route', { code: ERR.HTTP })), true);
  assert.equal(isPermanentBridgeError(null), false);

  assert.match(bridgeErrorText(http(401)), /pairing token/);
  assert.match(bridgeErrorText(http(403)), /pairing token/);
  assert.equal(bridgeErrorText(http(500)), 'bridge HTTP 500');
  assert.equal(bridgeErrorText(new BridgeError('bridge unreachable')), 'bridge unreachable');
  assert.equal(bridgeErrorText(null), 'bridge error');
});

test('a fact-check that outlives the service worker is re-asked, not reported failed', async () => {
  const interrupted = () => new BridgeError('bridge port disconnected',
    { code: ERR.INTERRUPTED });
  let calls = 0;
  const answer = { videoId: 'TESTfc00001', trust: 7, issues: [], cached: true };
  const result = await requestFactcheck('TESTfc00001', () => true, {
    wait: async () => {},
    post: async () => {
      calls += 1;
      // Chrome kills the worker at ~5 min; the bridge finishes and caches the
      // answer, so the re-issued POST gets it back immediately.
      if (calls < 3) throw interrupted();
      return answer;
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(result, answer);

  // A real error is surfaced at once, never re-asked.
  let httpCalls = 0;
  await assert.rejects(() => requestFactcheck('TESTfc00001', () => true, {
    wait: async () => {},
    post: async () => {
      httpCalls += 1;
      throw new BridgeError('bridge HTTP 409', { code: ERR.HTTP, status: 409 });
    },
  }), /409/);
  assert.equal(httpCalls, 1);

  // Navigating away stops the re-polling instead of looping in the background.
  let awayCalls = 0;
  await assert.rejects(() => requestFactcheck('TESTfc00001', () => false, {
    wait: async () => {},
    post: async () => { awayCalls += 1; throw interrupted(); },
  }), /disconnected/);
  assert.equal(awayCalls, 1);
});

test('a low grade the model could not support is shown, not asserted', () => {
  const prefs = { threshold: 5, goodScore: 6.5 };
  const low = { iq: 3, insight: 3, depth: 3, craft: 3, novelty: 3 };

  // Confident and low: the ✗ is earned.
  assert.equal(chipView({ status: 'done', grade: { ...low, confidence: 0.9 } }, prefs).text, '✗');

  // Unsure and low: an ordinary number in a neutral chip, never the ✗.
  const unsure = chipView({ status: 'done', grade: { ...low, confidence: 0.2 } }, prefs);
  assert.equal(unsure.state, 'unsure');
  assert.equal(unsure.text, '3');

  // A missing confidence is neutral, not certainty — old rows predate the field.
  assert.equal(chipView({ status: 'done', grade: low }, prefs).state, 'unsure');

  // One viewer axis still leaves three uncertain model axes, so it cannot
  // turn the hybrid score into an assertion.
  const partlyRated = chipView(
    { status: 'done', grade: { ...low, confidence: 0.1 }, userScores: { insight: 2 } },
    prefs,
  );
  assert.equal(partlyRated.state, 'unsure');
  assert.equal(partlyRated.text, '3');

  // Once every axis is the viewer's own number, the confidence gate no longer
  // applies to the composite.
  const fullyRated = chipView({
    status: 'done',
    grade: { ...low, confidence: 0.1 },
    userScores: { insight: 2, depth: 2, craft: 2, novelty: 2 },
  }, prefs);
  assert.equal(fullyRated.text, '✗');

  assert.equal(gradeConfidence({ confidence: 5 }), 1);
  assert.equal(gradeConfidence({ confidence: -1 }), 0);
  assert.equal(gradeConfidence(null), 0.5);
});

test('ratings round-trip a complete displayed grade identity and stay legacy-compatible', () => {
  const grade = {
    gradeVersion: 3,
    transcriptVersion: 4,
    contentHash: 'content-hash-from-the-visible-grade',
  };
  assert.deepEqual(ratingBody('dQw4w9WgXcQ', { insight: 8 }, ' useful ', grade), {
    videoId: 'dQw4w9WgXcQ',
    insight: 8,
    gradeVersion: 3,
    transcriptVersion: 4,
    contentHash: 'content-hash-from-the-visible-grade',
    comment: 'useful',
  });
  assert.deepEqual(ratingBody('dQw4w9WgXcQ', { insight: 8 }, '', {}), {
    videoId: 'dQw4w9WgXcQ', insight: 8,
  });
  assert.deepEqual(ratingBody('dQw4w9WgXcQ', { insight: 8 }, '', {
    gradeVersion: 3, contentHash: 'partial',
  }), { videoId: 'dQw4w9WgXcQ', insight: 8 }, 'a partial identity is never submitted');

  const normalized = normalizeGrade({
    iq: 6, insight: 6, depth: 6, craft: 6, novelty: 6, ...grade,
  });
  assert.equal(normalized.gradeVersion, grade.gradeVersion);
  assert.equal(normalized.transcriptVersion, grade.transcriptVersion);
  assert.equal(normalized.contentHash, grade.contentHash);
});

test('long-scroll retention is bounded without evicting displayed or in-flight records', () => {
  const videos = new Map();
  for (let i = 0; i < MAX_INACTIVE_VIDEO_RECORDS + 80; i += 1) {
    const id = `inactive-${String(i).padStart(4, '0')}`;
    videos.set(id, { id, status: 'done', transcript: 'retained transcript', lastTouched: i });
  }

  const activeId = 'activefeed1';
  const activeChip = makeChip(makeTile({ videoId: activeId }), activeId);
  const chipsById = new Map([[activeId, new Set([activeChip])]]);
  videos.set(activeId, { id: activeId, status: 'done', lastTouched: 0 });
  const inFlightId = 'oldest-flight';
  videos.set(inFlightId, { id: inFlightId, status: 'grading', lastTouched: 0 });
  const watchId = 'watch-record';
  videos.set(watchId, { id: watchId, status: 'done', lastTouched: 0 });

  evictInactiveRecords(videos, {
    chipsById, watchId, maxInactive: MAX_INACTIVE_VIDEO_RECORDS,
  });
  assert.ok(videos.size <= MAX_INACTIVE_VIDEO_RECORDS + 3);
  assert.equal(videos.has(activeId), true, 'a displayed feed record must never be evicted');
  assert.equal(videos.has(inFlightId), true, 'an in-flight record must never be evicted');
  assert.equal(videos.has(watchId), true, 'the displayed watch record must never be evicted');

  const detached = { isConnected: false };
  const registry = new Map([['gone', new Set([detached])], ['empty', new Set()]]);
  assert.equal(sweepDisconnectedChips(registry), 1);
  assert.equal(registry.size, 0, 'detached nodes and empty id sets are both released');
});

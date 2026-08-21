/* FeedIQ content entry point.
 *
 * Owns the shared state (one record per video id, the chips registered for it,
 * the per-page auto-grade budget) and the scheduling rules everything else
 * depends on:
 *
 *  - Cache probes are batched into POST /grades (cache-only, instant).
 *  - The YouTube queue awaits ONLY the transcript fetch; POST /grade is fired
 *    detached so a slow model never blocks the (globally serialized) YouTube
 *    calls.
 *  - Two independent backoffs — cache probe and grade — start at 2 s, double
 *    and cap at 30 s, and only fire while `hasLiveConsumer(id)` is still true:
 *    a recycled tile or a navigated-away watch page cancels the work.
 *  - A port disconnect (ERR.INTERRUPTED) is not an error: the grade is still
 *    running on the bridge, so we re-poll POST /grades 5 times, 3 s apart.
 *  - Scanning is THROTTLED (never debounced): YouTube mutates continuously and
 *    a debounce would starve forever.
 */

import { bridgePost, getPrefs, onPrefsChanged, openSettings } from '../runtime/client-runtime.js';
import { bridgeErrorText, isPermanentBridgeError } from '../shared/bridge-errors.js';
import { DEFAULT_PREFS } from '../shared/pref-model.js';
import { ERR, ROUTES, TIMEOUTS } from '../shared/protocol.js';
import { createTranscriptQueue, fetchTranscript } from '../yt/transcript.js';
import * as chips from './chips.js';
import * as retention from './retention.js';
import * as scanner from './scanner.js';
import { createWatchPanel, scoresLine } from './watch-panel.js';
import { installInterestObserver } from './interest.js';
import {
  closeRatePopover, isRatePopoverFor, openRatePopover, submitRating,
} from './rating.js';
import { hideTip, showTip } from './tooltip.js';
import { createBridgeOfflineCircuit, hideBridgeOfflineNotice, showBridgeOfflineNotice } from './offline.js';
import { isAutoEligible, transcriptFailureDecision } from './reliability.js';

const docEl = document.documentElement;

/** Run-once guard: the DOM is shared across worlds even when `window` is not. */
const BEAT_MS = 3000;
const STALE_LOCK_MS = 10000;

/** Scan throttle. Guarantees a pass every ~700 ms while the page mutates. */
const SCAN_THROTTLE_MS = 700;

/** Cache-probe batching window and the bridge's per-request id cap. */
const PROBE_BATCH_MS = 120;
const MAX_PROBE_IDS = 100;

/** Both backoffs: 2 s, doubling, capped at 30 s. */
const BACKOFF_START_MS = 2000;
const BACKOFF_MAX_MS = 30000;

/** Ceiling on a server-supplied `retryAfter`, so a bogus value cannot park a
 *  tile forever. The bridge's own new-grade window is 5 min. */
const MAX_RETRY_AFTER_MS = 10 * 60 * 1000;

/** ERR.INTERRUPTED re-poll: the bridge's in-flight dedup means the grade lands. */
const REPOLL_ATTEMPTS = 5;
const REPOLL_SPACING_MS = 3000;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --------------------------------------------------------------- run-once ---

/** @returns {boolean} true when this instance owns the page. */
function claimLock() {
  if (docEl.hasAttribute('data-fiq-active')) {
    const last = Number(docEl.getAttribute('data-fiq-beat') || 0);
    // A duplicated tab / restored page clones the attribute without the JS, so
    // a lock with no fresh heartbeat is stale and gets taken over.
    if (Number.isFinite(last) && Date.now() - last < STALE_LOCK_MS) return false;
  }
  docEl.setAttribute('data-fiq-active', '1');
  docEl.setAttribute('data-fiq-beat', String(Date.now()));
  setInterval(() => docEl.setAttribute('data-fiq-beat', String(Date.now())), BEAT_MS);
  return true;
}

// ------------------------------------------------------------------ state ---

/** @type {Record<string, any>} */
let prefs = { ...DEFAULT_PREFS };

/**
 * id -> record.
 * `{info, status, grade, userScores, transcript, transcriptAvailable, probed,
 *   autoPage, wantsInteractive, priority, error, probeTimer, probeDelay,
 *   gradeTimer, gradeDelay, gradeRequest, promotionSent}`
 * status: idle | probing | queued | fetching | grading | done | nocap | error
 * @type {Map<string, any>}
 */
const videos = new Map();
let recordClock = 0;

/** id -> the chips currently showing that video. @type {Map<string, Set<Element>>} */
const chipsById = new Map();

/** Auto-grade budget for the current page; reset on every navigation. */
let autoLeft = DEFAULT_PREFS.autoGradeCount;
let pageGeneration = 0;

/** @type {{id: string}[]} */
const queue = [];
let working = false;

const probePending = new Set();
/** @type {any} */
let probeTimer = null;

let lastUrl = location.href;
/** @type {any} */
let scanTimer = null;

const offlineCircuit = createBridgeOfflineCircuit({
  retry: () => bridgePost(ROUTES.GRADES, { ids: [] }, { timeoutMs: TIMEOUTS.grades }),
  show: () => showBridgeOfflineNotice(document, openSettings),
  hide: () => hideBridgeOfflineNotice(document),
  onOpen: suspendBridgeRetries,
  onRecover: resumeBridgeRetries,
});

// ------------------------------------------------------------ yt sequencing ---

// fetchTranscript already awaits a global YT_SLOT grant (Invariant 1); this
// local chain only keeps our own calls from queueing up behind each other.
const queuedTranscript = createTranscriptQueue(fetchTranscript);

/**
 * Fetch a transcript through the local YouTube chain.
 *
 * The SEGMENTS are kept, not just the text: the bridge's duration fallback
 * chain derives a video's length from the last segment timestamp, and without
 * it every watch-page grade would lose the words/min evidence the rubric is
 * calibrated on.
 * @param {string} videoId
 * @returns {Promise<?{text: string, segments: {t: number, text: string}[]}>}
 *   null when the video has no captions
 */
function fetchTranscriptQueued(videoId) {
  return queuedTranscript(videoId).then((result) => {
    if (!result || !result.text) return null;
    return { text: result.text, segments: Array.isArray(result.segments) ? result.segments : [] };
  });
}

/** Text-only view of {@link fetchTranscriptQueued}, for the Discuss button. */
const fetchTranscriptText = (videoId) =>
  fetchTranscriptQueued(videoId).then((result) => (result && result.text) || null);

// ---------------------------------------------------------------- records ---

/**
 * @param {{id: string, title?: ?string, channel?: ?string, durationSec?: ?number}} info
 * @returns {any} the (created or updated) record
 */
function ensureRecord(info) {
  let rec = videos.get(info.id);
  if (!rec) {
    rec = {
      id: info.id,
      info: { title: null, channel: null, durationSec: null, ...info },
      status: 'idle',
      grade: null,
      userScores: null,
      transcript: null,
      transcriptSegments: null,
      transcriptAvailable: false,
      probed: false,
      autoPage: -1,
      wantsInteractive: false,
      priority: 'background',
      error: null,
      probeDelay: 0,
      probeTimer: null,
      gradeDelay: 0,
      gradeTimer: null,
      gradeRequest: null,
      promotionSent: false,
      transcriptFailures: 0,
      errorRetryable: true,
      errorAction: null,
      resumeAfterOffline: false,
    };
    videos.set(info.id, rec);
  } else {
    for (const key of ['title', 'channel', 'durationSec']) {
      if (info[key] != null) rec.info[key] = info[key];
    }
  }
  rec.lastTouched = ++recordClock;
  return rec;
}

/** @param {string} id @returns {boolean} */
function liveConsumer(id) {
  return chips.hasLiveConsumer(id, { chipsById, watchId: panel.currentId() });
}

/** Drop chips that no longer describe their tile (Polymer recycling). */
function pruneChips(id) {
  const set = chipsById.get(id);
  if (!set || !set.size) return;
  let detached = false;
  for (const chip of [...set]) {
    if (chips.liveChipId(chip) === id) continue;
    chips.detachChip(chip.closest(scanner.TILE_SELECTOR), chip, id, chipsById);
    detached = true;
  }
  if (detached) scheduleScan();
}

/** Repaint every live chip of `id` and push the record into the watch panel. */
function paint(id) {
  const rec = videos.get(id);
  if (!rec) return;
  pruneChips(id);
  chips.paintChips(id, rec, prefs, chipsById);
  panel.applyRecord(id, rec);
}

/**
 * Apply a patch to a record and repaint.
 * @param {string} id
 * @param {object} patch
 */
function finish(id, patch) {
  const rec = videos.get(id);
  if (!rec) return;
  Object.assign(rec, patch);
  paint(id);
}

function repaintAll() {
  for (const id of chipsById.keys()) paint(id);
}

// ----------------------------------------------------------- cache probes ---

/** Queue a cache-only lookup for `id` (batched into one POST /grades). */
function queueProbe(id) {
  const rec = videos.get(id);
  if (!rec || rec.probePending) return;
  if (offlineCircuit.isOpen()) {
    rec.resumeAfterOffline = true;
    return;
  }
  rec.probePending = true;
  finish(id, { status: 'probing' });
  probePending.add(id);
  if (!probeTimer) probeTimer = setTimeout(flushProbe, PROBE_BATCH_MS);
}

async function flushProbe() {
  probeTimer = null;
  const ids = [...probePending].slice(0, MAX_PROBE_IDS);
  for (const id of ids) probePending.delete(id);
  if (probePending.size && !probeTimer) probeTimer = setTimeout(flushProbe, PROBE_BATCH_MS);
  if (!ids.length) return;
  try {
    const res = await bridgePost(ROUTES.GRADES, { ids }, { timeoutMs: TIMEOUTS.grades });
    offlineCircuit.recordSuccess();
    const grades = (res && res.grades) || {};
    for (const id of ids) applyProbe(id, grades[id]);
  } catch (err) {
    // A 4xx is the bridge answering "no": an unpaired bridge 401s every probe,
    // and retrying it every 30 s forever would leave the whole feed showing a
    // ✨ that silently does nothing. Only transport failures back off.
    const circuitOpen = offlineCircuit.recordFailure(err);
    const permanent = isPermanentBridgeError(err);
    for (const id of ids) {
      const rec = videos.get(id);
      if (!rec) continue;
      rec.probePending = false;
      if (permanent) {
        finish(id, { status: 'error', error: bridgeErrorText(err) });
        continue;
      }
      // Transport failure: the ids keep their auto-grade budget and retry with
      // their own backoff while a live consumer still wants them.
      finish(id, { status: 'idle' });
      if (circuitOpen) rec.resumeAfterOffline = true;
      else scheduleProbeRetry(id);
    }
  }
}

/**
 * @param {string} id
 * @param {?{grade: ?object, transcriptAvailable: boolean}} entry
 */
function applyProbe(id, entry) {
  const rec = videos.get(id);
  if (!rec) return;
  rec.probePending = false;
  rec.probed = true;
  rec.probeDelay = 0;
  if (entry && entry.grade) {
    const grade = chips.normalizeGrade(entry.grade);
    finish(id, {
      status: 'done',
      grade,
      userScores: (grade && grade.userScores) || null,
      transcriptAvailable: !!entry.transcriptAvailable,
      error: null,
    });
    return;
  }
  rec.transcriptAvailable = !!(entry && entry.transcriptAvailable);
  finish(id, { status: 'idle' });
  maybeAutoGrade(id);
}

/** @param {string} id */
function scheduleProbeRetry(id) {
  const rec = videos.get(id);
  if (!rec || rec.probeTimer) return;
  const delay = rec.probeDelay || BACKOFF_START_MS;
  rec.probeDelay = Math.min(delay * 2, BACKOFF_MAX_MS);
  rec.probeTimer = setTimeout(() => {
    rec.probeTimer = null;
    if (!liveConsumer(id)) return; // nothing is waiting for it any more
    if (rec.status === 'idle' && !rec.probed) queueProbe(id);
  }, delay);
}

// ---------------------------------------------------------- grading queue ---

/** Spend the auto-grade budget, or honour an explicit click. */
function maybeAutoGrade(id) {
  const rec = videos.get(id);
  if (!rec || rec.status !== 'idle') return;
  if (rec.wantsInteractive) {
    enqueue(id, 'interactive');
    return;
  }
  if (isAutoEligible(rec.autoPage, pageGeneration, scanner.onFeedPage()) && autoLeft > 0) {
    autoLeft -= 1;
    enqueue(id, 'background');
  }
}

/**
 * @param {string} id
 * @param {'interactive'|'background'} priority
 */
function enqueue(id, priority) {
  const rec = videos.get(id);
  if (!rec || rec.status !== 'idle') return;
  if (offlineCircuit.isOpen()) {
    rec.resumeAfterOffline = true;
    return;
  }
  rec.priority = priority;
  if (priority === 'interactive') rec.wantsInteractive = true;
  finish(id, { status: 'queued', error: null });
  const item = { id };
  if (priority === 'interactive') queue.unshift(item);
  else queue.push(item);
  // never awaited: a rejection here must not take the loop down for good
  if (!working) workLoop().catch(() => { working = false; });
}

/** Move an already-running id to the head of both our queue and the bridge's. */
function promote(id) {
  const rec = videos.get(id);
  if (!rec) return;
  rec.priority = 'interactive';
  rec.wantsInteractive = true;
  const at = queue.findIndex((item) => item.id === id);
  if (at > 0) queue.unshift(...queue.splice(at, 1));
  // Once the POST exists at the bridge, a duplicate same-id request promotes
  // its limiter job through in-flight dedup. Reuse the exact body: no extra
  // YouTube request, and no risk if the promotion races initial persistence.
  if (rec.status === 'grading' && rec.gradeRequest && !rec.promotionSent) {
    rec.promotionSent = true;
    bridgePost(ROUTES.GRADE, { ...rec.gradeRequest, priority: 'interactive' },
      { timeoutMs: TIMEOUTS.grade }).catch(() => {});
  }
}

async function workLoop() {
  working = true;
  while (queue.length) {
    const { id } = queue.shift();
    const rec = videos.get(id);
    if (!rec) continue;
    if (!liveConsumer(id)) {
      finish(id, { status: 'idle' });
      continue;
    }
    try {
      let transcript = rec.transcript;
      // The bridge already has a current-version transcript: omit ours entirely
      // rather than spending a YouTube call on it.
      if (!rec.transcriptAvailable && transcript == null) {
        finish(id, { status: 'fetching' });
        const fetched = await fetchTranscriptQueued(id);
        transcript = (fetched && fetched.text) || null;
        rec.transcript = transcript;
        rec.transcriptSegments = (fetched && fetched.segments) || null;
        rec.transcriptFailures = 0;
        if (!liveConsumer(id)) {
          finish(id, { status: 'idle' });
          continue;
        }
      }
      if (offlineCircuit.isOpen()) {
        rec.resumeAfterOffline = true;
        finish(id, { status: 'idle' });
        continue;
      }
      finish(id, { status: 'grading' });
      fireGrade(id, rec.transcriptAvailable ? null : transcript);
      // No sleep here: the transcript fetch is what the YouTube spacing gates,
      // and POST /grade is detached.
    } catch (err) {
      rec.transcriptFailures += 1;
      const decision = transcriptFailureDecision(err, rec.transcriptFailures);
      finish(id, {
        status: decision.state,
        error: decision.message,
        errorRetryable: decision.retryable,
        errorAction: decision.action,
      });
      if (decision.retry) {
        scheduleGradeRetry(id);
      }
    }
  }
  working = false;
}

/**
 * Fire POST /grade detached: the model is slow and must not hold the YouTube
 * queue. The result resolves straight into the record.
 * @param {string} id
 * @param {?string} transcript
 */
function fireGrade(id, transcript) {
  const rec = videos.get(id);
  if (!rec) return;
  const body = {
    videoId: id,
    title: rec.info.title || null,
    channel: rec.info.channel || null,
    url: `https://www.youtube.com/watch?v=${id}`,
    priority: rec.priority === 'interactive' ? 'interactive' : 'background',
  };
  if (rec.info.durationSec != null) body.durationSec = rec.info.durationSec;
  if (transcript != null) {
    body.transcript = { text: transcript };
    // Segments carry the timestamps the bridge's duration fallback needs when
    // the tile/watch page could not report a duration.
    if (rec.transcriptSegments && rec.transcriptSegments.length) {
      body.transcript.segments = rec.transcriptSegments;
    }
  }
  rec.gradeRequest = body;
  rec.promotionSent = false;
  bridgePost(ROUTES.GRADE, body, { timeoutMs: TIMEOUTS.grade }).then(
    (grade) => applyGrade(id, grade),
    (err) => onGradeError(id, err),
  ).finally(() => {
    if (rec.gradeRequest === body) rec.gradeRequest = null;
  });
}

/**
 * @param {string} id
 * @param {?object} raw grade payload from the bridge
 */
function applyGrade(id, raw) {
  offlineCircuit.recordSuccess();
  const grade = chips.normalizeGrade(raw);
  if (!grade || grade.iq == null) {
    finish(id, { status: 'error', error: 'malformed grade payload' });
    return;
  }
  const rec = videos.get(id);
  if (rec) rec.gradeDelay = 0;
  finish(id, {
    status: 'done',
    grade,
    userScores: grade.userScores || null,
    transcriptAvailable: true,
    error: null,
    errorRetryable: true,
    errorAction: null,
  });
}

/**
 * @param {string} id
 * @param {any} err a BridgeError
 */
function onGradeError(id, err) {
  const code = err && err.code;
  const circuitOpen = offlineCircuit.recordFailure(err);
  if (code === ERR.INTERRUPTED) {
    // The background port died mid-request; the bridge kept grading.
    repollGrades(id).catch(() => {});
    return;
  }
  if (code === ERR.HTTP) {
    const retryAfter = Number(err && err.body && err.body.retryAfter);
    if (err.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
      finish(id, { status: 'idle' });
      // HONOUR the server's window. Truncating it to the 30 s backoff cap would
      // retry ~10 times inside a single 5-minute rate-limit window, per tile.
      scheduleGradeRetry(id, Math.min(
        Math.max(retryAfter * 1000, BACKOFF_START_MS), MAX_RETRY_AFTER_MS));
      return;
    }
    finish(id, { status: 'error', error: bridgeErrorText(err) });
    return;
  }
  if (code === ERR.UNREACHABLE) {
    finish(id, { status: 'idle' });
    const rec = videos.get(id);
    if (circuitOpen) {
      if (rec) rec.resumeAfterOffline = true;
    } else scheduleGradeRetry(id);
    return;
  }
  // TIMEOUT: transient, keep the tile clickable and retry.
  finish(id, { status: 'idle' });
  scheduleGradeRetry(id);
}

/**
 * Re-poll the cache after an INTERRUPTED grade. Cheap (cache-only) and bounded.
 * @param {string} id
 */
async function repollGrades(id) {
  for (let attempt = 0; attempt < REPOLL_ATTEMPTS; attempt++) {
    if (!liveConsumer(id)) {
      finish(id, { status: 'idle' });
      return;
    }
    await sleep(REPOLL_SPACING_MS);
    try {
      const res = await bridgePost(ROUTES.GRADES, { ids: [id] }, { timeoutMs: TIMEOUTS.grades });
      offlineCircuit.recordSuccess();
      const entry = res && res.grades && res.grades[id];
      if (entry && entry.grade) {
        applyGrade(id, entry.grade);
        return;
      }
    } catch (error) {
      if (offlineCircuit.recordFailure(error)) {
        const rec = videos.get(id);
        if (rec) rec.resumeAfterOffline = true;
        finish(id, { status: 'idle' });
        return;
      }
    }
  }
  finish(id, { status: 'idle' });
  scheduleGradeRetry(id);
}

/**
 * @param {string} id
 * @param {number} [forcedDelay] explicit delay (429 retryAfter)
 */
function scheduleGradeRetry(id, forcedDelay) {
  const rec = videos.get(id);
  if (!rec || rec.gradeTimer) return;
  if (offlineCircuit.isOpen()) {
    rec.resumeAfterOffline = true;
    return;
  }
  const delay = forcedDelay || rec.gradeDelay || BACKOFF_START_MS;
  if (!forcedDelay) rec.gradeDelay = Math.min(delay * 2, BACKOFF_MAX_MS);
  rec.gradeTimer = setTimeout(() => {
    rec.gradeTimer = null;
    if (rec.status !== 'idle' || !liveConsumer(id)) return;
    enqueue(id, rec.priority === 'interactive' ? 'interactive' : 'background');
  }, delay);
}

// ------------------------------------------------------------------- chips ---

/** @param {string} id @param {Element} chip */
function registerChip(id, chip) {
  let set = chipsById.get(id);
  if (!set) {
    set = new Set();
    chipsById.set(id, set);
  }
  set.add(chip);
}

/**
 * Build the hover tooltip body for a record. Model strings go in as text only.
 * @param {HTMLElement} el
 * @param {string} id
 */
function buildChipTip(el, id) {
  const rec = videos.get(id);
  if (!rec) return;
  if (rec.status === 'done' && rec.grade) {
    const heading = document.createElement('b');
    heading.textContent = chips.cleanText(rec.grade.title || rec.info.title || id, chips.CAPS.title);
    el.append(heading, document.createElement('br'), scoresLine(rec.grade, rec.userScores));
    const tldr = chips.cleanText(rec.grade.tldr, chips.CAPS.tldr);
    if (tldr) el.append(document.createElement('br'), document.createElement('br'), tldr);
    // Say why the chip is a neutral number rather than a verdict. Without this
    // the softened chip just looks like an inconsistent one.
    if (chips.gradeConfidence(rec.grade) < chips.CONFIDENCE_FLOOR) {
      const note = document.createElement('i');
      note.textContent = 'The transcript did not clearly support this grade.';
      el.append(document.createElement('br'), document.createElement('br'), note);
    }
    return;
  }
  if (rec.status === 'nocap') {
    el.textContent = 'No transcript available for this video.';
    return;
  }
  if (rec.status === 'error') {
    const action = rec.errorAction === 'settings'
      ? ' — click to open settings'
      : (rec.errorRetryable === false ? '' : ' — click to retry');
    el.textContent = `Grading failed: ${chips.cleanText(rec.error, 200) || 'unknown error'}${action}`;
    return;
  }
  if (rec.status === 'idle') {
    el.textContent = 'Click to analyze this video.';
    return;
  }
  el.textContent = 'Analyzing…';
}

const chipHandlers = {
  /** @param {Element} chip */
  onClick(chip) {
    const id = chips.liveChipId(chip);
    if (!id) {
      // the tile was recycled under us: drop the popover and re-scan
      if (isRatePopoverFor(chip)) closeRatePopover();
      scheduleScan();
      return;
    }
    const rec = videos.get(id);
    if (!rec) return;
    switch (rec.status) {
      case 'idle':
        rec.wantsInteractive = true;
        if (!rec.probed) queueProbe(id);
        else enqueue(id, 'interactive');
        break;
      case 'error':
        if (rec.errorRetryable === false) {
          if (rec.errorAction === 'settings') openSettings();
          break;
        }
        rec.error = null;
        rec.status = 'idle';
        rec.wantsInteractive = true;
        rec.transcriptFailures = 0;
        rec.gradeDelay = 0;
        // A probe that failed never reached the cache: re-probe rather than
        // spending a YouTube transcript call the bridge may not even need.
        if (!rec.probed) queueProbe(id);
        else enqueue(id, 'interactive');
        break;
      case 'done':
        if (isRatePopoverFor(chip)) closeRatePopover();
        else openChipRating(chip, id);
        break;
      case 'nocap':
        break;
      default:
        promote(id);
    }
  },
  /** @param {Element} chip */
  onEnter(chip) {
    const id = chips.liveChipId(chip);
    if (!id) {
      scheduleScan();
      return;
    }
    showTip(chip, (el) => buildChipTip(el, id));
  },
  onLeave() {
    hideTip();
  },
};

/** @param {Element} chip @param {string} id */
function openChipRating(chip, id) {
  const rec = videos.get(id);
  if (!rec || !rec.grade) return;
  const displayedGrade = rec.grade;
  openRatePopover(chip, {
    title: displayedGrade.title || rec.info.title || id,
    subtitle: scoresLine(displayedGrade, rec.userScores),
    userScores: rec.userScores,
    isStale: () => chips.liveChipId(chip) !== id,
    onPick: (axis, n) => submitRating(id, { [axis]: n }, undefined, displayedGrade).then((res) => {
      const next = (res && res.userScores) || { ...(rec.userScores || {}), [axis]: n };
      rec.userScores = next;
      paint(id);
      return next;
    }),
  });
}

/**
 * Register a tile: record, chip, cache probe (or auto-grade if already probed).
 * @param {Element} tile
 * @param {boolean} allowAuto only feed tiles may spend the auto-grade budget
 */
function processTile(tile, allowAuto) {
  const info = scanner.tileInfo(tile);
  if (!info) return;
  const rec = ensureRecord(info);
  if (allowAuto) rec.autoPage = pageGeneration;
  const existing = tile.querySelector('.fiq-chip');
  if (existing && existing.dataset.fiqId !== info.id) {
    // stale binding the revalidation pass has not seen yet: never two chips
    chips.detachChip(tile, existing, existing.dataset.fiqId, chipsById);
    tile.dataset.fiqSeen = info.id;
  }
  const chip = existing && existing.dataset.fiqId === info.id
    ? existing
    : chips.attachChip(tile, info.id, chipHandlers);
  registerChip(info.id, chip);
  chips.paintChip(chip, rec, prefs);
  if (rec.status !== 'idle') return;
  if (!rec.probed) queueProbe(info.id);
  else maybeAutoGrade(info.id);
}

// ------------------------------------------------------------- watch panel ---

const panel = createWatchPanel({
  prefs: () => prefs,
  watchInfo: () => scanner.watchInfo(),
  getRecord: (id) => videos.get(id),
  requestGrade: (info) => {
    if (!info || !info.id) return;
    const rec = ensureRecord(info);
    rec.wantsInteractive = true;
    if (rec.status === 'done') {
      panel.applyRecord(info.id, rec);
      return;
    }
    if (rec.status === 'idle') {
      if (!rec.probed) queueProbe(info.id);
      else enqueue(info.id, 'interactive');
      return;
    }
    promote(info.id);
  },
  retryGrade: (id) => {
    const rec = videos.get(id);
    if (!rec) return;
    if (rec.errorRetryable === false) {
      if (rec.errorAction === 'settings') openSettings();
      return;
    }
    rec.error = null;
    rec.wantsInteractive = true;
    rec.transcriptFailures = 0;
    rec.gradeDelay = 0;
    if (rec.status === 'error' || rec.status === 'nocap') rec.status = 'idle';
    if (rec.status !== 'idle') {
      promote(id);
      return;
    }
    if (!rec.probed) queueProbe(id);
    else enqueue(id, 'interactive');
  },
  fetchTranscriptQueued: fetchTranscriptText,
  rememberTranscript: (id, text) => {
    const rec = videos.get(id);
    if (rec) rec.transcript = text;
  },
  onUserScores: (id, userScores) => {
    const rec = videos.get(id);
    if (!rec) return;
    rec.userScores = userScores;
    pruneChips(id);
    chips.paintChips(id, rec, prefs, chipsById);
  },
});

// -------------------------------------------------------------- lifecycle ---

/** Mirror YouTube's light/dark so our surfaces stay readable if its tokens go. */
function isDarkTheme() {
  if (docEl.hasAttribute('dark')) return true;
  for (const el of [document.body, docEl]) {
    if (!el) continue;
    const parts = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).map(Number);
    if (parts.length >= 3 && !(parts.length >= 4 && parts[3] === 0)) {
      return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2] < 128;
    }
  }
  return false;
}

function applyTheme() {
  docEl.setAttribute('data-fiq-theme', isDarkTheme() ? 'dark' : 'light');
}

function applyHideShorts() {
  if (prefs.hideShorts && prefs.enabled) docEl.setAttribute('data-fiq-hide-shorts', '1');
  else docEl.removeAttribute('data-fiq-hide-shorts');
}

/** Remove every trace of the UI (extension disabled). */
function tearDownUi() {
  panel.teardown();
  closeRatePopover();
  hideTip();
  scanner.removeAllChips(chipsById);
  offlineCircuit.reset();
  retention.evictInactiveRecords(videos, {
    chipsById,
    watchId: null,
    maxInactive: retention.MAX_INACTIVE_VIDEO_RECORDS,
  });
}

/** Stop tile-owned retry timers; one shared probe now owns bridge recovery. */
function suspendBridgeRetries() {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = null;
  probePending.clear();
  for (const { id } of queue.splice(0)) {
    const rec = videos.get(id);
    if (!rec) continue;
    rec.resumeAfterOffline = true;
    if (rec.status === 'queued') finish(id, { status: 'idle' });
  }
  for (const rec of videos.values()) {
    if (rec.probeTimer) clearTimeout(rec.probeTimer);
    if (rec.gradeTimer) clearTimeout(rec.gradeTimer);
    rec.probeTimer = null;
    rec.gradeTimer = null;
    rec.probePending = false;
    if (rec.status === 'probing') {
      rec.resumeAfterOffline = true;
      finish(rec.id, { status: 'idle' });
    }
  }
}

/** Resume only records whose live work the shared circuit stopped. */
function resumeBridgeRetries() {
  for (const rec of videos.values()) {
    if (!rec.resumeAfterOffline || !liveConsumer(rec.id) || rec.status !== 'idle') continue;
    rec.resumeAfterOffline = false;
    if (!rec.probed) queueProbe(rec.id);
    else enqueue(rec.id, rec.priority === 'interactive' ? 'interactive' : 'background');
  }
  scheduleScan();
}

function scheduleScan() {
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    tick();
  }, SCAN_THROTTLE_MS);
}

function tick() {
  // Fallback navigation detection: `popstate` alone misses YouTube's SPA
  // transitions, and yt-navigate-finish can be missed while we were asleep.
  if (location.href !== lastUrl) {
    onNavigate();
    return;
  }
  if (!prefs.enabled) return;
  scanner.scan({ processTile, chipsById, hideShorts: prefs.hideShorts });
  panel.mount();
  retention.sweepDisconnectedChips(chipsById);
  retention.evictInactiveRecords(videos, {
    chipsById,
    watchId: panel.currentId(),
    maxInactive: retention.MAX_INACTIVE_VIDEO_RECORDS,
  });
}

function onNavigate() {
  lastUrl = location.href;
  pageGeneration += 1;
  autoLeft = prefs.autoGradeCount;
  hideTip();
  closeRatePopover();
  applyTheme();
  if (prefs.enabled) panel.sync();
  else panel.teardown();
  retention.sweepDisconnectedChips(chipsById);
  retention.evictInactiveRecords(videos, {
    chipsById,
    watchId: panel.currentId(),
    maxInactive: retention.MAX_INACTIVE_VIDEO_RECORDS,
  });
  scheduleScan();
}

function start() {
  applyTheme();
  new MutationObserver(applyTheme).observe(docEl, { attributes: true, attributeFilter: ['dark'] });
  // No `capture: true` scroll listeners on window: YouTube's inner containers
  // scroll constantly and would drown the page in work.
  new MutationObserver((records) => scanner.handleScanMutations(records, scheduleScan))
    .observe(docEl, scanner.SCAN_MUTATION_OPTIONS);
  window.addEventListener('yt-navigate-finish', onNavigate);

  installInterestObserver({
    getTileInfo: (tile) => {
      if (!prefs.enabled) return null;
      const info = scanner.tileInfo(tile);
      return info ? { id: info.id, title: info.title, channel: info.channel } : null;
    },
    getWatchInfo: () => {
      if (!prefs.enabled) return null;
      const info = scanner.watchInfo();
      return info ? { id: info.id, title: info.title, channel: info.channel } : null;
    },
  });

  onPrefsChanged((next) => {
    const wasEnabled = prefs.enabled;
    const wasPanel = prefs.showWatchPanel;
    prefs = next;
    autoLeft = Math.max(autoLeft, 0);
    applyHideShorts();
    if (!next.enabled) {
      tearDownUi();
      return;
    }
    if (!wasEnabled) {
      panel.sync();
      scheduleScan();
      return;
    }
    if (wasPanel !== next.showWatchPanel) {
      panel.teardown();
      panel.sync();
    }
    repaintAll();
    scheduleScan();
  });

  getPrefs().then((loaded) => {
    prefs = loaded;
    autoLeft = loaded.autoGradeCount;
    applyHideShorts();
    if (!loaded.enabled) return;
    panel.sync();
    scheduleScan();
  }).catch(() => {
    // storage unavailable: run on the defaults rather than doing nothing
    applyHideShorts();
    panel.sync();
    scheduleScan();
  });
}

/**
 * Start the content surface after its platform runtime has been installed.
 * @returns {boolean} whether this instance acquired the page lock
 */
export function startContent() {
  if (!claimLock()) return false;
  // The Shorts-hiding attribute is applied from the DEFAULT in this first
  // synchronous tick (storage.local cannot be read synchronously) and corrected
  // as soon as the stored prefs resolve — otherwise Shorts flash in before we
  // can hide them. Only the instance holding the lock touches it.
  if (DEFAULT_PREFS.hideShorts) docEl.setAttribute('data-fiq-hide-shorts', '1');
  start();
  return true;
}

/**
 * YouTube transcript route (ported from the reference prototype's yt-api.js).
 *
 * Only ONE endpoint works: POST /youtubei/v1/get_panel with the modern
 * transcript panel id. DEAD ENDS, verified — do not retry them:
 *   - legacy /youtubei/v1/get_transcript → 400 even in-browser
 *   - timedtext captionTracks → pot-gated, content-bound tokens
 *
 * Invariant 1: every YouTube network call first awaits a globally serialized
 * slot (≥2 s apart across all tabs) from the background.
 */

import { capabilities, youtubeRequest } from '../runtime/client-runtime.js';
import { ERR, TIMEOUTS } from '../shared/protocol.js';
import { getContext, invalidateContext } from './context.js';

const PANEL_ID = 'PAmodern_transcript_view';
const VIDEO_ID_RE = /^[\w-]{11}$/;

/** Thrown for every "no transcript for this video" outcome. */
export class TranscriptUnavailable extends Error {
  /** @param {string} message @param {{cause?:unknown, status?:number, kind?:string}} [info] */
  constructor(message, info = {}) {
    super(message);
    this.name = 'TranscriptUnavailable';
    if (info.cause !== undefined) this.cause = info.cause;
    if (info.status !== undefined) /** @type {number|undefined} */ (this.status = info.status);
    if (info.kind !== undefined) /** @type {string|undefined} */ (this.kind = info.kind);
  }
}

/** Typed deadline failure so the scheduler can bound transport retries. */
export class TranscriptTimeout extends TranscriptUnavailable {
  /** @param {number} timeoutMs @param {{cause?:unknown}} [info] */
  constructor(timeoutMs, info = {}) {
    super(`transcript request timed out after ${timeoutMs}ms`, {
      ...info,
      kind: 'timeout',
    });
    this.name = 'TranscriptTimeout';
    this.code = ERR.TIMEOUT;
    this.timeoutMs = timeoutMs;
  }
}

// ------------------------------------------------------------------ auth ---

/** @param {string} str @returns {Promise<string>} lowercase hex SHA-1 */
async function sha1hex(str) {
  const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * SAPISIDHASH headers. The classic single format is tried first; the dual
 * "_u" variant is what the site itself sends in 2026 and is remembered once a
 * 401 forces it. SAPISID falls back to __Secure-3PAPISID.
 * @param {'single'|'dual'} variant
 * @param {string} origin
 * @returns {Promise<Record<string,string>>}
 */
export async function authHeaders(
  variant,
  origin,
  cookieText = document.cookie,
  ts = Math.floor(Date.now() / 1000),
) {
  const cookie = (name) => {
    const prefix = `${name}=`;
    for (const part of String(cookieText || '').split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length);
    }
    return null;
  };
  const threeP = cookie('__Secure-3PAPISID');
  const primary = cookie('SAPISID') || threeP;
  if (!primary) return {};
  const primaryHex = await sha1hex(`${ts} ${primary} ${origin}`);
  let auth = `SAPISIDHASH ${ts}_${primaryHex}${variant === 'dual' ? '_u' : ''}`;
  if (variant === 'dual' && threeP) {
    const threePHex = await sha1hex(`${ts} ${threeP} ${origin}`);
    auth += ` SAPISID3PHASH ${ts}_${threePHex}_u`;
  }
  return { Authorization: auth, 'X-Goog-AuthUser': '0' };
}

/** Remembered across calls once a 401 proves the dual variant is required. */
let authVariant = /** @type {'single'|'dual'} */ ('single');

// ---------------------------------------------------------------- params ---

/**
 * params = base64url(protobuf bytes: AA 09 0F 0A 0B + videoId + 18 02).
 * The 11-char id sits as plain ASCII inside the submessage.
 * @param {string} videoId
 * @returns {string}
 */
export function paramsFor(videoId) {
  if (!VIDEO_ID_RE.test(videoId)) {
    throw new TranscriptUnavailable(`bad video id: ${videoId}`, { kind: 'invalid' });
  }
  const bytes = '\xAA\x09\x0F\x0A\x0B' + videoId + '\x18\x02';
  return btoa(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ----------------------------------------------------------------- parse ---

/** @param {unknown} s "1:02:03" → seconds */
function tsToSec(s) {
  return String(s || '0').split(':').reduce((acc, part) => acc * 60 + (Number(part) || 0), 0);
}

/**
 * Collect transcript segments from a get_panel response.
 * Modern shape: transcriptSegmentViewModel {simpleText, timestamp}.
 * Legacy transcriptSegmentRenderer {snippet.runs, startMs} kept as fallback.
 * @param {any} json
 * @returns {{t:number, text:string}[]} sorted by timestamp
 */
export function parsePanel(json) {
  /** @type {{t:number, text:string}[]} */
  const segments = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'transcriptSegmentViewModel' && v && typeof v === 'object') {
        const text = String(v.simpleText || '').replace(/\s+/g, ' ').trim();
        if (text) segments.push({ t: tsToSec(v.timestamp), text });
      } else if (k === 'transcriptSegmentRenderer' && v && typeof v === 'object') {
        const text = ((v.snippet || {}).runs || []).map((r) => r && r.text).join(' ')
          .replace(/\s+/g, ' ').trim();
        if (text) segments.push({ t: Math.round(Number(v.startMs) / 1000) || 0, text });
      } else walk(v);
    }
  };
  walk(json);
  segments.sort((a, b) => a.t - b.t);
  return segments;
}

/**
 * Drop consecutive duplicate lines (rolling auto-captions repeat them).
 * This happens HERE, exactly once: the bridge's transcript-trim is idempotent
 * and must not re-dedup, or the words/min evidence the rubric is calibrated on
 * is skewed.
 * @param {{t:number, text:string}[]} segments
 * @returns {{t:number, text:string}[]}
 */
export function dedupeSegments(segments) {
  return segments.filter((s, i) => !i || s.text !== segments[i - 1].text);
}

const LANG_KEYS = new Set(['languageCode', 'trackLanguageCode']);
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/**
 * Best-effort transcript language tag from the panel payload.
 * @param {any} json
 * @returns {string|undefined}
 */
function findLanguage(json) {
  /** @type {string|undefined} */
  let found;
  const walk = (o) => {
    if (found || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const v of o) { walk(v); if (found) return; } return; }
    for (const [k, v] of Object.entries(o)) {
      if (LANG_KEYS.has(k) && typeof v === 'string' && LANG_RE.test(v)) { found = v; return; }
      walk(v);
      if (found) return;
    }
  };
  walk(json);
  return found;
}

/**
 * @param {string} videoId
 * @returns {{url:string, headers:Record<string,string>, body:string, origin:string}}
 */
function buildRequest(videoId) {
  const origin = location.origin;
  const context = getContext();
  const headers = {
    'Content-Type': 'application/json',
    'X-Youtube-Client-Name': '1',
    'X-Youtube-Client-Version': (context.client && context.client.clientVersion) || '',
    'X-Goog-Visitor-Id': (context.client && context.client.visitorData) || '',
    'X-Origin': origin,
  };
  const body = JSON.stringify({ context, panelId: PANEL_ID, params: paramsFor(videoId) });
  return { url: `${origin}/youtubei/v1/get_panel?prettyPrint=false`, headers, body, origin };
}

/**
 * One authenticated get_panel POST. Awaits a global YouTube slot first.
 * @param {{url:string, headers:Record<string,string>, body:string, origin:string}} req
 * @param {'single'|'dual'} variant
 * @param {boolean} viaMainWorld
 * @returns {Promise<{ok:boolean, status:number, text:string}>}
 */
async function postPanel(req, variant, viaMainWorld) {
  const headers = { ...req.headers, ...(await authHeaders(variant, req.origin)) };
  try {
    return await youtubeRequest(
      req.url,
      { method: 'POST', headers, body: req.body },
      {
        mainWorld: viaMainWorld && capabilities.mainWorldFetch,
        timeoutMs: TIMEOUTS.transcript,
      },
    );
  } catch (error) {
    if (error && error.code === ERR.TIMEOUT) {
      throw new TranscriptTimeout(TIMEOUTS.transcript, { cause: error });
    }
    if (error && error.code === 'MAIN_WORLD_FETCH') {
      throw new TranscriptUnavailable(String(error.message || error), {
        cause: error,
        kind: 'transport',
      });
    }
    throw error;
  }
}

/**
 * @param {string} videoId
 * @returns {Promise<any>} parsed get_panel JSON
 */
async function fetchPanel(videoId) {
  let req = buildRequest(videoId);
  let res = await postPanel(req, authVariant, false);

  // Single → dual SAPISIDHASH retry, remembered for every later call.
  if (res.status === 401 && authVariant === 'single') {
    authVariant = 'dual';
    res = await postPanel(req, 'dual', false);
  }

  if (res.status === 401 || res.status === 403) {
    // A 401 that survives the dual retry means the cached context is stale.
    invalidateContext();
    if (capabilities.mainWorldFetch) {
      req = buildRequest(videoId);
      res = await postPanel(req, authVariant, true);
    }
  }

  if (!res.ok) {
    const detail = String(res.text || '').replace(/\s+/g, ' ').slice(0, 160);
    throw new TranscriptUnavailable(`get_panel HTTP ${res.status}: ${detail}`, {
      status: res.status,
      kind: res.status === 401 || res.status === 403
        ? 'auth'
        : (res.status >= 500 || res.status === 408 || res.status === 429 ? 'transport' : 'http'),
    });
  }
  try {
    return JSON.parse(res.text);
  } catch (err) {
    throw new TranscriptUnavailable('get_panel returned non-JSON', { cause: err, kind: 'malformed' });
  }
}

/**
 * Fetch and normalize a video's transcript.
 * @param {string} videoId 11-char YouTube id
 * @returns {Promise<{segments:{t:number, text:string}[], text:string, lang?:string}>}
 * @throws {TranscriptUnavailable} no captions, auth failure, or transport error
 */
export async function fetchTranscript(videoId) {
  if (!VIDEO_ID_RE.test(String(videoId))) {
    throw new TranscriptUnavailable(`bad video id: ${videoId}`, { kind: 'invalid' });
  }
  let json;
  try {
    json = await fetchPanel(videoId);
  } catch (err) {
    if (err instanceof TranscriptUnavailable) throw err;
    const message = String((err && err.message) || err);
    throw new TranscriptUnavailable(`transcript fetch failed: ${message}`, {
      cause: err,
      kind: /INNERTUBE_CONTEXT/i.test(message) ? 'context' : 'transport',
    });
  }
  const segments = dedupeSegments(parsePanel(json));
  if (!segments.length) {
    throw new TranscriptUnavailable('no transcript segments in get_panel response', {
      kind: 'unavailable',
    });
  }
  const out = { segments, text: segments.map((s) => s.text).join(' ') };
  const lang = findLanguage(json);
  if (lang) /** @type {any} */ (out).lang = lang;
  return out;
}

/**
 * Create a serialized transcript queue whose tail advances after both success
 * and failure. A timed-out request therefore cannot wedge every later tile.
 * @param {(videoId:string) => Promise<any>} [load]
 * @returns {(videoId:string) => Promise<any>}
 */
export function createTranscriptQueue(load = fetchTranscript) {
  let tail = Promise.resolve();
  return (videoId) => {
    const run = tail.then(() => load(videoId));
    tail = run.then(() => {}, () => {});
    return run;
  };
}

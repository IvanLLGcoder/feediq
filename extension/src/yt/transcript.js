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

import { MSG } from '../shared/messages.js';
import { getContext, invalidateContext } from './context.js';

/** Resolved lazily so tests can install a stubbed runtime after import. */
const api = () => globalThis.browser ?? globalThis.chrome;

/**
 * Internal (non-MSG) channel for the Firefox MAIN-world fetch fallback.
 * Kept out of MSG because that enum is pinned by SPEC; the background imports
 * this constant so the two sides cannot drift.
 */
export const MAIN_WORLD_FETCH_MSG = 'feediq:main-world-fetch';

const PANEL_ID = 'PAmodern_transcript_view';
const YT_MIN_SPACING_MS = 2000;
const VIDEO_ID_RE = /^[\w-]{11}$/;

/** Thrown for every "no transcript for this video" outcome. */
export class TranscriptUnavailable extends Error {
  /** @param {string} message @param {{cause?:unknown, status?:number}} [info] */
  constructor(message, info = {}) {
    super(message);
    this.name = 'TranscriptUnavailable';
    if (info.cause !== undefined) this.cause = info.cause;
    if (info.status !== undefined) /** @type {number|undefined} */ (this.status = info.status);
  }
}

/**
 * Build-flag gate for the MAIN-world fetch fallback (off by default).
 * Written so it is safe both when the bundler `define`s the bare identifier
 * and when nothing defines it at all.
 *
 * Exported so the BACKGROUND gates its handler on the same constant: the
 * escape hatch injects an arbitrary authenticated request into the page's own
 * JS context, so the flag must switch off the capability, not merely its
 * caller. With esbuild's `define` this folds to a constant and the handler is
 * dead-code-eliminated in default builds.
 * @returns {boolean}
 */
export function mainWorldEnabled() {
  // eslint-disable-next-line no-undef
  if (typeof FIQ_MAIN_WORLD_FETCH !== 'undefined') return !!FIQ_MAIN_WORLD_FETCH;
  return globalThis.FIQ_MAIN_WORLD_FETCH === true;
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- yt slot ---

let ytChain = Promise.resolve();
let lastLocalYtCallAt = 0;

/**
 * Per-tab fallback spacing, used only when the background grant is
 * unreachable (service worker restarting). Degrades the global guarantee to a
 * per-tab one instead of letting calls fan out against YouTube.
 * @returns {Promise<void>}
 */
function localSlot() {
  const run = ytChain.then(async () => {
    const wait = lastLocalYtCallAt + YT_MIN_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastLocalYtCallAt = Date.now();
  });
  ytChain = run.then(() => {}, () => {});
  return run;
}

/**
 * Await a global YouTube call slot from the background (Invariant 1).
 * @returns {Promise<void>}
 */
export async function awaitYtSlot() {
  const runtime = api()?.runtime;
  for (let attempt = 0; runtime && attempt < 2; attempt++) {
    try {
      const res = await runtime.sendMessage({ type: MSG.YT_SLOT });
      if (res && res.ok) return;
    } catch { /* no receiver: worker asleep or extension reloading */ }
  }
  await localSlot();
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
async function authHeaders(variant, origin) {
  const m = document.cookie.match(/(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=([^;]+)/);
  if (!m) return {};
  const ts = Math.floor(Date.now() / 1000);
  const hex = await sha1hex(`${ts} ${m[1]} ${origin}`);
  const auth = variant === 'dual'
    ? `SAPISIDHASH ${ts}_${hex}_u SAPISID3PHASH ${ts}_${hex}_u`
    : `SAPISIDHASH ${ts}_${hex}`;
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
  if (!VIDEO_ID_RE.test(videoId)) throw new TranscriptUnavailable(`bad video id: ${videoId}`);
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

// --------------------------------------------------------------- transport ---

/**
 * The ONE raw network call. Isolated so the MAIN-world swap is a single line
 * and so the return shape is structured-cloneable across the two transports.
 * @param {string} url
 * @param {{method:string, headers:Record<string,string>, body:string}} init
 * @param {boolean} viaMainWorld
 * @returns {Promise<{ok:boolean, status:number, text:string}>}
 */
async function rawFetch(url, init, viaMainWorld) {
  if (viaMainWorld) return mainWorldFetch(url, init);
  // Chrome content scripts do NOT send cookies by default, even same-origin.
  const res = await fetch(url, { ...init, credentials: 'include' });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

/**
 * Firefox fallback: the background injects a MAIN-world helper via
 * scripting.executeScript({world:'MAIN'}) and returns its result.
 * @param {string} url
 * @param {{method:string, headers:Record<string,string>, body:string}} init
 * @returns {Promise<{ok:boolean, status:number, text:string}>}
 */
async function mainWorldFetch(url, init) {
  const runtime = api()?.runtime;
  if (!runtime) throw new TranscriptUnavailable('no runtime for main-world fetch');
  const res = await runtime.sendMessage({ type: MAIN_WORLD_FETCH_MSG, url, init });
  if (!res || !res.ok || !res.response) {
    throw new TranscriptUnavailable(`main-world fetch failed: ${(res && res.error) || 'no response'}`);
  }
  return res.response;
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
  await awaitYtSlot();
  return rawFetch(req.url, { method: 'POST', headers, body: req.body }, viaMainWorld);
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
    if (mainWorldEnabled()) {
      req = buildRequest(videoId);
      res = await postPanel(req, authVariant, true);
    }
  }

  if (!res.ok) {
    const detail = String(res.text || '').replace(/\s+/g, ' ').slice(0, 160);
    throw new TranscriptUnavailable(`get_panel HTTP ${res.status}: ${detail}`, { status: res.status });
  }
  try {
    return JSON.parse(res.text);
  } catch (err) {
    throw new TranscriptUnavailable('get_panel returned non-JSON', { cause: err });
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
    throw new TranscriptUnavailable(`bad video id: ${videoId}`);
  }
  let json;
  try {
    json = await fetchPanel(videoId);
  } catch (err) {
    if (err instanceof TranscriptUnavailable) throw err;
    throw new TranscriptUnavailable(`transcript fetch failed: ${err && err.message}`, { cause: err });
  }
  const segments = dedupeSegments(parsePanel(json));
  if (!segments.length) throw new TranscriptUnavailable('no transcript segments in get_panel response');
  const out = { segments, text: segments.map((s) => s.text).join(' ') };
  const lang = findLanguage(json);
  if (lang) /** @type {any} */ (out).lang = lang;
  return out;
}

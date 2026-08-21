/** Extension implementation of the client runtime seam. */

import { BridgeError } from '../shared/bridge-errors.js';
import { MSG, PORT_NAME } from '../shared/messages.js';
import { DEFAULT_PREFS, PREF_KEYS, isValidPref, mergePrefs } from '../shared/pref-model.js';
import { ERR, TIMEOUTS, isRoutePath, routePath } from '../shared/protocol.js';

/** Resolved lazily so tests can install a stub after import. */
const api = () => globalThis.browser ?? globalThis.chrome;

/** Internal channel for the Firefox MAIN-world fetch fallback. */
export const MAIN_WORLD_FETCH_MSG = 'feediq:main-world-fetch';

/** Client timers must lose to the background's own per-route timeout. */
const CLIENT_GRACE_MS = 2000;
const YT_MIN_SPACING_MS = 2000;
const MAIN_WORLD_ERROR = 'MAIN_WORLD_FETCH';

/** @type {any} */
let port = null;
/** @type {Map<string, {resolve:(v:any)=>void, reject:(e:any)=>void, timer:any, generation:number}>} */
const pending = new Map();
let seq = 0;
let portGeneration = 0;
let currentGeneration = 0;

/** @param {string} route @returns {number} */
function timeoutFor(route) {
  const key = routePath(route).slice(1);
  return TIMEOUTS[key] ?? TIMEOUTS.health;
}

/** Reject in-flight requests owned by one port generation. */
function failGeneration(generation, err) {
  for (const [id, entry] of [...pending]) {
    if (entry.generation !== generation) continue;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(err);
  }
}

/** @param {number} generation @param {any} frame */
function onFrame(generation, frame) {
  if (!frame || typeof frame !== 'object') return;
  const entry = pending.get(frame.id);
  if (!entry || entry.generation !== generation) return;
  pending.delete(frame.id);
  clearTimeout(entry.timer);
  if (frame.ok) entry.resolve(frame.data);
  else entry.reject(new BridgeError(String(frame.error || 'bridge request failed'),
    { code: frame.code, status: frame.status, body: frame.body }));
}

function onDisconnect(disconnectedPort, generation) {
  // Reading lastError swallows Chrome's "unchecked runtime.lastError" noise.
  try { void api()?.runtime?.lastError; } catch { /* not available in all engines */ }
  if (port === disconnectedPort && currentGeneration === generation) port = null;
  failGeneration(generation,
    new BridgeError('bridge port disconnected', { code: ERR.INTERRUPTED }));
}

/** @returns {any} the shared port, reconnecting after a disconnect */
function ensurePort() {
  if (port) return port;
  const runtime = api()?.runtime;
  if (!runtime || typeof runtime.connect !== 'function') {
    throw new BridgeError('extension runtime unavailable', { code: ERR.UNREACHABLE });
  }
  const p = runtime.connect({ name: PORT_NAME });
  const generation = ++portGeneration;
  p.onMessage.addListener((frame) => onFrame(generation, frame));
  p.onDisconnect.addListener(() => onDisconnect(p, generation));
  port = p;
  currentGeneration = generation;
  return p;
}

/**
 * @param {string} route one of ROUTES (optionally with a query string)
 * @param {'GET'|'POST'} method
 * @param {unknown} body request body (POST) or query params (GET)
 * @param {number|undefined} timeoutMs
 * @returns {Promise<any>} the bridge's parsed JSON response
 */
function request(route, method, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!isRoutePath(routePath(route))) {
      reject(new BridgeError(`unknown route: ${route}`, { code: ERR.HTTP }));
      return;
    }
    let p;
    try { p = ensurePort(); } catch (err) { reject(err); return; }

    const id = `${++seq}-${Math.random().toString(36).slice(2, 10)}`;
    const ms = (Number.isFinite(timeoutMs) ? Number(timeoutMs) : timeoutFor(route)) + CLIENT_GRACE_MS;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new BridgeError(`bridge timeout after ${ms}ms: ${route}`, { code: ERR.TIMEOUT }));
    }, ms);
    const generation = currentGeneration;
    pending.set(id, { resolve, reject, timer, generation });

    try {
      p.postMessage({ id, route, method, body });
    } catch (err) {
      if (port === p && currentGeneration === generation) port = null;
      const failure = new BridgeError(`bridge port write failed: ${err && err.message}`,
        { code: ERR.INTERRUPTED });
      failGeneration(generation, failure);
    }
  });
}

/**
 * POST a JSON body to a bridge route.
 * @param {string} route one of ROUTES
 * @param {unknown} [body]
 * @param {{timeoutMs?:number}} [opts]
 * @returns {Promise<any>}
 */
export async function bridgePost(route, body, { timeoutMs } = {}) {
  return request(route, 'POST', body ?? {}, timeoutMs);
}

/**
 * GET a bridge route.
 * @param {string} route one of ROUTES
 * @param {{timeoutMs?:number, query?:Record<string, string|number>}} [opts]
 * @returns {Promise<any>}
 */
export async function bridgeGet(route, { timeoutMs, query } = {}) {
  return request(route, 'GET', query ?? null, timeoutMs);
}

/** Drop the shared port. In-flight calls fail INTERRUPTED. */
export function disconnectBridge() {
  const p = port;
  const generation = currentGeneration;
  port = null;
  failGeneration(generation, new BridgeError('bridge port closed', { code: ERR.INTERRUPTED }));
  try { p?.disconnect?.(); } catch { /* already gone */ }
}

/**
 * Read all prefs, merged over the defaults.
 * @returns {Promise<typeof DEFAULT_PREFS>}
 */
export async function getPrefs() {
  let stored;
  try {
    stored = await api().storage.local.get(PREF_KEYS);
  } catch {
    return { ...DEFAULT_PREFS };
  }
  return mergePrefs(stored);
}

/**
 * Write a partial pref patch. Unknown keys and type mismatches are dropped.
 * @param {Partial<typeof DEFAULT_PREFS>} patch
 * @returns {Promise<typeof DEFAULT_PREFS>}
 */
export async function setPrefs(patch) {
  const write = {};
  for (const key of PREF_KEYS) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, key) && isValidPref(key, patch[key])) {
      write[key] = patch[key];
    }
  }
  if (Object.keys(write).length > 0) await api().storage.local.set(write);
  return getPrefs();
}

/**
 * Subscribe to pref changes, filtering out non-pref storage writes.
 * @param {(prefs: typeof DEFAULT_PREFS, changedKeys: string[]) => void} cb
 * @returns {() => void}
 */
export function onPrefsChanged(cb) {
  const listener = (changes, areaName) => {
    if (areaName !== 'local') return;
    const changedKeys = PREF_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(changes, key));
    if (changedKeys.length === 0) return;
    getPrefs().then((prefs) => cb(prefs, changedKeys)).catch(() => {});
  };
  api().storage.onChanged.addListener(listener);
  return () => api().storage.onChanged.removeListener(listener);
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let ytChain = Promise.resolve();
let lastLocalYtCallAt = 0;

/** Per-tab fallback spacing when the background grant is unreachable. */
function localYtSlot() {
  const run = ytChain.then(async () => {
    const wait = lastLocalYtCallAt + YT_MIN_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastLocalYtCallAt = Date.now();
  });
  ytChain = run.then(() => {}, () => {});
  return run;
}

/** Await a global YouTube call slot from the background. */
async function awaitYtSlot() {
  const runtime = api()?.runtime;
  for (let attempt = 0; runtime && attempt < 2; attempt++) {
    try {
      const res = await runtime.sendMessage({ type: MSG.YT_SLOT });
      if (res && res.ok) return;
    } catch { /* no receiver: worker asleep or extension reloading */ }
  }
  await localYtSlot();
}

/**
 * Build-flag gate for the MAIN-world fetch fallback.
 * @returns {boolean}
 */
export function mainWorldEnabled() {
  // eslint-disable-next-line no-undef
  if (typeof FIQ_MAIN_WORLD_FETCH !== 'undefined') return !!FIQ_MAIN_WORLD_FETCH;
  return globalThis.FIQ_MAIN_WORLD_FETCH === true;
}

/**
 * Perform one serialized page-origin request to YouTube.
 * @param {string} url
 * @param {{method:string, headers:Record<string,string>, body:string}} init
 * @param {{mainWorld?:boolean, timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean, status:number, text:string}>}
 */
export async function youtubeRequest(url, init, {
  mainWorld = false,
  timeoutMs = TIMEOUTS.transcript,
} = {}) {
  await awaitYtSlot();
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(Number(timeoutMs), TIMEOUTS.transcript)
    : TIMEOUTS.transcript;
  if (mainWorld) {
    const runtime = api()?.runtime;
    if (!runtime) throw mainWorldError('no runtime for main-world fetch');
    const res = await runtime.sendMessage({ type: MAIN_WORLD_FETCH_MSG, url, init, timeoutMs: ms });
    if (res && res.code === ERR.TIMEOUT) throw youtubeTimeoutError(ms);
    if (!res || !res.ok || !res.response) {
      throw mainWorldError(`main-world fetch failed: ${(res && res.error) || 'no response'}`);
    }
    return res.response;
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      credentials: 'include',
    });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } catch (error) {
    if (timedOut) throw youtubeTimeoutError(ms);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** @param {number} timeoutMs @returns {Error & {code:string, timeoutMs:number}} */
function youtubeTimeoutError(timeoutMs) {
  const error = /** @type {Error & {code:string, timeoutMs:number}} */ (
    new Error(`YouTube request timed out after ${timeoutMs}ms`));
  error.name = 'YouTubeRequestTimeout';
  error.code = ERR.TIMEOUT;
  error.timeoutMs = timeoutMs;
  return error;
}

/** @param {string} message @returns {Error & {code:string}} */
function mainWorldError(message) {
  const error = /** @type {Error & {code:string}} */ (new Error(message));
  error.code = MAIN_WORLD_ERROR;
  return error;
}

/** Open the extension's options page. @returns {unknown} */
export function openSettings() {
  const runtime = api()?.runtime;
  if (runtime && typeof runtime.openOptionsPage === 'function') return runtime.openOptionsPage();
  return window.open(runtime.getURL('options/options.html'), '_blank');
}

/**
 * Copy text with the async clipboard API and a removed-in-finally fallback.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the execCommand path */ }
  const area = document.createElement('textarea');
  try {
    area.value = text;
    area.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/**
 * Report a client-surface failure without changing its control flow.
 * @param {unknown} error
 * @param {string} [context]
 */
export function reportClientError(error, context = 'client') {
  console.error(`[FeedIQ] ${context}`, error);
}

/** Installed by each extension entry before its surface starts. */
export const extensionRuntime = Object.freeze({
  bridgeGet,
  bridgePost,
  getPrefs,
  setPrefs,
  onPrefsChanged,
  youtubeRequest,
  openSettings,
  copyText,
  reportClientError,
  capabilities: Object.freeze({
    /** @returns {boolean} */
    get mainWorldFetch() { return mainWorldEnabled(); },
  }),
});

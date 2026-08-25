/** Safari-userscript implementation of the client runtime seam. */

import { BridgeError } from '../shared/bridge-errors.js';
import { DEFAULT_PREFS, PREF_KEYS, isValidPref, mergePrefs } from '../shared/pref-model.js';
import { ERR, TIMEOUTS, isRoutePath, routePath } from '../shared/protocol.js';

/**
 * The userscript manager's GM object.
 *
 * Safari's Userscripts app runs the script inside a wrapper where `GM` is a
 * SCOPED identifier, not a property of the global object — reading
 * the global object there returns undefined and makes a healthy manager
 * look like one that grants nothing. A bare `typeof` check is safe on an
 * undeclared identifier, so this resolves the scoped binding first and falls
 * back to the global for managers (and test shims) that expose it there.
 * @returns {any} the GM object, or undefined when there is none
 */
function gm() {
  if (typeof GM !== 'undefined' && GM) return GM;
  return /** @type {any} */ (globalThis).GM;
}

const PREFS_STORAGE_KEY = 'feediq:prefs:v1';
const TOKEN_STORAGE_KEY = 'feediq:bridge-token:v1';
const YOUTUBE_STAMP_KEY = 'feediq:last-youtube-call:v1';
const YOUTUBE_LOCK = 'feediq:youtube-network:v1';
const PREFS_LOCK = 'feediq:preferences:v1';
const YOUTUBE_SPACING_MS = 2000;

/** @type {{openSettings?:()=>unknown, reportError?:(message:string)=>void}} */
let surface = {};
/** @type {Set<(prefs:typeof DEFAULT_PREFS, changedKeys:string[])=>void>} */
const prefListeners = new Set();
/** @type {BroadcastChannel|null} */
let prefChannel = null;
let lockNoticeShown = false;

/**
 * Verify the userscript manager contract before any feature starts.
 * @returns {string[]} missing API names
 */
export function missingUserscriptApis() {
  const required = ['xmlHttpRequest', 'getValue', 'setValue', 'addStyle'];
  const api = gm();
  return required.filter((name) => !api || typeof api[name] !== 'function');
}

/**
 * Let the in-page shell provide the settings modal and persistent error area.
 * @param {{openSettings?:()=>unknown, reportError?:(message:string)=>void}} handlers
 */
export function setUserscriptSurface(handlers) {
  surface = handlers && typeof handlers === 'object' ? handlers : {};
}

/**
 * Inject already-built CSS at AUTHOR origin.
 *
 * Safari's Userscripts app applies `GM.addStyle` as a user stylesheet, and a
 * user-origin rule loses to any author rule that touches the same property —
 * YouTube's global reset (`div, span, … { background: transparent; border: 0 }`)
 * therefore blanked every chip, tooltip and popover and stripped every border
 * and shadow, whatever the selector's specificity. A real <style> element is
 * author origin, like the CSS the extension manifests inject. `GM.addStyle`
 * stays as the fallback for a page that refuses the element (no `.sheet`
 * after insertion) or a manager without a document.
 * @param {string} css
 * @returns {Promise<unknown>}
 */
export function addUserscriptStyle(css) {
  const doc = globalThis.document;
  const parent = doc && (doc.head || doc.documentElement);
  if (parent && typeof doc.createElement === 'function') {
    let style = null;
    try {
      style = doc.createElement('style');
      style.setAttribute('data-fiq-userscript-style', '1');
      style.textContent = css;
      parent.appendChild(style);
      if (style.sheet) return Promise.resolve(style);
    } catch { /* fall through to the manager */ }
    try { style?.remove(); } catch { /* already detached */ }
  }
  return Promise.resolve(gm().addStyle(css));
}

/** @param {string} route @returns {number} */
function timeoutFor(route) {
  return TIMEOUTS[routePath(route).slice(1)] ?? TIMEOUTS.health;
}

/** @param {unknown} value @returns {unknown} */
function parseBody(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch { return String(value); }
}

/**
 * Execute one closed-enum bridge request. The injected transport has the same
 * callback-shaped input as the userscript manager API, so tests exercise the
 * URL, headers, timeout and error mapping without granting network access.
 * @param {string} route
 * @param {'GET'|'POST'} method
 * @param {unknown} body
 * @param {{timeoutMs?:number, query?:Record<string,string|number>, signal?:AbortSignal}} [opts]
 * @returns {Promise<any>}
 */
export async function bridgeRequest(route, method, body, opts = {}) {
  const path = routePath(route);
  if (route !== path || !isRoutePath(path)) {
    throw new BridgeError(`unknown route: ${route}`, { code: ERR.HTTP });
  }

  const prefs = await getPrefs();
  const port = prefs.bridgePort;
  const url = new URL(route, 'http://127.0.0.1:' + port);
  if (method === 'GET') {
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      url.searchParams.set(key, String(value));
    }
  }
  const timeout = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : timeoutFor(route);
  const headers = { 'X-FeedIQ-Token': prefs.bridgeToken };
  if (method === 'POST') headers['Content-Type'] = 'application/json';

  return new Promise((resolve, reject) => {
    let settled = false;
    let handle;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener?.('abort', abort);
      fn(value);
    };
    const fail = (message, info) => finish(reject, new BridgeError(message, info));
    const onload = (response = {}) => {
      const status = Number(response.status) || 0;
      const parsed = parseBody(response.response ?? response.responseText);
      if (status === 0) {
        fail('bridge is unreachable', { code: ERR.UNREACHABLE });
      } else if (status < 200 || status >= 300) {
        const message = parsed && typeof parsed === 'object' && 'error' in parsed
          ? String(parsed.error) : `bridge HTTP ${status}`;
        fail(message, { code: ERR.HTTP, status, body: parsed });
      } else {
        finish(resolve, parsed);
      }
    };
    const onerror = () => fail('bridge is unreachable', { code: ERR.UNREACHABLE });
    const ontimeout = () => fail(`bridge timeout after ${timeout}ms: ${route}`, { code: ERR.TIMEOUT });
    const onabort = () => fail('bridge request interrupted', { code: ERR.INTERRUPTED });
    const abort = () => {
      try { handle?.abort?.(); } catch { /* transport already stopped */ }
      onabort();
    };
    if (opts.signal?.aborted) { abort(); return; }
    opts.signal?.addEventListener?.('abort', abort, { once: true });

    const details = {
      method,
      url: url.href,
      headers,
      timeout,
      responseType: 'json',
      onload,
      onerror,
      ontimeout,
      onabort,
    };
    if (method === 'POST') details.data = JSON.stringify(body ?? {});
    try {
      const transport = typeof globalThis.__fiqTransport === 'function'
        ? globalThis.__fiqTransport : gm().xmlHttpRequest.bind(gm());
      handle = transport(details);
      if (handle && typeof handle.then === 'function') {
        handle.then(onload, onerror);
      } else if (handle && Number.isFinite(Number(handle.status))) {
        queueMicrotask(() => onload(handle));
      }
    } catch (error) {
      fail(`bridge transport failed: ${error && error.message}`, { code: ERR.UNREACHABLE });
    }
  });
}

/** @param {string} route @param {unknown} [body] @param {{timeoutMs?:number,signal?:AbortSignal}} [opts] */
export function bridgePost(route, body, opts) {
  return bridgeRequest(route, 'POST', body ?? {}, opts);
}

/** @param {string} route @param {{timeoutMs?:number,query?:Record<string,string|number>,signal?:AbortSignal}} [opts] */
export function bridgeGet(route, opts) {
  return bridgeRequest(route, 'GET', null, opts);
}

/** Read validated prefs, with the pairing token isolated from the main record. */
export async function getPrefs() {
  let stored = {};
  let token = '';
  try {
    stored = await gm().getValue(PREFS_STORAGE_KEY, {});
    token = await gm().getValue(TOKEN_STORAGE_KEY, '');
  } catch {
    return { ...DEFAULT_PREFS };
  }
  return mergePrefs({ ...(stored && typeof stored === 'object' ? stored : {}), bridgeToken: token });
}

/** @returns {BroadcastChannel|null} */
function getPrefChannel() {
  if (prefChannel || typeof globalThis.BroadcastChannel !== 'function') return prefChannel;
  prefChannel = new BroadcastChannel(PREFS_STORAGE_KEY);
  prefChannel.unref?.();
  prefChannel.addEventListener('message', (event) => {
    const keys = Array.isArray(event.data)
      ? event.data.filter((key) => key !== 'bridgeToken' && PREF_KEYS.includes(key)) : [];
    if (!keys.length) return;
    notifyPrefListeners(keys);
  });
  return prefChannel;
}

/** @param {string[]} keys */
function notifyPrefListeners(keys) {
  getPrefs().then((prefs) => {
    for (const listener of prefListeners) listener(prefs, [...keys]);
  }).catch(() => {});
}

/** Write only whitelisted, correctly typed prefs. */
export async function setPrefs(patch) {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.request !== 'function') {
    throw new Error('Web Locks are unavailable; FeedIQ cannot safely update preferences across tabs.');
  }
  return locks.request(PREFS_LOCK, async () => {
    const current = await getPrefs();
    const changed = [];
    const next = { ...current };
    for (const key of PREF_KEYS) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key) && isValidPref(key, patch[key])) {
        if (next[key] !== patch[key]) changed.push(key);
        next[key] = patch[key];
      }
    }
    const publicPrefs = {};
    for (const key of PREF_KEYS) {
      if (key !== 'bridgeToken') publicPrefs[key] = next[key];
    }
    if (changed.some((key) => key !== 'bridgeToken')) {
      await gm().setValue(PREFS_STORAGE_KEY, publicPrefs);
    }
    if (changed.includes('bridgeToken')) await gm().setValue(TOKEN_STORAGE_KEY, next.bridgeToken);

    const publicChanged = changed.filter((key) => key !== 'bridgeToken');
    if (publicChanged.length) {
      notifyPrefListeners(publicChanged);
      getPrefChannel()?.postMessage(publicChanged);
    }
    return getPrefs();
  });
}

/** Subscribe to cross-tab preference changes. */
export function onPrefsChanged(cb) {
  prefListeners.add(cb);
  getPrefChannel();
  return () => prefListeners.delete(cb);
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Perform one page-origin YouTube request after taking the global start slot.
 * The fetch promise is deliberately not returned from the lock callback: the
 * lock protects call starts, not response downloads or body parsing.
 * @param {string} url
 * @param {object} init
 * @param {{timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean,status:number,text:string}>}
 */
export async function youtubeRequest(url, init, { timeoutMs = TIMEOUTS.transcript } = {}) {
  const nav = globalThis.navigator;
  if (!nav?.locks || typeof nav.locks.request !== 'function') {
    const error = new Error('Web Locks are unavailable; automatic grading is paused to protect YouTube.');
    if (!lockNoticeShown) {
      lockNoticeShown = true;
      reportClientError(error, 'YouTube network safety');
    }
    throw error;
  }
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(Number(timeoutMs), TIMEOUTS.transcript)
    : TIMEOUTS.transcript;
  /** @type {Promise<Response>|null} */
  let responsePromise = null;
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  try {
    await nav.locks.request(YOUTUBE_LOCK, async () => {
      let previous = Number(await gm().getValue(YOUTUBE_STAMP_KEY, 0));
      const now = Date.now();
      if (!Number.isFinite(previous) || previous < 0 || previous > now) previous = 0;
      const wait = previous + YOUTUBE_SPACING_MS - now;
      if (wait > 0) await sleep(wait);
      await gm().setValue(YOUTUBE_STAMP_KEY, Date.now());
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, ms);
      responsePromise = fetch(url, { ...init, signal: controller.signal, credentials: 'include' });
    });
    const response = await responsePromise;
    return { ok: response.ok, status: response.status, text: await response.text() };
  } catch (error) {
    if (timedOut) throw youtubeTimeoutError(ms);
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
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

/** Open the in-page settings modal. */
export function openSettings() {
  return surface.openSettings?.();
}

/** Copy text with the clipboard API and a removed-in-finally fallback. */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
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

/** Surface an error persistently on the settings gear and inside the modal. */
export function reportClientError(error, context = 'client') {
  console.error(`[FeedIQ] ${context}`, error);
  const detail = String((error && error.message) || error || 'Unknown error');
  surface.reportError?.(`${context}: ${detail}`);
}

/** Runtime object installed by the userscript entry. */
export const userscriptRuntime = Object.freeze({
  bridgeGet,
  bridgePost,
  getPrefs,
  setPrefs,
  onPrefsChanged,
  youtubeRequest,
  openSettings,
  copyText,
  reportClientError,
  capabilities: Object.freeze({ mainWorldFetch: false }),
});

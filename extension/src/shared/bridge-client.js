/**
 * Bridge transport used by content scripts, options and popup.
 *
 * Content scripts never fetch the bridge themselves (Invariant 5): every call
 * travels over a long-lived runtime Port to the background, which owns the
 * closed ROUTES enum, the pairing token and the sender privilege split.
 *
 * Port messages keep the Chrome service worker / Firefox event page alive.
 * A disconnect mid-request is NOT a hard error: it surfaces as
 * ERR.INTERRUPTED and callers re-poll POST /grades (cheap, cache-only).
 */

import { TIMEOUTS } from './constants.js';
import { ERR, PORT_NAME, ROUTES } from './messages.js';

/** Resolved lazily so tests can install a stubbed runtime after import. */
const api = () => globalThis.browser ?? globalThis.chrome;

const ROUTE_PATHS = new Set(Object.values(ROUTES));

/** Client timers must lose to the background's own per-route timeout. */
const CLIENT_GRACE_MS = 2000;

/** @type {any} */
let port = null;
/** @type {Map<string, {resolve:(v:any)=>void, reject:(e:any)=>void, timer:any}>} */
const pending = new Map();
let seq = 0;

/** Error thrown by every bridge call. `.code` is one of ERR.*. */
export class BridgeError extends Error {
  /**
   * @param {string} message
   * @param {{code?:string, status?:number, body?:unknown}} [info]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = 'BridgeError';
    /** @type {string} */
    this.code = info.code || ERR.UNREACHABLE;
    if (info.status !== undefined) /** @type {number|undefined} */ (this.status = info.status);
    if (info.body !== undefined) /** @type {unknown} */ (this.body = info.body);
  }
}

/**
 * Is this a failure waiting cannot fix? The bridge ANSWERED, and answered 4xx:
 * an unpaired bridge 401s every call, and backing off forever would leave the
 * whole UI in a spinner that never explains itself. 5xx, timeouts, an
 * unreachable bridge and a dead port are all transient and DO get retried.
 * @param {unknown} err a BridgeError
 * @returns {boolean}
 */
export function isPermanentBridgeError(err) {
  const e = /** @type {any} */ (err);
  if (!e || e.code !== ERR.HTTP) return false;
  const status = Number(e.status);
  // No status means the frame never left us (closed-enum rejection, bad
  // sender): equally permanent.
  if (!Number.isFinite(status)) return true;
  return status >= 400 && status < 500 && status !== 429;
}

/**
 * Copy a viewer can act on. Pairing is the failure every first run hits, so it
 * says what to do instead of "bridge HTTP 401".
 * @param {unknown} err a BridgeError
 * @returns {string}
 */
export function bridgeErrorText(err) {
  const e = /** @type {any} */ (err);
  const status = Number(e && e.status);
  if (e && e.code === ERR.HTTP && (status === 401 || status === 403)) {
    return 'bridge not paired (paste the pairing token in FeedIQ options)';
  }
  return String((e && e.message) || 'bridge error');
}

/** @param {string} route @returns {string} path without query string */
function routePath(route) {
  return String(route).split('?')[0];
}

/** @param {string} route @returns {number} */
function timeoutFor(route) {
  const key = routePath(route).slice(1);
  return TIMEOUTS[key] ?? TIMEOUTS.health;
}

/** Reject every in-flight request; used on disconnect. @param {BridgeError} err */
function failAll(err) {
  for (const [id, entry] of [...pending]) {
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(err);
  }
}

/** @param {any} frame */
function onFrame(frame) {
  if (!frame || typeof frame !== 'object') return;
  const entry = pending.get(frame.id);
  if (!entry) return;
  pending.delete(frame.id);
  clearTimeout(entry.timer);
  if (frame.ok) entry.resolve(frame.data);
  else entry.reject(new BridgeError(String(frame.error || 'bridge request failed'),
    { code: frame.code, status: frame.status, body: frame.body }));
}

function onDisconnect() {
  // Reading lastError swallows Chrome's "unchecked runtime.lastError" noise.
  try { void api()?.runtime?.lastError; } catch { /* not available in all engines */ }
  port = null;
  failAll(new BridgeError('bridge port disconnected', { code: ERR.INTERRUPTED }));
}

/** @returns {any} the shared port, reconnecting after a disconnect */
function ensurePort() {
  if (port) return port;
  const runtime = api()?.runtime;
  if (!runtime || typeof runtime.connect !== 'function') {
    throw new BridgeError('extension runtime unavailable', { code: ERR.UNREACHABLE });
  }
  const p = runtime.connect({ name: PORT_NAME });
  p.onMessage.addListener(onFrame);
  p.onDisconnect.addListener(onDisconnect);
  port = p;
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
    if (!ROUTE_PATHS.has(routePath(route))) {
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
    pending.set(id, { resolve, reject, timer });

    try {
      p.postMessage({ id, route, method, body });
    } catch (err) {
      pending.delete(id);
      clearTimeout(timer);
      port = null;
      reject(new BridgeError(`bridge port write failed: ${err && err.message}`,
        { code: ERR.INTERRUPTED }));
    }
  });
}

/**
 * POST a JSON body to a bridge route.
 * @param {string} route one of ROUTES
 * @param {unknown} [body]
 * @param {{timeoutMs?:number}} [opts] overrides the per-route TIMEOUTS entry
 * @returns {Promise<any>}
 */
export async function bridgePost(route, body, { timeoutMs } = {}) {
  return request(route, 'POST', body ?? {}, timeoutMs);
}

/**
 * GET a bridge route. Query parameters may be appended to `route` directly
 * (e.g. `/transcript?v=<id>`) or passed as `query` — the background builds the
 * URL with `new URL(route, base)` and never by string concatenation.
 * @param {string} route one of ROUTES
 * @param {{timeoutMs?:number, query?:Record<string, string|number>}} [opts]
 * @returns {Promise<any>}
 */
export async function bridgeGet(route, { timeoutMs, query } = {}) {
  return request(route, 'GET', query ?? null, timeoutMs);
}

/** Drop the shared port (tests / teardown). In-flight calls fail INTERRUPTED. */
export function disconnectBridge() {
  const p = port;
  port = null;
  failAll(new BridgeError('bridge port closed', { code: ERR.INTERRUPTED }));
  try { p?.disconnect?.(); } catch { /* already gone */ }
}

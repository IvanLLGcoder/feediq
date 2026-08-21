/**
 * Background (Chrome service worker / Firefox event page).
 *
 * It is the ONLY place that talks HTTP to the local bridge (Invariant 5) and
 * the only place that holds the pairing token. Callers reach it over a
 * long-lived Port; every frame is validated against the closed ROUTES enum
 * and against the sender's privilege before any I/O happens.
 *
 * Chrome kills a service worker whose fetch takes >30 s, so a keepalive
 * ticker pings an extension API every 20 s while any request is in flight.
 * Listeners are registered synchronously at load so a restarted worker
 * re-attaches them (re-entrant: registration is idempotent).
 */

import { MAIN_WORLD_FETCH_MSG, mainWorldEnabled } from '../runtime/extension-runtime.js';
import { DEFAULT_BRIDGE_PORT } from '../shared/constants.js';
import { MSG, PORT_NAME } from '../shared/messages.js';
import { ERR, ROUTES, TIMEOUTS, isRoutePath } from '../shared/protocol.js';

/** Resolved lazily so tests can install a stubbed runtime after import. */
const api = () => globalThis.browser ?? globalThis.chrome;

/** Routes a content script may use. SETTINGS/HEALTH are extension-page only. */
const CONTENT_ROUTES = new Set([
  ROUTES.GRADES, ROUTES.GRADE, ROUTES.RATE,
  ROUTES.INTEREST, ROUTES.FACTCHECK, ROUTES.TRANSCRIPT,
]);

const KEEPALIVE_MS = 20000;
const YT_SPACING_MS = 2000;
const MAX_QUERY_PARAMS = 8;
const MAIN_WORLD_URL_RE = /^https:\/\/(?:www|m|music)\.youtube\.com\//;

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// -------------------------------------------------------------- keepalive ---

let inFlight = 0;
/** @type {any} */
let keepaliveTimer = null;

function beginInFlight() {
  inFlight++;
  if (keepaliveTimer !== null) return;
  keepaliveTimer = setInterval(() => {
    // Any extension API call resets the worker's idle timer.
    try { api()?.runtime?.getPlatformInfo?.(); } catch { /* worker going away */ }
  }, KEEPALIVE_MS);
}

function endInFlight() {
  inFlight = Math.max(0, inFlight - 1);
  if (inFlight === 0 && keepaliveTimer !== null) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
}

// ------------------------------------------------------------ bridge calls ---

/**
 * Bridge port + pairing token from storage.local. Read per request so an
 * options-page change takes effect without a worker restart.
 * @returns {Promise<{port:number, token:string}>}
 */
async function readBridgeConfig() {
  let got = {};
  try { got = (await api()?.storage?.local?.get(['bridgePort', 'bridgeToken'])) || {}; } catch { /* defaults */ }
  const p = Number(got.bridgePort);
  return {
    port: Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_BRIDGE_PORT,
    token: typeof got.bridgeToken === 'string' ? got.bridgeToken : '',
  };
}

/**
 * Validate a frame's route and the sender's right to use it.
 * @param {unknown} route
 * @param {any} sender
 * @returns {{ok:true, path:string} | {ok:false, error:string}}
 */
function checkRoute(route, sender) {
  const raw = typeof route === 'string' ? route : '';
  // EXACT membership of the closed enum, not "starts with a member": the
  // validated value is what builds the URL, so there is nothing left for a
  // query string or a fragment to smuggle past the check.
  const path = raw;
  if (!isRoutePath(path)) return { ok: false, error: `route not allowed: ${raw}` };

  // The options page runs inside a real tab (options_ui.open_in_tab), so
  // tab presence cannot be the discriminator. The sender URL is: the browser
  // sets it, content scripts report the page's https:// URL, and only the
  // extension's own pages report a moz/chrome-extension://<own-id>/ URL.
  if (isExtensionPageSender(sender)) return { ok: true, path };
  if (sender && sender.tab) {
    if (!CONTENT_ROUTES.has(path)) return { ok: false, error: `route not permitted for content scripts: ${path}` };
    return { ok: true, path };
  }
  return { ok: false, error: 'sender not permitted' };
}

/**
 * True only for the extension's own options/popup pages.
 * @param {any} sender
 */
function isExtensionPageSender(sender) {
  const url = String((sender && sender.url) || '');
  if (!url) return false;
  const runtime = api()?.runtime;
  if (!runtime || typeof runtime.getURL !== 'function') return false;
  for (const dir of ['options/', 'popup/']) {
    let base;
    try { base = runtime.getURL(dir); } catch { continue; }
    if (base && url.startsWith(base)) return true;
  }
  return false;
}

/**
 * Perform one bridge HTTP request.
 * @param {string} path validated route path
 * @param {{route:string, method?:string, body?:unknown}} frame
 * @param {{controllers:Set<AbortController>}} state
 * @returns {Promise<{status:number, data:any}>}
 */
async function doRequest(path, frame, state) {
  const { port, token } = await readBridgeConfig();
  // Built from the VALIDATED enum member, never from the caller's string, and
  // never by concatenation. Query parameters are added below, through
  // searchParams, so they cannot influence the path.
  const url = new URL(path, `http://127.0.0.1:${port}`);
  const method = frame.method === 'GET' ? 'GET' : 'POST';

  if (method === 'GET' && frame.body && typeof frame.body === 'object') {
    let n = 0;
    for (const [k, v] of Object.entries(frame.body)) {
      if (++n > MAX_QUERY_PARAMS) break;
      if (v === undefined || v === null) continue;
      url.searchParams.set(String(k), String(v));
    }
  }

  const headers = { 'Content-Type': 'application/json' };
  // Local-bridge authenticator (pairing token), not an API key.
  if (token) headers['X-FeedIQ-Token'] = token;

  const controller = new AbortController();
  state.controllers.add(controller);
  const timeoutMs = TIMEOUTS[path.slice(1)] ?? TIMEOUTS.health;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  // The ticker must cover the body read too, not just the response headers.
  beginInFlight();

  try {
    let res;
    try {
      res = await fetch(url.toString(), {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(frame.body ?? {}) : undefined,
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'omit',
      });
    } catch (err) {
      throw bridgeFailure(timedOut
        ? { code: ERR.TIMEOUT, message: `bridge timeout after ${timeoutMs}ms: ${path}` }
        : { code: ERR.UNREACHABLE, message: `bridge unreachable: ${(err && err.message) || err}` });
    }

    const text = await res.text().catch(() => '');
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!res.ok) {
      const err = bridgeFailure({ code: ERR.HTTP, message: `bridge HTTP ${res.status}` });
      err.status = res.status;
      err.body = data;
      throw err;
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
    state.controllers.delete(controller);
    endInFlight();
  }
}

/** @param {{code:string, message:string}} info */
function bridgeFailure({ code, message }) {
  const err = /** @type {any} */ (new Error(message));
  err.code = code;
  return err;
}

// -------------------------------------------------------------------- port ---

/**
 * Attach handlers to a runtime Port. Exported for the contract tests, which
 * drive the real handler through a stubbed runtime.
 * @param {any} port
 */
export function handlePort(port) {
  if (!port || port.name !== PORT_NAME) return;
  const state = { alive: true, controllers: new Set() };

  port.onMessage.addListener((frame) => { void onPortFrame(port, state, frame); });
  port.onDisconnect.addListener(() => {
    state.alive = false;
    // Nobody is left to receive the reply: stop paying for the request.
    for (const c of state.controllers) { try { c.abort(); } catch { /* already settled */ } }
    state.controllers.clear();
  });
}

/**
 * @param {any} port
 * @param {{alive:boolean, controllers:Set<AbortController>}} state
 * @param {any} frame
 */
async function onPortFrame(port, state, frame) {
  if (!frame || typeof frame !== 'object' || frame.id === undefined) return;
  const reply = (msg) => {
    if (!state.alive) return;
    try { port.postMessage({ id: frame.id, ...msg }); } catch { /* disconnected mid-reply */ }
  };

  const check = checkRoute(frame.route, port.sender);
  if (!check.ok) { reply({ ok: false, code: ERR.HTTP, error: check.error }); return; }

  try {
    const { status, data } = await doRequest(check.path, frame, state);
    reply({ ok: true, status, data });
  } catch (err) {
    reply({
      ok: false,
      code: (err && err.code) || ERR.UNREACHABLE,
      status: err && err.status,
      error: String((err && err.message) || err),
      body: err && err.body,
    });
  }
}

// ---------------------------------------------------------------- yt slot ---

let slotChain = Promise.resolve();

/**
 * Grant the next global YouTube call slot: grants are serialized ≥2 s apart
 * across every tab, and `lastYtCallAt` is persisted so a worker restart does
 * not reset the spacing (Invariant 1).
 * @returns {Promise<number>} the granted timestamp
 */
export function grantYtSlot() {
  const run = slotChain.then(async () => {
    const store = api()?.storage?.local;
    let last = 0;
    if (store) {
      try { last = Number((await store.get('lastYtCallAt'))?.lastYtCallAt) || 0; } catch { last = 0; }
    }
    const now = Date.now();
    if (last > now) last = 0; // clock moved backwards; do not stall forever
    const wait = last + YT_SPACING_MS - now;
    if (wait > 0) await sleep(wait);
    const at = Date.now();
    if (store) { try { await store.set({ lastYtCallAt: at }); } catch { /* best effort */ } }
    return at;
  });
  slotChain = run.then(() => {}, () => {});
  return run;
}

// ------------------------------------------------- main-world fetch (flag) ---

/**
 * Firefox fallback for a same-origin fetch that 401/403s after the dual-auth
 * retry: run the fetch in the page's MAIN world. Off unless the content
 * script was built with FIQ_MAIN_WORLD_FETCH.
 * @param {any} msg
 * @param {any} sender
 */
async function mainWorldFetch(msg, sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  if (typeof tabId !== 'number') return { ok: false, error: 'main-world fetch requires a tab sender' };
  const scripting = api()?.scripting;
  if (!scripting || typeof scripting.executeScript !== 'function') {
    return { ok: false, error: 'scripting API unavailable' };
  }
  const url = String((msg && msg.url) || '');
  if (!MAIN_WORLD_URL_RE.test(url)) return { ok: false, error: 'main-world fetch: url not allowed' };

  const src = (msg && msg.init) || {};
  const timeoutMs = Number.isFinite(msg && msg.timeoutMs) && msg.timeoutMs > 0
    ? Math.min(Number(msg.timeoutMs), TIMEOUTS.transcript)
    : TIMEOUTS.transcript;
  const init = {
    method: src.method === 'GET' ? 'GET' : 'POST',
    headers: {},
    body: typeof src.body === 'string' ? src.body : '',
  };
  if (src.headers && typeof src.headers === 'object') {
    for (const [k, v] of Object.entries(src.headers)) {
      if (typeof v === 'string') init.headers[String(k)] = v;
    }
  }

  const target = { tabId };
  if (typeof sender.frameId === 'number' && sender.frameId > 0) target.frameIds = [sender.frameId];

  try {
    const results = await scripting.executeScript({
      target,
      world: 'MAIN',
      args: [url, init, timeoutMs],
      func: async (u, i, deadlineMs) => {
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, deadlineMs);
        try {
          const r = await fetch(u, {
            method: i.method, headers: i.headers,
            body: i.method === 'POST' ? i.body : undefined,
            credentials: 'include',
            signal: controller.signal,
          });
          return { ok: r.ok, status: r.status, text: await r.text() };
        } catch (error) {
          if (timedOut) return { timeout: true };
          throw error;
        } finally {
          clearTimeout(timer);
        }
      },
    });
    const response = results && results[0] && results[0].result;
    if (!response) return { ok: false, error: 'main-world fetch returned nothing' };
    if (response.timeout) {
      return { ok: false, code: ERR.TIMEOUT, error: `YouTube request timed out after ${timeoutMs}ms` };
    }
    return { ok: true, response };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// ----------------------------------------------------------------- message ---

/**
 * One-shot message handler. Exported for the contract tests.
 * @param {any} msg
 * @param {any} sender
 * @returns {Promise<any>}
 */
export async function handleMessage(msg, sender) {
  const type = typeof msg === 'string' ? msg : (msg && msg.type);
  switch (type) {
    case MSG.BG_PING:
      return { ok: true };
    case MSG.YT_SLOT:
      return { ok: true, at: await grantYtSlot() };
    case MAIN_WORLD_FETCH_MSG:
      // Gated on the SAME build constant as the caller: a capability that is
      // documented as off by default must not be reachable in a default build.
      if (!mainWorldEnabled()) return { ok: false, error: 'main-world fetch disabled' };
      return mainWorldFetch(msg, sender);
    default:
      return { ok: false, error: `unknown message: ${String(type)}` };
  }
}

// ------------------------------------------------------------- registration ---

let registered = false;

/**
 * Register runtime listeners. Idempotent, so a re-imported/restarted worker
 * cannot double-attach. Returns false when no extension API is present (the
 * contract tests call it again after installing their stub).
 * @returns {boolean}
 */
export function registerListeners() {
  if (registered) return true;
  const runtime = api()?.runtime;
  if (!runtime || !runtime.onConnect || !runtime.onMessage) return false;

  runtime.onConnect.addListener(handlePort);
  runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // Cross-browser idiom: return true synchronously, respond later. Never
    // return a promise — Chrome ignores it.
    handleMessage(msg, sender).then(
      sendResponse,
      (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }),
    );
    return true;
  });
  registered = true;
  return true;
}

registerListeners();

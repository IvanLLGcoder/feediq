import { ERR } from '../shared/protocol.js';

export const OFFLINE_FAILURE_LIMIT = 3;
export const OFFLINE_RETRY_MS = 30000;

/**
 * Install the single page-level bridge notice, reusing an existing one if a
 * stale content-script instance left it behind.
 * @param {Document} doc
 * @param {() => unknown} openSettings
 * @returns {Element}
 */
export function showBridgeOfflineNotice(doc, openSettings) {
  const existing = doc.querySelector('.fiq-offline-notice');
  if (existing) return existing;
  const notice = doc.createElement('div');
  notice.className = 'fiq-offline-notice';
  notice.setAttribute('role', 'status');
  const text = doc.createElement('span');
  text.textContent = 'FeedIQ bridge is not running. Start it, then FeedIQ will reconnect automatically.';
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'fiq-btn';
  button.textContent = 'Open settings';
  button.addEventListener('click', () => openSettings());
  notice.append(text, button);
  (doc.body || doc.documentElement).appendChild(notice);
  return notice;
}

/** @param {Document} doc */
export function hideBridgeOfflineNotice(doc) {
  doc.querySelector('.fiq-offline-notice')?.remove();
}

/**
 * Shared UNREACHABLE circuit. Per-tile retry timers stop once it opens; one
 * central probe owns recovery until the bridge answers again.
 * @param {{failureLimit?:number, retryMs?:number, retry:() => Promise<any>,
 *   onOpen?:() => void, onRecover?:() => void, show?:() => void, hide?:() => void,
 *   setTimer?:(fn:() => void, ms:number) => any, clearTimer?:(id:any) => void}} deps
 */
export function createBridgeOfflineCircuit(deps) {
  const failureLimit = deps.failureLimit || OFFLINE_FAILURE_LIMIT;
  const retryMs = deps.retryMs || OFFLINE_RETRY_MS;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  let failures = 0;
  let open = false;
  let timer = null;

  const schedule = () => {
    if (!open || timer !== null) return;
    timer = setTimer(() => {
      timer = null;
      Promise.resolve().then(deps.retry).then(recordSuccess, recordFailure);
    }, retryMs);
  };

  const recordSuccess = () => {
    failures = 0;
    if (!open) return;
    open = false;
    if (timer !== null) clearTimer(timer);
    timer = null;
    deps.hide?.();
    deps.onRecover?.();
  };

  const recordFailure = (error) => {
    if (!error || error.code !== ERR.UNREACHABLE) {
      failures = 0;
      return false;
    }
    failures += 1;
    if (!open && failures >= failureLimit) {
      open = true;
      deps.show?.();
      deps.onOpen?.();
    }
    schedule();
    return open;
  };

  const reset = () => {
    failures = 0;
    open = false;
    if (timer !== null) clearTimer(timer);
    timer = null;
    deps.hide?.();
  };

  return {
    isOpen: () => open,
    failureCount: () => failures,
    recordFailure,
    recordSuccess,
    reset,
  };
}

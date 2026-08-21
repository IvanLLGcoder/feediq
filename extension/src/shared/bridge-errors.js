import { ERR } from './protocol.js';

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

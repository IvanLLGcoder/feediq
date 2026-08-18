/**
 * Messaging contract (pinned by SPEC.md § "Messaging contract" — values are
 * exact). ROUTES is a CLOSED enum: the background rejects any frame whose
 * route is not one of these values before performing any I/O.
 */

/** Bridge HTTP routes. Values double as the timeout keys in TIMEOUTS. */
export const ROUTES = { GRADES:'/grades', GRADE:'/grade', RATE:'/rate',
  INTEREST:'/interest', FACTCHECK:'/factcheck', TRANSCRIPT:'/transcript',
  SETTINGS:'/settings', HEALTH:'/health' };

/** Name of the long-lived runtime Port used for every bridge call. */
export const PORT_NAME = 'feediq-bridge';

/** One-shot runtime.sendMessage types. */
export const MSG = { BG_PING:'feediq:bg-ping', YT_SLOT:'feediq:yt-slot' };

/** Error codes carried by BridgeError.code and by failed port replies. */
export const ERR = { UNREACHABLE:'UNREACHABLE', HTTP:'HTTP',
  TIMEOUT:'TIMEOUT', INTERRUPTED:'INTERRUPTED' };

/** Platform-neutral bridge protocol. ROUTES is a closed enum. */

/** Bridge HTTP routes. Values double as the timeout keys in TIMEOUTS. */
export const ROUTES = { GRADES:'/grades', GRADE:'/grade', RATE:'/rate',
  INTEREST:'/interest', FACTCHECK:'/factcheck', TRANSCRIPT:'/transcript',
  SETTINGS:'/settings', HEALTH:'/health' };

/** Error codes carried by BridgeError.code and by failed transport replies. */
export const ERR = { UNREACHABLE:'UNREACHABLE', HTTP:'HTTP',
  TIMEOUT:'TIMEOUT', INTERRUPTED:'INTERRUPTED' };

/** Per-route request timeouts in ms, keyed without the leading slash. */
export const TIMEOUTS = { health: 5000, settings: 5000, grades: 10000,
  transcript: 10000, rate: 10000, interest: 10000, grade: 180000, factcheck: 600000 };

const ROUTE_PATHS = new Set(Object.values(ROUTES));

/**
 * Strip a query string from a route for client-side validation and timeout lookup.
 * @param {unknown} route
 * @returns {string}
 */
export function routePath(route) {
  return String(route).split('?')[0];
}

/**
 * Test exact membership in the closed route-path enum.
 * @param {unknown} path
 * @returns {boolean}
 */
export function isRoutePath(path) {
  return typeof path === 'string' && ROUTE_PATHS.has(path);
}

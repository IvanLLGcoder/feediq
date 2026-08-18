/**
 * Shared constants (pinned by SPEC.md § "Shared constants" — values are exact).
 *
 * The bridge's listen default and the LaunchAgent plist template mirror
 * DEFAULT_BRIDGE_PORT; a test greps both files for 8490 to keep them in sync.
 */

/** Default port of the local FeedIQ bridge (127.0.0.1). @type {number} */
export const DEFAULT_BRIDGE_PORT = 8490;

/**
 * Per-route request timeouts in ms, keyed by the route path without its
 * leading slash (see ROUTES in ./messages.js).
 * @type {Record<string, number>}
 */
export const TIMEOUTS = { health: 5000, settings: 5000, grades: 10000,
  transcript: 10000, rate: 10000, interest: 10000, grade: 180000, factcheck: 600000 };

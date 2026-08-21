import { DEFAULT_BRIDGE_PORT } from './constants.js';

/**
 * Default preference values. Every stored pref key must appear here: keys are
 * whitelisted against this object on both read and write.
 * @type {{enabled: boolean, bridgePort: number, bridgeToken: string,
 *   threshold: number, goodScore: number, autoGradeCount: number,
 *   hideShorts: boolean, showWatchPanel: boolean, factcheckEnabled: boolean}}
 */
export const DEFAULT_PREFS = {
  enabled: true,
  bridgePort: DEFAULT_BRIDGE_PORT,
  bridgeToken: '',
  threshold: 5,
  goodScore: 6.5,
  autoGradeCount: 12,
  hideShorts: true,
  showWatchPanel: true,
  factcheckEnabled: true,
};

/** Preference keys accepted by every runtime storage implementation. */
export const PREF_KEYS = Object.freeze(Object.keys(DEFAULT_PREFS));

/**
 * Keep a stored value only when it has the same type as its default.
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidPref(key, value) {
  return Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, key)
    && typeof value === typeof DEFAULT_PREFS[key]
    && (typeof value !== 'number' || Number.isFinite(value));
}

/**
 * Merge known, correctly typed stored values over the defaults.
 * @param {unknown} stored
 * @returns {typeof DEFAULT_PREFS}
 */
export function mergePrefs(stored) {
  const prefs = { ...DEFAULT_PREFS };
  if (!stored || typeof stored !== 'object') return prefs;
  for (const key of PREF_KEYS) {
    if (isValidPref(key, stored[key])) prefs[key] = stored[key];
  }
  return prefs;
}

// User preferences, stored as FLAT keys in storage.local so the background can
// read `bridgePort` / `bridgeToken` with a single get. API keys NEVER live here
// (SPEC invariant 6) — they only ever exist in the bridge's llm-keys.json.

import { DEFAULT_BRIDGE_PORT } from './constants.js';

const api = globalThis.browser ?? chrome;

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

const PREF_KEYS = Object.freeze(Object.keys(DEFAULT_PREFS));

/** Keep a stored value only when it has the same type as its default. */
const isValid = (key, value) => typeof value === typeof DEFAULT_PREFS[key]
  && (typeof value !== 'number' || Number.isFinite(value));

/**
 * Read all prefs, merged over the defaults. Unknown or wrongly-typed stored
 * values fall back to the default rather than propagating garbage to callers.
 * @returns {Promise<typeof DEFAULT_PREFS>}
 */
export async function getPrefs() {
  const prefs = { ...DEFAULT_PREFS };
  let stored;
  try {
    stored = await api.storage.local.get(PREF_KEYS);
  } catch {
    return prefs; // storage unavailable (torn-down context): defaults are safe
  }
  for (const key of PREF_KEYS) {
    if (stored && isValid(key, stored[key])) prefs[key] = stored[key];
  }
  return prefs;
}

/**
 * Write a partial pref patch. Unknown keys and type mismatches are dropped.
 * @param {Partial<typeof DEFAULT_PREFS>} patch
 * @returns {Promise<typeof DEFAULT_PREFS>} the full prefs after the write
 */
export async function setPrefs(patch) {
  const write = {};
  for (const key of PREF_KEYS) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, key) && isValid(key, patch[key])) {
      write[key] = patch[key];
    }
  }
  if (Object.keys(write).length > 0) await api.storage.local.set(write);
  return getPrefs();
}

/**
 * Subscribe to pref changes. The callback only fires for pref keys (other
 * storage.local writes, e.g. the background's `lastYtCallAt`, are ignored).
 * @param {(prefs: typeof DEFAULT_PREFS, changedKeys: string[]) => void} cb
 * @returns {() => void} unsubscribe
 */
export function onPrefsChanged(cb) {
  const listener = (changes, areaName) => {
    if (areaName !== 'local') return;
    const changedKeys = PREF_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(changes, key));
    if (changedKeys.length === 0) return;
    getPrefs().then((prefs) => cb(prefs, changedKeys)).catch(() => {});
  };
  api.storage.onChanged.addListener(listener);
  return () => api.storage.onChanged.removeListener(listener);
}

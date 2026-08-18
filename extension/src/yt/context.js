/**
 * INNERTUBE context extraction.
 *
 * The context is read from the TEXT of the page's inline <script> elements —
 * never `window.ytcfg`, which is invisible from an isolated content world.
 * `run_at: document_idle` (manifest) guarantees those scripts exist.
 *
 * Only successful lookups are cached: a failure must be retried on the next
 * call (YouTube swaps its bootstrap scripts across soft navigations), and any
 * 401 that survives the dual-auth retry invalidates the cache so the next call
 * re-parses a fresh context.
 */

/**
 * Extract the first balanced JSON object that follows `marker` in `txt`.
 * String-aware brace matching — a regex cannot survive braces inside strings.
 * @param {string} txt
 * @param {string} marker
 * @returns {any|null}
 */
export function extractJson(txt, marker) {
  const i = txt.indexOf(marker);
  if (i === -1) return null;
  const start = txt.indexOf('{', i + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let k = start; k < txt.length; k++) {
    const c = txt[k];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(txt.slice(start, k + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

const MARKER = '"INNERTUBE_CONTEXT":';

/** @type {any|null} */
let cachedContext = null;

/**
 * The page's INNERTUBE context object (`{client: {...}, ...}`).
 * @returns {any}
 * @throws {Error} when no inline script carries a usable context
 */
export function getContext() {
  if (cachedContext) return cachedContext;
  for (const s of document.scripts) {
    const t = s.textContent;
    if (!t || !t.includes(MARKER)) continue;
    const ctx = extractJson(t, MARKER);
    // Cache-success-only: a partial/garbled hit is not remembered.
    if (ctx && ctx.client) {
      cachedContext = ctx;
      return ctx;
    }
  }
  throw new Error('INNERTUBE_CONTEXT not found in page scripts');
}

/** Drop the cached context (called after a 401 survives the dual-auth retry). */
export function invalidateContext() {
  cachedContext = null;
}

/** True when a context is currently cached (diagnostics / tests). */
export function hasCachedContext() {
  return cachedContext !== null;
}

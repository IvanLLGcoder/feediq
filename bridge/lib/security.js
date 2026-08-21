// Secret redaction, constant-time comparison and model-output sanitizing.
//
// Two hard invariants live here:
//   1. No stored credential and no pairing token may reach a log line or an
//      HTTP body (400s included) - everything user-visible passes redactSecrets.
//   2. Model-authored text is untrusted DATA: it is stripped of control and
//      bidi characters, collapsed and truncated before it is persisted or
//      returned, and every score is coerced to a finite integer.

import { createHash, timingSafeEqual } from 'node:crypto';

/** Registered suppliers of live secrets (key store, pairing token). */
const secretSources = new Set();

/**
 * Register a function returning the currently-known secret strings.
 * Called on every redaction, so it must be cheap and must never throw.
 * @param {() => string[]} source
 * @returns {() => void} unregister
 */
export function registerSecretSource(source) {
  secretSources.add(source);
  return () => secretSources.delete(source);
}

/** Drop every registered source (used when a bridge instance shuts down). */
export function clearSecretSources() {
  secretSources.clear();
}

/**
 * Replace every known secret - stored provider keys, `*_API_KEY` environment
 * values, the pairing token - plus a catch-all for common key shapes.
 * @param {unknown} input
 * @returns {string}
 */
export function redactSecrets(input) {
  let out = String(input ?? '');
  const secrets = [];
  for (const source of secretSources) {
    try {
      for (const secret of source() || []) if (secret) secrets.push(String(secret));
    } catch { /* a broken source must never block logging */ }
  }
  for (const [name, value] of Object.entries(process.env))
    if (/API_KEY$/.test(name) && value) secrets.push(value);
  // Registered values are confirmed credentials, not heuristic candidates.
  // Redact them regardless of length: degraded log readability for an unusual
  // short key is safer than letting an accepted credential escape verbatim.
  for (const secret of secrets) out = out.split(secret).join('[redacted]');
  // Catch-all for keys we never stored (pasted into a request, echoed by a provider).
  return out.replace(/\b(sk-ant-|sk-|fw_)[A-Za-z0-9_-]{16,}/g, '[redacted]');
}

/**
 * Constant-time string comparison for the pairing token.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Short, non-reversible identifier for a stored key (first 8 hex of SHA-256).
 * The only thing about a key that may ever reach the UI.
 * @param {string} secret
 * @returns {string}
 */
export function fingerprint(secret) {
  return createHash('sha256').update(String(secret), 'utf8').digest('hex').slice(0, 8);
}

/** Truncation caps for model-authored strings (SPEC: model output is untrusted). */
export const CAPS = Object.freeze({
  glance: 80,
  tldr: 600,
  factcheckSummary: 300,
  issueLabel: 40,
  issueShort: 200,
  issueDetail: 2000,
});

// C0/C1 controls (tab and newline survive for block fields), zero-width marks
// and bidi overrides, which can visually reorder a rendered string.
// Built from a string literal so this source file stays plain ASCII.
const UNSAFE_CHARS = new RegExp(
  '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F'
  + '\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069]',
  'g',
);

/**
 * Strip control, zero-width and bidi characters.
 * @param {unknown} value
 * @returns {string}
 */
export function stripUnsafeChars(value) {
  return String(value ?? '').replace(UNSAFE_CHARS, '');
}

/**
 * Sanitize a single-line model field: controls stripped, whitespace collapsed,
 * truncated to `max` characters.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function sanitizeLine(value, max) {
  return stripUnsafeChars(value).replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/**
 * Sanitize a multi-line model field: controls stripped, runs of blank lines
 * collapsed, intra-line whitespace collapsed, truncated to `max` characters.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function sanitizeBlock(value, max) {
  return stripUnsafeChars(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * Coerce a model-supplied score to an integer clamped to 1..10.
 * Returns null when the value is not finite - callers must treat that as a
 * parse failure: node:sqlite binds NaN as NULL and a NULL doubling as a schema
 * marker would cause endless re-grades.
 * @param {unknown} value
 * @returns {number|null}
 */
export function clampScore(value) {
  // Only a number or a numeric string is a score. Without this guard `null`,
  // `true` and `[]` all coerce to 0 and would silently become a legitimate-
  // looking 1 instead of failing the parse the way a missing axis must.
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(10, Math.max(1, Math.round(n)));
}

/**
 * Defuse data-block fence markers inside untrusted text that will be embedded
 * in a nonce-fenced prompt block, so the data cannot forge a block boundary.
 * @param {unknown} value
 * @returns {string}
 */
export function stripFences(value) {
  return String(value ?? '').replace(/[<>]{2,}/g, (run) => run.split('').join(' '));
}

// ---------- CORS allowlist ----------
//
// The Chrome id is pinned by a fixed "key" in manifest.chrome.json, so exactly
// one chrome-extension:// origin is blessed instead of a wildcard. Firefox
// mints a per-profile moz-extension:// UUID that cannot be pinned; Safari uses
// the same UUID-shaped origin rule. For both, the pairing TOKEN, not the origin,
// is the authenticator. Page origins are never allowlisted.

/** The one Chrome origin the bridge answers by default. */
export const PINNED_CHROME_ORIGIN = 'chrome-extension://pjlmephfgghcoljkhpjeefpammlojnbh';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const MOZ_EXTENSION_ORIGIN = new RegExp(`^moz-extension://${UUID}$`, 'i');
const SAFARI_EXTENSION_ORIGIN = new RegExp(`^safari-web-extension://${UUID}$`, 'i');

/**
 * May this Origin receive an `Access-Control-Allow-Origin` echo?
 * @param {unknown} origin
 * @param {Iterable<string>} [extra] origins added with --allow-extension-origin
 * @returns {boolean}
 */
export function isAllowedOrigin(origin, extra = []) {
  if (typeof origin !== 'string' || !origin) return false;
  if (origin === PINNED_CHROME_ORIGIN) return true;
  if (MOZ_EXTENSION_ORIGIN.test(origin)) return true;
  if (SAFARI_EXTENSION_ORIGIN.test(origin)) return true;
  for (const candidate of extra) if (candidate && origin === candidate) return true;
  return false;
}

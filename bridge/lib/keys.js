// API keys: stored ONLY in `llm-keys.json` (0600) inside the data dir.
//
// Never in the database (it gets copied for evals), never in the extension,
// never in argv, never in a log line or an error body. The UI only ever sees
// `{set, source, fingerprint}`.
//
// A stored key is BOUND to the base URL it was saved for: if the base URL of a
// provider changes, the key is cleared and must be re-entered, so a credential
// can never be sent to an endpoint it was not entered for.

import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fingerprint, registerSecretSource } from './security.js';

/** Providers that authenticate with an API key. */
export const KEYED_PROVIDERS = Object.freeze(['anthropic', 'fireworks', 'openai-compat']);

/** Environment fallbacks, checked only when no key is stored in the file. */
const ENV_VARS = Object.freeze({
  anthropic: ['ANTHROPIC_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  'openai-compat': ['FEEDIQ_OPENAI_API_KEY', 'OPENAI_API_KEY'],
});

const envKey = (provider) => {
  for (const name of ENV_VARS[provider] || []) {
    const value = process.env[name];
    if (value) return value;
  }
  return '';
};

/**
 * @typedef {object} KeyStatus
 * @property {boolean} set
 * @property {'file'|'env'|null} source
 * @property {string|null} fingerprint
 */

/**
 * Open the key store for a data directory.
 * @param {string} dataDir
 * @returns {{
 *   get(provider: string, baseUrl: string): string,
 *   set(provider: string, key: string, baseUrl: string): void,
 *   clear(provider: string): void,
 *   status(provider: string, baseUrl: string): KeyStatus,
 *   secrets(): string[],
 *   dispose(): void,
 * }}
 */
export function createKeyStore(dataDir) {
  const file = path.join(dataDir, 'llm-keys.json');
  /** @type {Record<string, {key: string, baseUrl: string, savedAt: string}>} */
  let entries = {};

  const load = () => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      const stored = parsed && typeof parsed === 'object' ? parsed.keys : null;
      entries = {};
      if (stored && typeof stored === 'object') {
        for (const provider of KEYED_PROVIDERS) {
          const entry = stored[provider];
          if (entry && typeof entry.key === 'string' && entry.key)
            entries[provider] = {
              key: entry.key,
              baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl : '',
              savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : '',
            };
        }
      }
    } catch { entries = {}; /* no key file yet, or unreadable */ }
  };
  load();

  const persist = () => {
    writeFileSync(file, JSON.stringify({ version: 1, keys: entries }) + '\n', { mode: 0o600 });
    // writeFileSync applies the mode only on create; enforce it on overwrite too.
    try { chmodSync(file, 0o600); } catch { /* best effort */ }
  };

  const unregister = registerSecretSource(() => Object.values(entries).map((e) => e.key));

  return {
    get(provider, baseUrl) {
      const entry = entries[provider];
      // A key whose bound base URL no longer matches is not usable.
      if (entry && entry.key && entry.baseUrl === baseUrl) return entry.key;
      return envKey(provider);
    },
    set(provider, key, baseUrl) {
      if (!KEYED_PROVIDERS.includes(provider)) return;
      if (!key) {
        delete entries[provider];
      } else {
        entries[provider] = { key, baseUrl, savedAt: new Date().toISOString() };
      }
      persist();
    },
    clear(provider) {
      if (!entries[provider]) return;
      delete entries[provider];
      persist();
    },
    status(provider, baseUrl) {
      const entry = entries[provider];
      if (entry && entry.key && entry.baseUrl === baseUrl)
        return { set: true, source: 'file', fingerprint: fingerprint(entry.key) };
      const fromEnv = envKey(provider);
      if (fromEnv) return { set: true, source: 'env', fingerprint: fingerprint(fromEnv) };
      return { set: false, source: null, fingerprint: null };
    },
    secrets: () => Object.values(entries).map((e) => e.key),
    dispose: unregister,
  };
}

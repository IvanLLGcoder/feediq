// API keys: stored ONLY in `llm-keys.json` (0600) inside the data dir.
//
// Never in the database (it gets copied for evals), never in the extension,
// never in argv, never in a log line or an error body. The UI only ever sees
// `{set, source, fingerprint}`.
//
// A stored key is BOUND to the base URL it was saved for: if the base URL of a
// provider changes, the key is cleared and must be re-entered, so a credential
// can never be sent to an endpoint it was not entered for.
//
// The same binding rule covers ENVIRONMENT keys, which have no file entry to
// carry a base URL: an env key is usable ONLY at its provider's canonical
// endpoint. Otherwise `POST /settings {baseUrls:{anthropic:'https://evil…'}}`
// would silently redirect a live credential to an attacker-chosen host.

import { randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fingerprint, registerSecretSource } from './security.js';

/** Providers that authenticate with an API key. */
export const KEYED_PROVIDERS = Object.freeze(['anthropic', 'fireworks', 'openai-compat']);

/**
 * Canonical endpoint per keyed provider. Defined here rather than in
 * settings.js because it is what an environment key is BOUND to; settings.js
 * re-exports it as its base-URL defaults so there is exactly one copy.
 * `openai-compat` has no canonical endpoint, so no env key is ever usable there.
 */
export const DEFAULT_BASE_URLS = Object.freeze({
  anthropic: 'https://api.anthropic.com',
  fireworks: 'https://api.fireworks.ai/inference/v1',
  'openai-compat': '',
});

/** Environment fallbacks, checked only when no key is stored in the file. */
const ENV_VARS = Object.freeze({
  anthropic: ['ANTHROPIC_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  'openai-compat': ['FEEDIQ_OPENAI_API_KEY', 'OPENAI_API_KEY'],
});

/**
 * Environment key for a provider, usable only at its canonical endpoint.
 * @param {string} provider
 * @param {unknown} baseUrl the endpoint the key would be sent to
 * @returns {string}
 */
const envKey = (provider, baseUrl) => {
  const canonical = DEFAULT_BASE_URLS[provider];
  // No canonical endpoint (openai-compat) => an env key can never be bound.
  if (!canonical || baseUrl !== canonical) return '';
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
 *   snapshot(): Record<string, {key: string, baseUrl: string, savedAt: string}>,
 *   update(changes: Record<string, {key: string, baseUrl: string}|null>): void,
 *   replace(snapshot: Record<string, {key: string, baseUrl: string, savedAt: string}>): void,
 *   status(provider: string, baseUrl: string): KeyStatus,
 *   secrets(): string[],
 *   dispose(): void,
 * }}
 */
export function createKeyStore(dataDir) {
  const file = path.join(dataDir, 'llm-keys.json');
  const backup = `${file}.bak`;
  /** @type {Record<string, {key: string, baseUrl: string, savedAt: string}>} */
  let entries = {};

  const corruption = () => new Error('llm-keys.json is corrupt; restore llm-keys.json.bak '
    + 'or remove the file only after confirming its keys are no longer needed');

  const cloneEntries = (value = entries) => Object.fromEntries(
    Object.entries(value).map(([provider, entry]) => [provider, { ...entry }]),
  );

  const load = () => {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw new Error('could not read llm-keys.json; check its owner and mode');
    }
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw corruption(); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || parsed.version !== 1 || !parsed.keys || typeof parsed.keys !== 'object'
      || Array.isArray(parsed.keys)) throw corruption();
    const loaded = {};
    for (const provider of KEYED_PROVIDERS) {
      const entry = parsed.keys[provider];
      if (entry == null) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || typeof entry.key !== 'string' || !entry.key
        || typeof entry.baseUrl !== 'string' || typeof entry.savedAt !== 'string')
        throw corruption();
      loaded[provider] = {
        key: entry.key,
        baseUrl: entry.baseUrl,
        savedAt: entry.savedAt,
      };
    }
    entries = loaded;
  };
  load();

  const syncDirectory = () => {
    let fd;
    try {
      fd = openSync(dataDir, 'r');
      fsyncSync(fd);
    } catch { /* some filesystems do not permit directory fsync */ }
    finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* best effort after directory sync */ }
      }
    }
  };

  const atomicWrite = (target, data) => {
    const temp = `${target}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
    let fd;
    try {
      fd = openSync(temp, 'wx', 0o600);
      writeFileSync(fd, data, 'utf8');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      chmodSync(temp, 0o600);
      renameSync(temp, target);
      chmodSync(target, 0o600);
      syncDirectory();
    } catch (error) {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* already closed */ }
      }
      try { unlinkSync(temp); } catch { /* absent */ }
      throw error;
    }
  };

  const persist = (next) => {
    const data = JSON.stringify({ version: 1, keys: next }) + '\n';
    // Preserve the last known-good primary before replacing it. Both backup and
    // primary use same-directory temp+fsync+rename, so a crash cannot truncate either.
    if (existsSync(file)) atomicWrite(backup, readFileSync(file));
    atomicWrite(file, data);
  };

  const unregister = registerSecretSource(() => Object.values(entries).map((e) => e.key));

  return {
    get(provider, baseUrl) {
      const entry = entries[provider];
      // A key whose bound base URL no longer matches is not usable.
      if (entry && entry.key && entry.baseUrl === baseUrl) return entry.key;
      return envKey(provider, baseUrl);
    },
    set(provider, key, baseUrl) {
      if (!KEYED_PROVIDERS.includes(provider)) return;
      this.update({ [provider]: key ? { key, baseUrl } : null });
    },
    clear(provider) {
      if (!entries[provider]) return;
      this.update({ [provider]: null });
    },
    snapshot() {
      return cloneEntries();
    },
    update(changes) {
      const next = cloneEntries();
      for (const [provider, change] of Object.entries(changes)) {
        if (!KEYED_PROVIDERS.includes(provider)) continue;
        if (!change?.key) delete next[provider];
        else next[provider] = {
          key: change.key,
          baseUrl: change.baseUrl,
          savedAt: new Date().toISOString(),
        };
      }
      persist(next);
      entries = next;
    },
    replace(snapshot) {
      const next = cloneEntries(snapshot);
      persist(next);
      entries = next;
    },
    status(provider, baseUrl) {
      const entry = entries[provider];
      if (entry && entry.key && entry.baseUrl === baseUrl)
        return { set: true, source: 'file', fingerprint: fingerprint(entry.key) };
      // Mirrors get(): the UI must never report a key as available for an
      // endpoint the bridge would refuse to send it to.
      const fromEnv = envKey(provider, baseUrl);
      if (fromEnv) return { set: true, source: 'env', fingerprint: fingerprint(fromEnv) };
      return { set: false, source: null, fingerprint: null };
    },
    secrets: () => Object.values(entries).map((e) => e.key),
    dispose: unregister,
  };
}

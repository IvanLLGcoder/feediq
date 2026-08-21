// Provider settings: which LLM grades, which model, which endpoint.
//
// Config lives in the `meta` table; credentials live only in the key store.
// Changing a provider's base URL clears that provider's key (a key is never
// sent anywhere but the URL it was entered for).

import { DEFAULT_BASE_URLS, KEYED_PROVIDERS } from './keys.js';

// Re-exported from keys.js, which owns it: a provider's canonical endpoint is
// what an environment key is bound to, and there must be exactly one copy.
export { DEFAULT_BASE_URLS };

/** Selectable providers. `fireworks` is an openai-compat preset. */
export const PROVIDERS = Object.freeze([
  'codex', 'claude', 'anthropic', 'fireworks', 'openai-compat',
]);

/** Providers that run a local CLI (the only ones that can fact-check). */
export const CLI_PROVIDERS = Object.freeze(['codex', 'claude']);

export const DEFAULT_MODELS = Object.freeze({
  codex: 'gpt-5.6-luna',
  claude: 'haiku',
  anthropic: 'claude-opus-5',
  // The bare `deepseek-v4-flash` id 404s; the fully-qualified path is required.
  fireworks: 'accounts/fireworks/models/deepseek-v4-flash-0731',
  'openai-compat': '',
});

const META_KEY = 'settingsV1';
// The model id is the one attacker-reachable element of a CLI child's argv
// (`--model <id>` / `-m <id>`), so it must not be option-shaped: a leading `-`
// is re-parsed as a flag by yargs-style parsers. Anchoring the first character
// to alphanumeric is a strict subset of SPEC's charset.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,119}$/;
const BASE_URL_RE = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i;
const INSECURE_BASE_URL_RE = /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i;
const LOOPBACK_RE = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\]|::1|0\.0\.0\.0)$/i;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Validate a provider base URL: https, non-loopback, conservative charset.
 * `FEEDIQ_ALLOW_INSECURE_BASE_URL=1` relaxes both rules and exists for tests
 * that point a provider at a fake server on 127.0.0.1.
 * @param {string} value
 * @returns {string} normalized base URL without a trailing slash
 */
export function validateBaseUrl(value) {
  const insecureOk = process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL === '1';
  const trimmed = String(value).trim().replace(/\/+$/, '');
  if (!(insecureOk ? INSECURE_BASE_URL_RE : BASE_URL_RE).test(trimmed))
    throw badRequest('baseUrl must be an https URL');
  let url;
  try { url = new URL(trimmed); }
  catch { throw badRequest('baseUrl must be a valid URL'); }
  if (!insecureOk) {
    if (url.protocol !== 'https:') throw badRequest('baseUrl must use https');
    if (LOOPBACK_RE.test(url.hostname)) throw badRequest('baseUrl must not be a loopback host');
  }
  return trimmed;
}

const validateModel = (value) => {
  const trimmed = String(value).trim();
  if (!MODEL_RE.test(trimmed)) throw badRequest('invalid model id');
  return trimmed;
};

const validateBinPath = (value) => {
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  if (trimmed.length > 512 || /[^\x20-\x7e]/.test(trimmed))
    throw badRequest('invalid CLI path');
  if (!trimmed.startsWith('/')) throw badRequest('CLI path must be absolute');
  return trimmed;
};

const defaults = () => ({
  provider: 'codex',
  models: { ...DEFAULT_MODELS },
  baseUrls: { ...DEFAULT_BASE_URLS },
  codexPath: '',
  claudePath: '',
});

/**
 * Create the settings facade over the meta table.
 * @param {{store: import('./db.js').Store, keys: ReturnType<import('./keys.js').createKeyStore>, log: (...a: any[]) => void}} deps
 */
export function createSettings({ store, keys, log }) {
  let current = defaults();
  try {
    const stored = JSON.parse(store.metaGet(META_KEY) || '{}');
    if (stored && typeof stored === 'object') {
      if (PROVIDERS.includes(stored.provider)) current.provider = stored.provider;
      for (const [name, value] of Object.entries(stored.models || {}))
        if (name in current.models && typeof value === 'string') current.models[name] = value;
      for (const [name, value] of Object.entries(stored.baseUrls || {}))
        if (name in current.baseUrls && typeof value === 'string') current.baseUrls[name] = value;
      if (typeof stored.codexPath === 'string') current.codexPath = stored.codexPath;
      if (typeof stored.claudePath === 'string') current.claudePath = stored.claudePath;
    }
  } catch { /* corrupt row: defaults */ }

  const modelFor = (provider = current.provider) =>
    current.models[provider] || DEFAULT_MODELS[provider] || '';

  const baseUrlFor = (provider = current.provider) =>
    current.baseUrls[provider] || DEFAULT_BASE_URLS[provider] || '';

  /** Human-readable "provider:model" used in grade rows and /health. */
  const modelLabel = () => {
    const model = modelFor().replace(/^accounts\/fireworks\/models\//, '');
    return `${current.provider}:${model}`;
  };

  const keyStatuses = () => Object.fromEntries(
    KEYED_PROVIDERS.map((provider) => [provider, keys.status(provider, baseUrlFor(provider))]),
  );

  /** Wire-shape returned by GET/POST /settings. Contains no key characters. */
  const payload = () => ({
    provider: current.provider,
    providers: [...PROVIDERS],
    models: { ...current.models },
    baseUrls: { ...current.baseUrls },
    codexPath: current.codexPath,
    claudePath: current.claudePath,
    keys: keyStatuses(),
    model: modelLabel(),
  });

  /**
   * Apply a settings patch. Order matters: base URLs are applied (and keys
   * cleared) before any new key is bound to the resulting URL.
   * @param {any} body
   */
  const patch = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw badRequest('settings body must be an object');
    const next = {
      provider: current.provider,
      models: { ...current.models },
      baseUrls: { ...current.baseUrls },
      codexPath: current.codexPath,
      claudePath: current.claudePath,
    };
    if (body.provider != null) {
      if (!PROVIDERS.includes(body.provider))
        throw badRequest(`provider must be one of ${PROVIDERS.join(', ')}`);
      next.provider = body.provider;
    }
    if (body.models != null) {
      if (typeof body.models !== 'object' || Array.isArray(body.models))
        throw badRequest('models must be an object');
      for (const [name, value] of Object.entries(body.models)) {
        if (!(name in next.models)) throw badRequest(`unknown provider in models: ${name}`);
        if (typeof value !== 'string') throw badRequest('model must be a string');
        next.models[name] = value.trim() ? validateModel(value) : '';
      }
    }
    if (body.baseUrls != null) {
      if (typeof body.baseUrls !== 'object' || Array.isArray(body.baseUrls))
        throw badRequest('baseUrls must be an object');
      for (const [name, value] of Object.entries(body.baseUrls)) {
        if (!(name in next.baseUrls)) throw badRequest(`unknown provider in baseUrls: ${name}`);
        if (typeof value !== 'string') throw badRequest('baseUrl must be a string');
        next.baseUrls[name] = value.trim() ? validateBaseUrl(value) : '';
      }
    }
    if (body.codexPath != null) next.codexPath = validateBinPath(body.codexPath);
    if (body.claudePath != null) next.claudePath = validateBinPath(body.claudePath);

    // Validate credentials before any setting, database row or key file changes.
    /** @type {Record<string, {key: string, baseUrl: string}|null>} */
    const keyChanges = {};
    if (body.keys != null) {
      if (typeof body.keys !== 'object' || Array.isArray(body.keys))
        throw badRequest('keys must be an object');
      for (const [provider, value] of Object.entries(body.keys)) {
        if (!KEYED_PROVIDERS.includes(provider))
          throw badRequest(`unknown provider in keys: ${provider}`);
        if (typeof value !== 'string') throw badRequest('key must be a string');
        const key = value.trim();
        if (key.length > 512 || /[^\x20-\x7e]/.test(key)) throw badRequest('invalid key');
        keyChanges[provider] = key ? { key, baseUrl: next.baseUrls[provider] } : null;
      }
    }

    const cleared = [];
    for (const provider of KEYED_PROVIDERS)
      if (next.baseUrls[provider] !== current.baseUrls[provider]) {
        cleared.push(provider);
        // A replacement key in the same fully-validated patch binds to the new
        // URL; otherwise the old credential is cleared before it can be redirected.
        if (!(provider in keyChanges)) keyChanges[provider] = null;
      }

    const previousKeys = keys.snapshot();
    const changedKeys = Object.keys(keyChanges).length > 0;
    if (changedKeys) keys.update(keyChanges);
    try {
      store.metaPut(META_KEY, JSON.stringify(next));
    } catch (error) {
      if (changedKeys) {
        try { keys.replace(previousKeys); }
        catch (rollbackError) {
          log(`settings key rollback failed: ${rollbackError?.message || rollbackError}`);
        }
      }
      throw error;
    }
    current = next;

    log(`settings updated: provider ${current.provider}, model ${modelLabel()}`
      + (cleared.length ? `, keys cleared for ${cleared.join('/')} (base URL changed)` : ''));
    return payload();
  };

  return {
    get: () => ({ ...current, models: { ...current.models }, baseUrls: { ...current.baseUrls } }),
    provider: () => current.provider,
    modelFor,
    baseUrlFor,
    modelLabel,
    payload,
    patch,
    isCliProvider: (provider = current.provider) => CLI_PROVIDERS.includes(provider),
  };
}

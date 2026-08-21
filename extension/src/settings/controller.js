/** Platform-free behavior for settings and compact popup surfaces. */

import {
  bridgeGet, bridgePost, copyText, getPrefs, onPrefsChanged, openSettings, setPrefs,
} from '../runtime/client-runtime.js';
import { DEFAULT_PREFS } from '../shared/pref-model.js';
import { ERR, ROUTES } from '../shared/protocol.js';
import { KEY_PROVIDERS, PROVIDERS } from './view.js';

/** Providers whose local CLI can perform live web searches. */
export const CLI_PROVIDERS = new Set(['codex', 'claude']);
/** Provider model defaults mirrored from the bridge contract. */
export const MODEL_DEFAULTS = Object.freeze({
  codex: 'gpt-5.6-luna',
  claude: 'haiku',
  anthropic: 'claude-opus-5',
  fireworks: 'accounts/fireworks/models/deepseek-v4-flash-0731',
  'openai-compat': '',
});

/** @param {unknown} value @param {number} min @param {number} max @param {number} fallback */
export function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/** @param {number} value */
export const round05 = (value) => Math.round(value * 2) / 2;

/**
 * Normalize the bridge settings response into the view model.
 * @param {any} payload
 */
export function readSettings(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {};
  const models = raw.models && typeof raw.models === 'object' ? raw.models : {};
  const baseUrls = raw.baseUrls && typeof raw.baseUrls === 'object' ? raw.baseUrls : {};
  const keys = raw.keys && typeof raw.keys === 'object' ? raw.keys : {};
  const result = {
    provider: PROVIDERS.includes(raw.provider) ? raw.provider : 'codex',
    models: {},
    baseUrls: {},
    keys: {},
    codexPath: typeof raw.codexPath === 'string' ? raw.codexPath : '',
    claudePath: typeof raw.claudePath === 'string' ? raw.claudePath : '',
  };
  for (const provider of PROVIDERS) {
    const camel = provider.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = models[provider] ?? raw[`${camel}Model`];
    result.models[provider] = typeof value === 'string' && value ? value : MODEL_DEFAULTS[provider];
  }
  const compatBase = baseUrls['openai-compat'] ?? raw.baseUrl;
  result.baseUrls['openai-compat'] = typeof compatBase === 'string' ? compatBase : '';
  for (const provider of KEY_PROVIDERS) {
    const info = keys[provider];
    result.keys[provider] = info && typeof info === 'object'
      ? { set: !!info.set, source: info.source === 'env' ? 'env' : 'file',
          fingerprint: typeof info.fingerprint === 'string' ? info.fingerprint : '' }
      : { set: false, source: 'file', fingerprint: '' };
  }
  return result;
}

/**
 * Validate and build the write-only settings request.
 * @param {any} form
 * @returns {any}
 */
export function buildSettingsPatch(form) {
  if (!PROVIDERS.includes(form.provider)) throw new Error('Choose an intelligence provider.');
  const models = {};
  const modelPattern = /^[A-Za-z0-9._:/-]{1,120}$/;
  for (const provider of PROVIDERS) {
    const model = String(form.models?.[provider] || MODEL_DEFAULTS[provider] || '').trim();
    if ((!model && provider === form.provider) || (model && !modelPattern.test(model))) {
      throw new Error(`Enter a valid model for ${provider}.`);
    }
    models[provider] = model;
  }
  const baseUrl = String(form.baseUrls?.['openai-compat'] || '').trim();
  if (baseUrl || form.provider === 'openai-compat') {
    let parsed;
    try { parsed = new URL(baseUrl); } catch { throw new Error('Enter a valid OpenAI-compatible base URL.'); }
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' || host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      throw new Error('The OpenAI-compatible base URL must be non-loopback HTTPS.');
    }
  }
  const body = {
    provider: form.provider,
    models,
    baseUrls: { 'openai-compat': baseUrl },
    codexPath: String(form.codexPath || '').trim(),
    claudePath: String(form.claudePath || '').trim(),
  };
  const keys = {};
  for (const provider of KEY_PROVIDERS) {
    const value = form.secrets?.[provider];
    if (typeof value === 'string' && value.trim()) keys[provider] = value.trim();
  }
  if (Object.keys(keys).length) body.keys = keys;
  return body;
}

/**
 * Convert health data or an error into stable user-facing state.
 * @param {any} data
 * @param {unknown} error
 * @param {number} port
 * @returns {{state:string,text:string,detail:string,health:any}}
 */
export function healthState(data, error, port) {
  if (error) {
    const value = /** @type {any} */ (error);
    if (value.code === ERR.UNREACHABLE) return { state: 'bad', text: 'Bridge not reachable',
      detail: `Nothing is listening on 127.0.0.1:${port}. Start it with "npm run bridge".`, health: null };
    if (value.code === ERR.TIMEOUT) return { state: 'bad', text: 'Bridge timed out',
      detail: 'The bridge did not answer in time.', health: null };
    if (value.code === ERR.INTERRUPTED) return { state: 'warn', text: 'Check interrupted',
      detail: 'The client connection restarted — re-check.', health: null };
    if (value.code === ERR.HTTP && (value.status === 401 || value.status === 403)) {
      return { state: 'warn', text: 'Running, but unpaired',
        detail: 'The bridge rejected the pairing token.', health: null };
    }
    if (value.code === ERR.HTTP) return { state: 'bad', text: `Bridge error (HTTP ${value.status})`,
      detail: String(value.message || ''), health: null };
    return { state: 'bad', text: 'Bridge check failed',
      detail: String(value.message || value), health: null };
  }
  if (!data || data.ok !== true) return { state: 'warn', text: 'Unexpected bridge answer',
    detail: 'The /health response was not recognised.', health: null };
  const version = typeof data.version === 'string' ? ` v${data.version}` : '';
  if (!data.paired) return { state: 'warn', text: `Running, but unpaired${version}`,
    detail: 'Paste the pairing token above.', health: data };
  const parts = [data.provider, data.model,
    Number.isFinite(data.gradedCount) ? `${data.gradedCount} graded` : ''].filter(Boolean).join(' · ');
  if (data.providerReady === false) return { state: 'warn',
    text: `Paired${version} — provider not ready`,
    detail: [parts, data.reason].filter(Boolean).join(' — '), health: data };
  return { state: 'ok', text: `Connected${version}`, detail: parts, health: data };
}

/**
 * Create the full settings controller. `view` is the sole UI dependency;
 * `permissions` is an optional extension-only adapter.
 * @param {any} view
 * @param {{permissions?:any}} [options]
 */
export function createSettingsController(view, { permissions = null } = {}) {
  let settings = readSettings(null);
  let latestHealth = null;
  let statusTimer = null;

  const factcheckAvailability = () => view.setFactcheckAvailable(CLI_PROVIDERS.has(settings.provider));
  const renderProviderReady = () => {
    const message = latestHealth?.paired && latestHealth.providerReady === false
      ? `Provider not ready: ${String(latestHealth.reason || 'check its setup')}` : '';
    view.setProviderReady(message);
  };
  const transientPrefStatus = (message, tone) => {
    view.setPrefsStatus(message, tone);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => view.setPrefsStatus('', ''), 1800);
  };
  const savePrefs = async (patch) => {
    const prefs = await setPrefs(patch);
    view.renderPrefs(prefs);
    transientPrefStatus('Saved', 'ok');
    return prefs;
  };

  const refreshHealth = async () => {
    view.setHealth('unknown', 'Checking…', '');
    const { bridgePort } = await getPrefs();
    let state;
    try {
      const data = await bridgeGet(ROUTES.HEALTH);
      state = healthState(data, null, bridgePort);
    } catch (error) {
      state = healthState(null, error, bridgePort);
    }
    latestHealth = state.health;
    view.setHealth(state.state, state.text, state.detail);
    renderProviderReady();
    return state;
  };

  const loadSettings = async () => {
    try {
      settings = readSettings(await bridgeGet(ROUTES.SETTINGS));
      view.setProviderStatus('', '');
    } catch {
      view.setProviderStatus('Could not load settings from the bridge.', 'bad');
    }
    view.renderSettings(settings);
    factcheckAvailability();
  };

  const refreshPermissions = async () => {
    if (!permissions || !(await permissions.available())) {
      view.renderPermissions([]);
      return;
    }
    const missing = [];
    for (const entry of permissions.entries) {
      try {
        if (!(await permissions.contains(entry.origin))) missing.push(entry);
      } catch { /* an unknown state should not create a misleading repair prompt */ }
    }
    view.renderPermissions(missing);
  };

  view.on('port', async () => {
    const bridgePort = Math.round(clampNumber(view.value('port'), 1, 65535,
      DEFAULT_PREFS.bridgePort));
    await savePrefs({ bridgePort });
    await refreshHealth();
  });
  view.on('token', async () => {
    await savePrefs({ bridgeToken: view.value('token').trim() });
    await refreshHealth();
  });
  view.on('thresholdInput', () => view.renderRange('threshold', view.value('threshold')));
  view.on('threshold', async () => {
    const threshold = round05(clampNumber(view.value('threshold'), 1, 10, DEFAULT_PREFS.threshold));
    const current = await getPrefs();
    await savePrefs({ threshold, goodScore: Math.max(threshold, current.goodScore) });
  });
  view.on('goodInput', () => view.renderRange('good', view.value('good')));
  view.on('good', async () => {
    const current = await getPrefs();
    const goodScore = Math.max(current.threshold,
      round05(clampNumber(view.value('good'), 1, 10, DEFAULT_PREFS.goodScore)));
    await savePrefs({ goodScore });
  });
  view.on('autograde', () => savePrefs({ autoGradeCount: Math.round(
    clampNumber(view.value('autograde'), 0, 60, DEFAULT_PREFS.autoGradeCount)) }));
  view.on('hideShorts', () => savePrefs({ hideShorts: view.checked('hide-shorts') }));
  view.on('watchPanel', () => savePrefs({ showWatchPanel: view.checked('watch-panel') }));
  view.on('factcheck', () => savePrefs({ factcheckEnabled: view.checked('factcheck') }));
  view.on('health', refreshHealth);
  view.on('provider', (provider) => {
    if (!PROVIDERS.includes(provider)) return;
    settings = { ...settings, provider };
    view.setActiveProvider(provider);
    factcheckAvailability();
  });
  view.on('providerSave', async () => {
    view.setProviderStatus('Saving…', '');
    try {
      const form = view.readProvider();
      const payload = buildSettingsPatch(form);
      settings = readSettings(await bridgePost(ROUTES.SETTINGS, payload));
      view.renderSettings(settings);
      view.setProviderStatus('Saved', 'ok');
      factcheckAvailability();
      await refreshHealth();
    } catch (error) {
      view.clearSecrets();
      view.setProviderStatus(`Save failed: ${String((error && error.message) || error)}`, 'bad');
    }
  });
  view.on('copy', async ({ text, button }) => view.setCopyResult(button, await copyText(text)));
  view.on('permission', (entry) => {
    // Browser permission requests must begin in this un-awaited click stack.
    const request = permissions?.request(entry.origin);
    Promise.resolve(request).then(async (granted) => {
      await refreshPermissions();
      if (granted) await refreshHealth();
    }).catch(() => {});
  });

  return {
    /** Load preferences, health, permissions and bridge settings. */
    async start() {
      view.renderPrefs(await getPrefs());
      await Promise.all([refreshPermissions(), refreshHealth(), loadSettings()]);
    },
    refreshHealth,
    refreshPermissions,
  };
}

/**
 * Create the compact popup controller over an injected popup view.
 * @param {any} view
 */
export function createPopupController(view) {
  return {
    /** Start popup behavior and return the preference unsubscribe callback. */
    async start() {
      view.renderPrefs(await getPrefs());
      view.onEnabled(async (enabled) => view.renderPrefs(await setPrefs({ enabled })));
      view.onOpenSettings(() => { openSettings(); view.close?.(); });
      const off = onPrefsChanged((prefs) => view.renderPrefs(prefs));
      view.setHealth('unknown', 'Checking…', '');
      const { bridgePort } = await getPrefs();
      let state;
      try { state = healthState(await bridgeGet(ROUTES.HEALTH), null, bridgePort); }
      catch (error) { state = healthState(null, error, bridgePort); }
      view.setHealth(state.state, state.text, state.detail);
      return off;
    },
  };
}

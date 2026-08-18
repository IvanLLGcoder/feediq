// Options page. Never talks to the bridge directly: every call goes through the
// background port via bridge-client, which is the only place allowed to fetch
// 127.0.0.1 (SPEC invariant 5). API keys are write-only here — they are POSTed
// to the bridge and never stored in extension storage (invariant 6).

import { DEFAULT_PREFS, getPrefs, setPrefs } from '../shared/prefs.js';
import { ERR, MSG, ROUTES } from '../shared/messages.js';
import { bridgeGet, bridgePost } from '../shared/bridge-client.js';

const api = globalThis.browser ?? chrome;

const $ = (id) => document.getElementById(id);
const show = (el, visible) => { el.classList.toggle('hidden', !visible); };

/** Provider ids, mirroring bridge/lib/providers/. */
const PROVIDERS = ['codex', 'claude', 'anthropic', 'fireworks', 'openai-compat'];
/** Providers that run a local binary — the only ones that can fact-check. */
const CLI_PROVIDERS = new Set(['codex', 'claude']);
/** Providers that hold an API key. */
const KEY_PROVIDERS = ['anthropic', 'fireworks', 'openai-compat'];
/** SPEC-pinned per-provider model defaults (anthropic's is our own choice). */
const MODEL_DEFAULTS = {
  codex: 'gpt-5.6-luna',
  claude: 'haiku',
  anthropic: 'claude-opus-5',
  fireworks: 'accounts/fireworks/models/deepseek-v4-flash-0731',
  'openai-compat': '',
};
const LOOPBACK_ORIGINS = { origins: ['http://127.0.0.1/*'] };

// ---------------------------------------------------------------- settings I/O
// The /settings payload shape is owned by the bridge (I1). These two adapters
// are the ONLY place that knows it, so a shape change is a one-function fix.

/**
 * Normalize a GET/POST /settings response into the view model this page uses.
 * Tolerates both nested (`models.codex`) and flat (`codexModel`) layouts.
 * @param {any} payload
 */
function readSettings(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {};
  const models = raw.models && typeof raw.models === 'object' ? raw.models : {};
  const baseUrls = raw.baseUrls && typeof raw.baseUrls === 'object' ? raw.baseUrls : {};
  const keys = raw.keys && typeof raw.keys === 'object' ? raw.keys : {};
  const view = {
    provider: PROVIDERS.includes(raw.provider) ? raw.provider : 'codex',
    models: {},
    baseUrls: {},
    keys: {},
    codexPath: typeof raw.codexPath === 'string' ? raw.codexPath : '',
    claudePath: typeof raw.claudePath === 'string' ? raw.claudePath : '',
  };
  for (const provider of PROVIDERS) {
    const flat = raw[`${provider.replace(/-([a-z])/g, (_, c) => c.toUpperCase())}Model`];
    const value = models[provider] ?? flat;
    view.models[provider] = typeof value === 'string' && value ? value : MODEL_DEFAULTS[provider];
  }
  const compatBase = baseUrls['openai-compat'] ?? raw.baseUrl;
  view.baseUrls['openai-compat'] = typeof compatBase === 'string' ? compatBase : '';
  for (const provider of KEY_PROVIDERS) {
    const info = keys[provider];
    view.keys[provider] = info && typeof info === 'object'
      ? { set: !!info.set, source: info.source === 'env' ? 'env' : 'file',
          fingerprint: typeof info.fingerprint === 'string' ? info.fingerprint : '' }
      : { set: false, source: 'file', fingerprint: '' };
  }
  return view;
}

/**
 * Build the POST /settings body. `secrets` maps provider id → plaintext key and
 * only contains providers whose password field was actually filled in.
 * @param {ReturnType<typeof readSettings>} view
 * @param {Record<string, string>} secrets
 */
function buildSettingsPatch(view, secrets) {
  const body = {
    provider: view.provider,
    models: { ...view.models },
    baseUrls: { ...view.baseUrls },
    codexPath: view.codexPath,
    claudePath: view.claudePath,
  };
  if (Object.keys(secrets).length > 0) body.keys = secrets;
  return body;
}

// ------------------------------------------------------------------ key state

/** Render `set · SHA-256 <first 8 hex>` — never any part of the key itself. */
function renderKeyState(provider, info) {
  const el = $(`keystate-${provider}`);
  if (!el) return;
  if (!info.set) { el.textContent = 'No key stored.'; return; }
  const fingerprint = String(info.fingerprint).replace(/[^0-9a-f]/gi, '').slice(0, 8);
  const source = info.source === 'env' ? ' (from environment)' : '';
  el.textContent = fingerprint
    ? `set · SHA-256 ${fingerprint}${source} — type a new key to replace it`
    : `set${source} — type a new key to replace it`;
}

// --------------------------------------------------------------------- health

function setHealth(state, text, detail) {
  $('health-dot').dataset.state = state;
  $('health-text').textContent = text;
  $('health-detail').textContent = detail || '';
}

/** Turn a BridgeError (or anything else) into a user-facing health line. */
function healthFromError(error, port) {
  const code = error && error.code;
  if (code === ERR.UNREACHABLE) {
    return ['bad', 'Bridge not reachable',
      `Nothing is listening on 127.0.0.1:${port}. Start it with "npm run bridge".`];
  }
  if (code === ERR.TIMEOUT) return ['bad', 'Bridge timed out', 'The bridge did not answer in time.'];
  if (code === ERR.INTERRUPTED) return ['warn', 'Check interrupted', 'The background was restarted — re-check.'];
  if (code === ERR.HTTP && (error.status === 401 || error.status === 403)) {
    return ['warn', 'Running, but unpaired', 'The bridge rejected the pairing token.'];
  }
  if (code === ERR.HTTP) return ['bad', `Bridge error (HTTP ${error.status})`, String(error.message || '')];
  return ['bad', 'Bridge check failed', String((error && error.message) || error)];
}

let latestHealth = null;

/** Re-check /health and repaint both the dot and the provider-ready banner. */
async function refreshHealth() {
  try {
    await runHealthCheck();
  } finally {
    renderProviderReady();
  }
}

async function runHealthCheck() {
  setHealth('unknown', 'Checking…', '');
  const { bridgePort } = await getPrefs();
  try {
    // One-shot ping: confirms the background is alive before blaming the bridge.
    // Promise-style sendMessage works on both Firefox and Chrome (MV3).
    const pong = await api.runtime.sendMessage({ type: MSG.BG_PING });
    if (!pong || pong.ok !== true) throw new Error('background did not answer');
  } catch (error) {
    latestHealth = null;
    setHealth('bad', 'Extension background not responding', String(error.message || error));
    return;
  }
  try {
    const data = await bridgeGet(ROUTES.HEALTH);
    latestHealth = data && typeof data === 'object' ? data : null;
    if (!latestHealth || latestHealth.ok !== true) {
      setHealth('warn', 'Unexpected bridge answer', 'The /health response was not recognised.');
      return;
    }
    const version = typeof latestHealth.version === 'string' ? ` v${latestHealth.version}` : '';
    if (!latestHealth.paired) {
      setHealth('warn', `Running, but unpaired${version}`,
        'The bridge answered but did not accept a token. Paste the pairing token above.');
      return;
    }
    const provider = String(latestHealth.provider ?? 'unknown');
    const model = String(latestHealth.model ?? '');
    const graded = Number.isFinite(latestHealth.gradedCount) ? `${latestHealth.gradedCount} graded` : '';
    const parts = [provider, model, graded].filter(Boolean).join(' · ');
    if (latestHealth.providerReady === false) {
      setHealth('warn', `Paired${version} — provider not ready`,
        `${parts}${latestHealth.reason ? ` — ${String(latestHealth.reason)}` : ''}`);
      return;
    }
    setHealth('ok', `Connected${version}`, parts);
  } catch (error) {
    latestHealth = null;
    const [state, text, detail] = healthFromError(error, bridgePort);
    setHealth(state, text, detail);
  }
}

function renderProviderReady() {
  const el = $('provider-ready');
  const notReady = latestHealth && latestHealth.paired && latestHealth.providerReady === false;
  show(el, !!notReady);
  if (notReady) {
    el.textContent = latestHealth.reason
      ? `Provider not ready: ${String(latestHealth.reason)}`
      : 'Provider not ready.';
  }
}

// ------------------------------------------------------------------ clipboard

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to the legacy path */ }
  const area = document.createElement('textarea');
  try {
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

function wireCopyButtons() {
  for (const button of document.querySelectorAll('.copy')) {
    button.addEventListener('click', async () => {
      const source = $(button.dataset.copy);
      if (!source) return;
      const done = await copyText(source.textContent);
      const previous = button.textContent;
      button.textContent = done ? 'Copied' : 'Press ⌘C';
      setTimeout(() => { button.textContent = previous; }, 1200);
    });
  }
}

// -------------------------------------------------------------- firefox grant

async function detectFirefox() {
  if (typeof api.runtime.getBrowserInfo !== 'function') return false;
  try {
    const info = await api.runtime.getBrowserInfo();
    return !info || !info.name || /firefox/i.test(info.name);
  } catch {
    return true; // getBrowserInfo only exists on Gecko
  }
}

async function refreshPermissionRow(isFirefox) {
  const row = $('perm-row');
  if (!isFirefox || !api.permissions || typeof api.permissions.contains !== 'function') {
    show(row, false);
    return;
  }
  let granted = true;
  try {
    granted = await api.permissions.contains(LOOPBACK_ORIGINS);
  } catch {
    granted = true; // never nag when we cannot tell
  }
  show(row, !granted);
}

function wirePermissionButton() {
  $('perm-btn').addEventListener('click', () => {
    // permissions.request must be called synchronously inside the user gesture:
    // no await may precede it.
    const request = api.permissions.request(LOOPBACK_ORIGINS);
    Promise.resolve(request)
      .then((granted) => {
        show($('perm-row'), !granted);
        if (granted) refreshHealth();
      })
      .catch(() => {});
  });
}

// ---------------------------------------------------------------- prefs panel

const clampNumber = (value, min, max, fallback) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
};

const round05 = (value) => Math.round(value * 2) / 2;

function prefsStatus(message, tone) {
  const el = $('prefs-status');
  el.textContent = message;
  if (tone) el.dataset.tone = tone; else delete el.dataset.tone;
  if (message) setTimeout(() => { if (el.textContent === message) el.textContent = ''; }, 1800);
}

function renderPrefs(prefs) {
  $('port').value = String(prefs.bridgePort);
  $('token').value = prefs.bridgeToken;
  $('threshold').value = String(prefs.threshold);
  $('threshold-out').textContent = prefs.threshold.toFixed(1);
  $('good').value = String(prefs.goodScore);
  $('good-out').textContent = prefs.goodScore.toFixed(1);
  $('autograde').value = String(prefs.autoGradeCount);
  $('hide-shorts').checked = prefs.hideShorts;
  $('watch-panel').checked = prefs.showWatchPanel;
  $('factcheck').checked = prefs.factcheckEnabled;
}

async function savePrefs(patch) {
  const prefs = await setPrefs(patch);
  renderPrefs(prefs);
  prefsStatus('Saved', 'ok');
  return prefs;
}

function wirePrefs() {
  $('port').addEventListener('change', async () => {
    const port = Math.round(clampNumber($('port').value, 1, 65535, DEFAULT_PREFS.bridgePort));
    await savePrefs({ bridgePort: port });
    refreshHealth();
  });

  $('token').addEventListener('change', async () => {
    await savePrefs({ bridgeToken: $('token').value.trim() });
    refreshHealth();
  });

  $('token-show').addEventListener('change', () => {
    $('token').type = $('token-show').checked ? 'text' : 'password';
  });

  // goodScore >= threshold is enforced in both directions: raising the threshold
  // pushes goodScore up, lowering goodScore snaps it back to the threshold.
  $('threshold').addEventListener('input', () => {
    $('threshold-out').textContent = Number($('threshold').value).toFixed(1);
  });
  $('threshold').addEventListener('change', async () => {
    const threshold = round05(clampNumber($('threshold').value, 1, 10, DEFAULT_PREFS.threshold));
    const current = await getPrefs();
    await savePrefs({ threshold, goodScore: Math.max(threshold, current.goodScore) });
  });

  $('good').addEventListener('input', () => {
    $('good-out').textContent = Number($('good').value).toFixed(1);
  });
  $('good').addEventListener('change', async () => {
    const current = await getPrefs();
    const goodScore = Math.max(current.threshold,
      round05(clampNumber($('good').value, 1, 10, DEFAULT_PREFS.goodScore)));
    await savePrefs({ goodScore });
  });

  $('autograde').addEventListener('change', async () => {
    const autoGradeCount = Math.round(
      clampNumber($('autograde').value, 0, 60, DEFAULT_PREFS.autoGradeCount));
    await savePrefs({ autoGradeCount });
  });

  $('hide-shorts').addEventListener('change', () => savePrefs({ hideShorts: $('hide-shorts').checked }));
  $('watch-panel').addEventListener('change', () => savePrefs({ showWatchPanel: $('watch-panel').checked }));
  $('factcheck').addEventListener('change', () => savePrefs({ factcheckEnabled: $('factcheck').checked }));
}

// ------------------------------------------------------------- provider panel

/** @type {ReturnType<typeof readSettings>} */
let settingsView = readSettings(null);

function providerStatus(message, tone) {
  const el = $('provider-status');
  el.textContent = message;
  if (tone) el.dataset.tone = tone; else delete el.dataset.tone;
}

/** Fact-check needs live web search, which only the CLI providers have. */
function applyFactcheckAvailability() {
  const cli = CLI_PROVIDERS.has(settingsView.provider);
  $('factcheck').disabled = !cli;
  show($('factcheck-note'), !cli);
}

function markActiveProvider() {
  for (const card of document.querySelectorAll('.prov')) {
    card.classList.toggle('is-active', card.dataset.provider === settingsView.provider);
  }
  applyFactcheckAvailability();
}

function renderSettings() {
  const radio = document.querySelector(`input[name="provider"][value="${settingsView.provider}"]`);
  if (radio) radio.checked = true;
  for (const provider of PROVIDERS) {
    const field = $(`model-${provider}`);
    if (field) {
      field.value = settingsView.models[provider] || '';
      field.placeholder = MODEL_DEFAULTS[provider] || 'model id';
    }
  }
  $('baseurl-openai-compat').value = settingsView.baseUrls['openai-compat'] || '';
  $('codex-path').value = settingsView.codexPath;
  $('claude-path').value = settingsView.claudePath;
  for (const provider of KEY_PROVIDERS) {
    $(`key-${provider}`).value = '';
    renderKeyState(provider, settingsView.keys[provider]);
  }
  markActiveProvider();
}

async function loadSettings() {
  try {
    const data = await bridgeGet(ROUTES.SETTINGS);
    settingsView = readSettings(data);
    renderSettings();
    providerStatus('');
  } catch (error) {
    renderSettings();
    providerStatus('Could not load settings from the bridge.', 'bad');
    void error;
  }
}

function collectFromForm() {
  const selected = document.querySelector('input[name="provider"]:checked');
  const view = {
    provider: selected && PROVIDERS.includes(selected.value) ? selected.value : settingsView.provider,
    models: {},
    baseUrls: { 'openai-compat': $('baseurl-openai-compat').value.trim() },
    keys: settingsView.keys,
    codexPath: $('codex-path').value.trim(),
    claudePath: $('claude-path').value.trim(),
  };
  for (const provider of PROVIDERS) {
    const field = $(`model-${provider}`);
    const value = field ? field.value.trim() : '';
    view.models[provider] = value || MODEL_DEFAULTS[provider];
  }
  const secrets = {};
  for (const provider of KEY_PROVIDERS) {
    const value = $(`key-${provider}`).value.trim();
    if (value) secrets[provider] = value;
  }
  return { view, secrets };
}

async function saveSettings() {
  const { view, secrets } = collectFromForm();
  providerStatus('Saving…');
  try {
    const data = await bridgePost(ROUTES.SETTINGS, buildSettingsPatch(view, secrets));
    settingsView = readSettings(data);
    renderSettings();
    providerStatus('Saved', 'ok');
    refreshHealth();
  } catch (error) {
    // Clear the password fields anyway: a failed save must not leave plaintext
    // sitting in the DOM.
    for (const provider of KEY_PROVIDERS) $(`key-${provider}`).value = '';
    providerStatus(`Save failed: ${String((error && error.message) || error)}`, 'bad');
  }
}

function wireProviderPanel() {
  for (const radio of document.querySelectorAll('input[name="provider"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        settingsView = { ...settingsView, provider: radio.value };
        markActiveProvider();
      }
    });
  }
  $('provider-save').addEventListener('click', saveSettings);
}

// ----------------------------------------------------------------------- init

async function init() {
  renderPrefs(await getPrefs());
  wirePrefs();
  wireProviderPanel();
  wireCopyButtons();
  wirePermissionButton();
  $('health-refresh').addEventListener('click', refreshHealth);
  const isFirefox = await detectFirefox();
  await refreshPermissionRow(isFirefox);
  await refreshHealth();
  await loadSettings();
}

init().catch((error) => {
  setHealth('bad', 'Options failed to initialise', String((error && error.message) || error));
});

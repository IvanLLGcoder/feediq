// Browser-action popup: enable toggle, bridge health dot, chip-band readout,
// options link. Like the options page it reaches the bridge only through the
// background port (SPEC invariant 5).

import { getPrefs, onPrefsChanged, setPrefs } from '../shared/prefs.js';
import { ERR, MSG, ROUTES } from '../shared/messages.js';
import { bridgeGet } from '../shared/bridge-client.js';

const api = globalThis.browser ?? chrome;

const $ = (id) => document.getElementById(id);

function setStatus(state, text, detail) {
  $('dot').dataset.state = state;
  $('status').textContent = text;
  $('detail').textContent = detail || '';
}

function renderPrefs(prefs) {
  $('enabled').checked = prefs.enabled;
  $('enabled-label').textContent = prefs.enabled ? 'On' : 'Off';
  $('band-low').textContent = `< ${prefs.threshold.toFixed(1)}`;
  $('band-good').textContent = `${prefs.goodScore.toFixed(1)}`;
}

async function refreshHealth() {
  setStatus('unknown', 'Checking…', '');
  const { bridgePort } = await getPrefs();
  try {
    const pong = await api.runtime.sendMessage({ type: MSG.BG_PING });
    if (!pong || pong.ok !== true) throw new Error('background did not answer');
  } catch {
    setStatus('bad', 'Background asleep', 'Reload the extension.');
    return;
  }
  try {
    const data = await bridgeGet(ROUTES.HEALTH);
    if (!data || data.ok !== true) {
      setStatus('warn', 'Unexpected answer', 'The bridge replied with an unknown shape.');
      return;
    }
    if (!data.paired) {
      setStatus('warn', 'Unpaired', 'Paste the pairing token in Options.');
      return;
    }
    if (data.providerReady === false) {
      setStatus('warn', 'Provider not ready', String(data.reason ?? ''));
      return;
    }
    const model = String(data.model ?? '');
    const graded = Number.isFinite(data.gradedCount) ? `${data.gradedCount} graded` : '';
    setStatus('ok', 'Connected', [model, graded].filter(Boolean).join(' · '));
  } catch (error) {
    const code = error && error.code;
    if (code === ERR.UNREACHABLE) setStatus('bad', 'Bridge offline', `Nothing on 127.0.0.1:${bridgePort}.`);
    else if (code === ERR.TIMEOUT) setStatus('bad', 'Bridge timed out', '');
    else if (code === ERR.HTTP && (error.status === 401 || error.status === 403)) {
      setStatus('warn', 'Unpaired', 'The bridge rejected the pairing token.');
    } else setStatus('bad', 'Bridge error', String((error && error.message) || error));
  }
}

async function init() {
  renderPrefs(await getPrefs());

  $('enabled').addEventListener('change', async () => {
    renderPrefs(await setPrefs({ enabled: $('enabled').checked }));
  });

  $('open-options').addEventListener('click', () => {
    if (typeof api.runtime.openOptionsPage === 'function') api.runtime.openOptionsPage();
    else window.open(api.runtime.getURL('options/options.html'), '_blank');
    window.close();
  });

  // Keeps the readout honest if the options page is edited alongside the popup.
  onPrefsChanged((prefs) => renderPrefs(prefs));

  await refreshHealth();
}

init().catch((error) => setStatus('bad', 'Popup failed', String((error && error.message) || error)));

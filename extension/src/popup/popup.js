/** Extension popup adapter for the platform-free popup controller. */

import { createPopupController } from '../settings/controller.js';

const byId = (id) => document.getElementById(id);

/** Start the popup surface after its platform runtime has been installed. */
export function startPopup() {
  const view = {
    renderPrefs(prefs) {
      byId('enabled').checked = prefs.enabled;
      byId('enabled-label').textContent = prefs.enabled ? 'On' : 'Off';
      byId('band-low').textContent = `< ${prefs.threshold.toFixed(1)}`;
      byId('band-good').textContent = prefs.goodScore.toFixed(1);
    },
    setHealth(state, text, detail) {
      byId('dot').dataset.state = state;
      byId('status').textContent = text;
      byId('detail').textContent = detail || '';
    },
    onEnabled(handler) {
      byId('enabled').addEventListener('change', () => handler(byId('enabled').checked));
    },
    onOpenSettings(handler) { byId('open-options').addEventListener('click', handler); },
    close() { window.close(); },
  };
  createPopupController(view).start().catch((error) => {
    view.setHealth('bad', 'Popup failed', String((error && error.message) || error));
  });
}

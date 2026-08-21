/** Extension settings-page adapter. Shared behavior lives in settings/controller.js. */

import { createSettingsController } from '../settings/controller.js';
import { createSettingsView } from '../settings/view.js';

const api = () => globalThis.browser ?? globalThis.chrome;

const PERMISSIONS = Object.freeze([
  { id: 'loopback', name: 'Loopback bridge', origin: 'http://127.0.0.1/*' },
  { id: 'youtube', name: 'YouTube', origin: '*://www.youtube.com/*' },
]);

/** @returns {Promise<boolean>} */
async function isFirefox() {
  const runtime = api()?.runtime;
  if (!runtime || typeof runtime.getBrowserInfo !== 'function') return false;
  try {
    const info = await runtime.getBrowserInfo();
    return !info?.name || /firefox/i.test(info.name);
  } catch {
    return true;
  }
}

/** Extension-only permission adapter injected into the neutral controller. */
export function createPermissionAdapter() {
  return {
    entries: PERMISSIONS,
    available: isFirefox,
    contains(origin) { return api().permissions.contains({ origins: [origin] }); },
    request(origin) { return api().permissions.request({ origins: [origin] }); },
  };
}

/** Start the options surface after its platform runtime has been installed. */
export function startOptions() {
  const mount = document.getElementById('settings-root');
  if (!mount) throw new Error('settings mount is missing');
  const view = createSettingsView(document, { includePermissions: true, includeCommands: true });
  mount.replaceChildren(view.element);
  const controller = createSettingsController(view, { permissions: createPermissionAdapter() });
  controller.start().catch((error) => {
    view.setHealth('bad', 'Options failed to initialise', String((error && error.message) || error));
  });
}

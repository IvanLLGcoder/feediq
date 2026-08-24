/** Safari userscript entry: installs the runtime, in-page settings, then content. */

import contentCss from 'fiq:content-css';
import settingsCss from './settings.css';
import { startContent } from '../content/main.js';
import { installClientRuntime } from '../runtime/client-runtime.js';
import {
  addUserscriptStyle,
  missingUserscriptApis,
  setUserscriptSurface,
  userscriptRuntime,
} from '../runtime/userscript-runtime.js';
import { createSettingsController } from '../settings/controller.js';
import { createSettingsView } from '../settings/view.js';
import { syncGearVisibility } from './gear.js';
import { restoreModalFocus, trapModalTab } from './modal.js';
import { runUserscriptStartup } from './startup.js';

/** Display one fatal startup message without depending on userscript styling. */
function showStartupFailure(message) {
  const notice = document.createElement('div');
  notice.className = 'fiq-userscript-message';
  notice.setAttribute('role', 'alert');
  notice.textContent = message;
  notice.style.position = 'fixed';
  notice.style.zIndex = '2147483647';
  notice.style.right = '18px';
  notice.style.bottom = '18px';
  notice.style.maxWidth = '420px';
  notice.style.padding = '12px 14px';
  notice.style.borderRadius = '9px';
  notice.style.background = '#7b1b24';
  notice.style.color = '#fff';
  (document.body || document.documentElement).appendChild(notice);
}

/** Build and mount the gear, accessible modal, and shared settings view. */
function mountUserscriptSurface() {
  const host = document.createElement('div');
  host.className = 'fiq-userscript-host';
  host.setAttribute('data-fiq-userscript-host', '1');

  const gear = document.createElement('button');
  gear.className = 'fiq-userscript-gear';
  gear.type = 'button';
  gear.setAttribute('aria-label', 'Open FeedIQ settings');
  gear.setAttribute('aria-expanded', 'false');
  gear.textContent = '⚙';
  const badge = document.createElement('span');
  badge.className = 'fiq-userscript-badge';
  badge.hidden = true;
  badge.setAttribute('aria-label', 'FeedIQ has an error');
  gear.appendChild(badge);

  const overlay = document.createElement('div');
  overlay.className = 'fiq-userscript-overlay';
  overlay.hidden = true;
  const dialog = document.createElement('section');
  dialog.className = 'fiq-userscript-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('tabindex', '-1');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'fiq-userscript-dialog-title');
  const head = document.createElement('header');
  head.className = 'fiq-userscript-dialog-head';
  const title = document.createElement('h1');
  title.id = 'fiq-userscript-dialog-title';
  title.className = 'fiq-userscript-dialog-title';
  title.textContent = 'FeedIQ settings';
  const close = document.createElement('button');
  close.className = 'fiq-userscript-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Close settings');
  close.textContent = '×';
  head.append(title, close);
  const body = document.createElement('div');
  body.className = 'fiq-userscript-dialog-body';
  const view = createSettingsView(document, { includePermissions: false, includeCommands: true });
  body.appendChild(view.element);
  dialog.append(head, body);
  overlay.appendChild(dialog);
  host.append(gear, overlay);

  let opener = null;
  const open = () => {
    if (overlay.hidden) opener = document.activeElement;
    overlay.hidden = false;
    gear.setAttribute('aria-expanded', 'true');
    view.focusFirst();
  };
  const shut = () => {
    if (overlay.hidden) return;
    overlay.hidden = true;
    gear.setAttribute('aria-expanded', 'false');
    restoreModalFocus(opener, gear);
    opener = null;
  };
  gear.addEventListener('click', open);
  close.addEventListener('click', shut);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) shut(); });
  document.addEventListener('keydown', (event) => {
    if (overlay.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      shut();
      return;
    }
    trapModalTab(event, dialog, document.activeElement);
  });

  const remount = () => {
    if (!host.isConnected && document.body) document.body.appendChild(host);
    // Re-checked on every mutation: YouTube's SPA navigations do not always
    // fire yt-navigate-finish, and the DOM always changes when the page does.
    syncGearVisibility(gear);
  };
  remount();
  const observer = new MutationObserver(remount);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('yt-navigate-finish', () => syncGearVisibility(gear));

  setUserscriptSurface({
    openSettings: open,
    reportError(message) {
      badge.hidden = false;
      view.setLastError(message);
    },
  });
  createSettingsController(view).start().catch((error) => {
    userscriptRuntime.reportClientError(error, 'Settings');
  });
}

runUserscriptStartup({
  missing: missingUserscriptApis(),
  installRuntime: () => installClientRuntime(userscriptRuntime),
  installStyle: () => addUserscriptStyle(`${contentCss}\n${settingsCss}`),
  mount: mountUserscriptSurface,
  startContent,
  fail: showStartupFailure,
});

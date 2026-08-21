/* Watch Later as a WEAK interest signal.
 *
 * Only ADD clicks are observed — the Watch Later playlist itself is NEVER read,
 * so existing saves stay private and untouched. Covered paths: the tile hover
 * clock overlay, the three-dot "Save to Watch Later" menu item (dropdowns
 * render detached from their tile, so the last menu source is remembered for
 * 30 s), and the watch-page save dialog. Everything is best effort: a miss just
 * means one fewer hint, never a broken page.
 */

import { bridgePost } from '../runtime/client-runtime.js';
import { ROUTES, TIMEOUTS } from '../shared/protocol.js';
import { TILE_SELECTOR, cleanText, CAPS } from './chips.js';

/** Localized "watch later" labels. */
export const WATCH_LATER_RE = /watch later|(à |a )?regarder plus tard|смотреть позже|ver más tarde|später ansehen/i;
/** Removal wording that must never be reported as an add. */
export const WATCH_LATER_REMOVE_RE = /remove|retirer|supprimer|удалить|quitar|entfernen/i;
/** How long a three-dot menu stays attributable to the tile it was opened from. */
export const MENU_SOURCE_TTL_MS = 30000;

/**
 * @param {?Element} el
 * @returns {string} the clickable's accessible label + text, bounded
 */
export function labelOf(el) {
  if (!el) return '';
  const attrs = `${el.getAttribute('aria-label') || el.getAttribute('title') || ''} `;
  return (attrs + (el.textContent || '')).slice(0, 160);
}

/**
 * Pure predicate: does this label mean "add to Watch Later"?
 * @param {string} label
 * @returns {boolean}
 */
export function isWatchLaterAdd(label) {
  const s = String(label || '');
  return WATCH_LATER_RE.test(s) && !WATCH_LATER_REMOVE_RE.test(s);
}

/** Watch Later metadata sent as the weak interest signal. */
export function interestPayload(info) {
  return {
    videoId: info.id,
    title: cleanText(info.title, CAPS.title) || null,
    channel: cleanText(info.channel, CAPS.channel) || null,
  };
}

/**
 * Install the click observer.
 * @param {{getTileInfo: (tile: Element) => ?{id: string, title: ?string, channel?: ?string},
 *          getWatchInfo: () => ?{id: string, title: ?string, channel?: ?string}}} deps
 * @returns {() => void} uninstall
 */
export function installInterestObserver({ getTileInfo, getWatchInfo }) {
  const sent = new Set();
  let menuSource = null; // {tile, at}

  const report = (info) => {
    if (!info || !info.id || sent.has(info.id)) return;
    sent.add(info.id);
    bridgePost(
      ROUTES.INTEREST,
      interestPayload(info),
      { timeoutMs: TIMEOUTS.interest },
    ).catch(() => sent.delete(info.id));
  };

  const onClick = (event) => {
    try {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      // three-dot menu: remember which tile opened it (the popup is detached)
      const menuButton = target.closest(
        'ytd-menu-renderer yt-icon-button, ytd-menu-renderer button');
      if (menuButton) {
        const tile = menuButton.closest(TILE_SELECTOR);
        if (tile) menuSource = { tile, at: Date.now() };
        return;
      }

      // tile hover clock overlay
      const overlay = target.closest(
        'ytd-thumbnail-overlay-toggle-button-renderer, [role="button"][aria-label], button[aria-label]');
      if (overlay && isWatchLaterAdd(labelOf(overlay))) {
        const tile = overlay.closest(TILE_SELECTOR);
        if (tile) {
          report(getTileInfo(tile));
          return;
        }
      }

      // dropdown menu item or save-dialog playlist row
      const item = target.closest(
        'ytd-menu-service-item-renderer, tp-yt-paper-item, yt-list-item-view-model,'
        + ' [role="menuitem"], [role="option"], ytd-playlist-add-to-option-renderer, [role="checkbox"]');
      if (!item || !isWatchLaterAdd(labelOf(item))) return;
      if (menuSource && Date.now() - menuSource.at < MENU_SOURCE_TTL_MS) {
        report(getTileInfo(menuSource.tile));
      } else {
        report(getWatchInfo());
      }
    } catch { /* detection must never break the page */ }
  };

  document.addEventListener('click', onClick, { capture: true, passive: true });
  return () => document.removeEventListener('click', onClick, true);
}

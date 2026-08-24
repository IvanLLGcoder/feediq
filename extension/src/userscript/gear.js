/**
 * The in-page settings gear belongs to the feed. On a watch page (and so in
 * full-screen playback) it would sit over the player, so it is hidden there;
 * settings stay reachable through chip and offline-notice clicks.
 */

import { onFeedPage } from '../content/scanner.js';

/**
 * Show the gear on home and `/feed/*` pages only.
 * @param {{hidden:boolean}} gear
 * @returns {boolean} whether the gear is now visible
 */
export function syncGearVisibility(gear) {
  const hidden = !onFeedPage();
  if (gear.hidden !== hidden) gear.hidden = hidden;
  return !hidden;
}

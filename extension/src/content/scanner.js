/* Feed / sidebar scanning.
 *
 * Everything here is DOM-read-only except the chip bookkeeping it delegates to
 * chips.js: the scan marks tiles it has processed (`data-fiq-seen`), hands new
 * ones to the caller's `processTile`, and — because Polymer recycles tile nodes
 * across navigations, rebinding a different video onto DOM that still carries
 * our chip — revalidates chip<->href on EVERY scan before anything else.
 *
 * Selectors are inventoried from the reference prototype and kept redundant on
 * purpose: YouTube ships several tile layouts at once (modern lockups, legacy
 * renderers) and a missing selector must degrade to "no chip", never to a
 * wrong chip.
 */

import {
  TILE_SELECTOR, cleanText, CAPS, HOST_POSITION_ATTR, detachChip, isLiveTile,
  releaseHostPosition, tileVideoId, videoIdFromHref,
} from './chips.js';

/** Home / subscriptions feed tiles. */
export const FEED_TILE_SELECTOR = 'ytd-rich-item-renderer';

/** Watch-page related column (modern first, legacy id as fallback). */
export const SIDEBAR_CONTAINER_SELECTOR =
  'ytd-watch-next-secondary-results-renderer, #related';

/** Related-column tiles: modern lockup view models + legacy compact tiles. */
export const SIDEBAR_TILE_SELECTOR = 'yt-lockup-view-model, ytd-compact-video-renderer';

/** Attribute-only Polymer recycling must wake the existing 700 ms throttle. */
export const SCAN_MUTATION_OPTIONS = Object.freeze({
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['href', 'title', 'aria-label', 'overlay-style'],
});

/**
 * Invalidate the tile binding touched by a relevant attribute rewrite, then
 * invoke the caller's throttled scheduler once for the whole mutation batch.
 * @param {MutationRecord[]} records
 * @param {() => void} schedule
 * @returns {boolean} whether a scan was requested
 */
export function handleScanMutations(records, schedule) {
  let relevant = false;
  for (const record of records || []) {
    if (record && record.type === 'childList') {
      relevant = true;
      continue;
    }
    if (!record || record.type !== 'attributes') continue;
    const target = record.target;
    const tile = target && typeof target.closest === 'function'
      ? target.closest(TILE_SELECTOR)
      : null;
    if (!tile) continue;
    // Revalidation needs the OLD marker to detect href/live rebinding. A title
    // rewrite for the same id is metadata-only, so clear the marker to make
    // the normal scan refresh the record's title/channel fields.
    if (record.attributeName === 'title' && tile.dataset.fiqSeen === tileBinding(tile)) {
      delete tile.dataset.fiqSeen;
    }
    relevant = true;
  }
  if (relevant) schedule();
  return relevant;
}

const SHORTS_LINK_SELECTOR = 'a[href*="/shorts/"]';
const DURATION_SELECTOR =
  'ytd-thumbnail-overlay-time-status-renderer, [class*="time-status"], [class*="badge-shape"]';
const TITLE_SELECTOR = '#video-title, h3, [class*="__title"], a[title]';
const CHANNEL_SELECTOR = 'ytd-channel-name a, ytd-channel-name yt-formatted-string,'
  + ' yt-content-metadata-view-model a, [class*="metadata-text"]';
const WATCH_TITLE_SELECTOR = 'ytd-watch-metadata h1, #title h1, h1[class*="title"]';
const WATCH_CHANNEL_SELECTOR =
  'ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a, ytd-channel-name#channel-name a';

/**
 * "1:02:03" -> 3723. Returns null for anything that is not a timestamp (live
 * badges, "SPONSORED", locale words): a guessed duration would poison the
 * words-per-minute evidence the rubric is calibrated on.
 * @param {?string} text
 * @returns {?number}
 */
export function tsToSec(text) {
  const s = String(text || '').trim();
  if (!/^\d+(:\d{1,2})+$/.test(s)) return null;
  const secs = s.split(':').reduce((acc, part) => acc * 60 + (Number(part) || 0), 0);
  return Number.isFinite(secs) && secs > 0 ? secs : null;
}

/**
 * First matching element's collapsed text.
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {?string}
 */
export function textOf(root, selector) {
  const node = root && root.querySelector ? root.querySelector(selector) : null;
  if (!node) return null;
  const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
  return text || null;
}

/**
 * Read the video a tile currently points at.
 * @param {Element} tile
 * @returns {?{id: string, title: ?string, channel: ?string, durationSec: ?number}}
 */
export function tileInfo(tile) {
  if (!tile || tile.querySelector('ytd-ad-slot-renderer')) return null;
  const id = tileVideoId(tile);
  if (!id) return null;
  const duration = textOf(tile, DURATION_SELECTOR);
  if (duration && /sponsor/i.test(duration)) return null;
  return {
    id,
    title: cleanText(textOf(tile, TITLE_SELECTOR), CAPS.title) || null,
    channel: cleanText(textOf(tile, CHANNEL_SELECTOR), CAPS.channel) || null,
    durationSec: tsToSec(duration),
  };
}

/** @returns {boolean} home or /feed/* — the only pages that auto-grade. */
export function onFeedPage() {
  return location.pathname === '/' || location.pathname.startsWith('/feed/');
}

/** @returns {boolean} */
export function onWatchPage() {
  return location.pathname === '/watch';
}

/** @returns {?string} the video id of the open watch page. */
export function watchVideoId() {
  if (!onWatchPage()) return null;
  return videoIdFromHref(location.search);
}

/**
 * "PT1H2M3S" -> 3723. YouTube's watch-page microformat carries the canonical
 * duration in this ISO-8601 form. Returns null for anything else: a guessed
 * duration would poison the words-per-minute evidence.
 * @param {?string} value
 * @returns {?number}
 */
export function isoDurationToSec(value) {
  const m = /^P(?:\d+D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/
    .exec(String(value || '').trim().toUpperCase());
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  const secs = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  return Number.isFinite(secs) && secs > 0 ? Math.round(secs) : null;
}

/**
 * Duration of the open watch page's video.
 *
 * The microformat `<meta itemprop="duration">` is preferred because it always
 * describes the CANONICAL video; the `<video>` element is the fallback and is
 * only trusted once its metadata has loaded (it reports the ad's length while
 * one is playing, and NaN before that).
 * @returns {?number}
 */
export function watchDurationSec() {
  const meta = document.querySelector('meta[itemprop="duration"], meta[itemprop="videoDuration"]');
  const fromMeta = meta && isoDurationToSec(meta.getAttribute('content'));
  if (fromMeta) return fromMeta;
  const video = document.querySelector('.html5-main-video, video');
  const raw = video ? Number(video.duration) : NaN;
  if (!Number.isFinite(raw) || raw <= 0) return null;
  // An ad is playing over the real video: its duration is not this video's.
  if (document.querySelector('.ad-showing, .ytp-ad-player-overlay')) return null;
  return Math.round(raw);
}

/**
 * Title/channel/duration of the open watch page, for grade requests and the
 * interest signal. Falls back to document.title, which YouTube updates on
 * navigation.
 * @returns {?{id: string, title: ?string, channel: ?string, durationSec: ?number}}
 */
export function watchInfo() {
  const id = watchVideoId();
  if (!id) return null;
  const heading = textOf(document, WATCH_TITLE_SELECTOR)
    || (document.title || '').replace(/ - YouTube$/, '').trim() || null;
  return {
    id,
    title: cleanText(heading, CAPS.title) || null,
    channel: cleanText(textOf(document, WATCH_CHANNEL_SELECTOR), CAPS.channel) || null,
    durationSec: watchDurationSec(),
  };
}

/**
 * @param {?Element} tile
 * @returns {boolean} tile we must never chip (Shorts or a live stream)
 */
export function isSkippableTile(tile) {
  return !!tile && (!!tile.querySelector(SHORTS_LINK_SELECTOR) || isLiveTile(tile));
}

/** `data-fiq-seen` value for a tile we processed but did not chip. */
export const SKIP_MARK = '-';

/**
 * What a processed tile is currently bound to: its video id, or SKIP_MARK for
 * tiles we deliberately left alone (Shorts, lives, ads, tiles with no link).
 * @param {Element} tile
 * @returns {string}
 */
export function tileBinding(tile) {
  if (isSkippableTile(tile)) return SKIP_MARK;
  return tileVideoId(tile) || SKIP_MARK;
}

/**
 * chip<->href revalidation, run before every scan.
 *
 * Polymer recycles tile nodes across navigations, rebinding a different video
 * onto DOM that still carries `data-fiq-seen` and a chip closed over the OLD
 * id. `data-fiq-seen` stores the binding it was processed with, so one
 * comparison covers every case: rebound to another video, lost its link,
 * became a Short/live, or a hidden Short recycled into a normal video.
 * @param {{chipsById: Map<string, Set<Element>>, hideShorts: boolean}} ctx
 */
export function revalidateTiles(ctx) {
  for (const tile of document.querySelectorAll('[data-fiq-seen]')) {
    const bound = tileBinding(tile);
    const chip = tile.querySelector('.fiq-chip');
    if (tile.dataset.fiqSeen === bound) {
      // same video: drop a chip that somehow drifted off its tile
      if (chip && chip.dataset.fiqId !== bound) {
        detachChip(tile, chip, chip.dataset.fiqId, ctx.chipsById);
      }
      continue;
    }
    if (chip) detachChip(tile, chip, chip.dataset.fiqId, ctx.chipsById);
    delete tile.dataset.fiqSeen;
    tile.classList.remove('fiq-hidden');
  }
}

/**
 * Feed tiles: chip everything, auto-grade allowed (the budget lives in main).
 * @param {{processTile: (tile: Element, allowAuto: boolean) => void, hideShorts: boolean}} ctx
 */
export function scanFeed(ctx) {
  for (const tile of document.querySelectorAll(FEED_TILE_SELECTOR)) {
    if (tile.dataset.fiqSeen) continue;
    const bound = tileBinding(tile);
    tile.dataset.fiqSeen = bound;
    if (bound === SKIP_MARK) {
      if (ctx.hideShorts && isSkippableTile(tile)) tile.classList.add('fiq-hidden');
      continue;
    }
    ctx.processTile(tile, true);
  }
}

/**
 * Watch sidebar: chips from cache + button, never auto-grade. Skipped tiles
 * stay visible here — only the feed hides anything.
 * @param {{processTile: (tile: Element, allowAuto: boolean) => void}} ctx
 */
export function scanSidebar(ctx) {
  const column = document.querySelector(SIDEBAR_CONTAINER_SELECTOR);
  if (!column) return;
  for (const tile of column.querySelectorAll(SIDEBAR_TILE_SELECTOR)) {
    if (tile.dataset.fiqSeen) continue;
    const bound = tile.closest('ytd-ad-slot-renderer') ? SKIP_MARK : tileBinding(tile);
    tile.dataset.fiqSeen = bound;
    if (bound === SKIP_MARK) continue;
    ctx.processTile(tile, false);
  }
}

/**
 * One scan pass: revalidate, then chip whatever the current page shows.
 * @param {{processTile: (tile: Element, allowAuto: boolean) => void,
 *          chipsById: Map<string, Set<Element>>, hideShorts: boolean}} ctx
 */
export function scan(ctx) {
  revalidateTiles(ctx);
  if (onFeedPage()) scanFeed(ctx);
  if (onWatchPage()) scanSidebar(ctx);
}

/**
 * Remove every chip we injected (pref turned off / extension disabled).
 * @param {Map<string, Set<Element>>} chipsById
 */
export function removeAllChips(chipsById) {
  for (const wrap of document.querySelectorAll('.fiq-wrap')) wrap.remove();
  // The inline `position` we set on YouTube's own thumbnails goes back too:
  // disabling the extension must leave the page exactly as YouTube rendered it.
  for (const host of document.querySelectorAll(`[${HOST_POSITION_ATTR}]`)) {
    releaseHostPosition(host);
  }
  for (const tile of document.querySelectorAll('[data-fiq-seen]')) {
    delete tile.dataset.fiqSeen;
    tile.classList.remove('fiq-hidden');
  }
  chipsById.clear();
}

export { TILE_SELECTOR };

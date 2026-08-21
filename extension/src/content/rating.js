/* Rating UI: the four 1-10 axis rows (shared by the feed popover and the watch
 * panel), the optional comment box, and the POST /rate call. */

import { bridgePost } from '../runtime/client-runtime.js';
import { ROUTES, TIMEOUTS } from '../shared/protocol.js';
import { AXES, cleanText, CAPS } from './chips.js';
import { hideTip, placeNear, setTipSuppressed } from './tooltip.js';

/** Bridge cap for `comment`. */
export const COMMENT_MAX = 2000;

/**
 * Build a rating payload bound to the exact grade shown to the viewer. Older
 * bridges omit the identity trio; in that case the legacy payload is retained.
 * @param {string} videoId
 * @param {Record<string, number>} patch
 * @param {string} [comment]
 * @param {?object} [grade]
 * @returns {Record<string, any>}
 */
export function ratingBody(videoId, patch, comment, grade) {
  const body = { videoId, ...patch };
  if (grade && grade.gradeVersion != null && grade.transcriptVersion != null
      && typeof grade.contentHash === 'string' && grade.contentHash) {
    body.gradeVersion = grade.gradeVersion;
    body.transcriptVersion = grade.transcriptVersion;
    body.contentHash = grade.contentHash;
  }
  const text = (comment || '').trim();
  if (text) body.comment = text.slice(0, COMMENT_MAX);
  return body;
}

/**
 * Send one or more axis scores (and an optional comment) for a video.
 * @param {string} videoId
 * @param {Record<string, number>} patch axis -> 1..10
 * @param {string} [comment]
 * @param {?object} [grade] the grade currently displayed beside the controls
 * @returns {Promise<{ok: boolean, userScores: object}>}
 */
export function submitRating(videoId, patch, comment, grade) {
  return bridgePost(ROUTES.RATE, ratingBody(videoId, patch, comment, grade),
    { timeoutMs: TIMEOUTS.rate });
}

/**
 * Build the four axis rows. Every click hands (axis, n) to `onPick`; the
 * caller decides when to persist and calls `rehighlight` with the authoritative
 * userScores afterwards.
 * @param {?object} initial userScores to pre-fill from
 * @param {(axis: string, n: number) => void} onPick
 * @returns {{el: HTMLElement, rehighlight: (us: ?object) => void}}
 */
export function buildRatingRows(initial, onPick) {
  const wrap = document.createElement('div');
  const buttons = {};
  for (const ax of AXES) {
    const row = document.createElement('div');
    row.className = 'fiq-rate-row';
    const label = document.createElement('span');
    label.className = 'fiq-axis';
    label.textContent = ax.label;
    row.appendChild(label);
    buttons[ax.key] = [];
    for (let n = 1; n <= 10; n++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = String(n);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        // a focused button + Space would re-fire AND reach YouTube's hotkeys
        btn.blur();
        onPick(ax.key, n);
      });
      buttons[ax.key].push(btn);
      row.appendChild(btn);
    }
    wrap.appendChild(row);
  }
  const rehighlight = (us) => {
    for (const ax of AXES) {
      buttons[ax.key].forEach((btn, i) => {
        btn.classList.toggle('fiq-cur', !!us && us[ax.key] === i + 1);
      });
    }
  };
  rehighlight(initial);
  return { el: wrap, rehighlight };
}

/**
 * Optional free-text comment box. Saves on blur and on Cmd/Ctrl+Enter; Enter
 * alone inserts a newline. Keystrokes are kept away from YouTube's global
 * shortcuts.
 * @param {{placeholder?: string, onSave: (text: string) => void}} opts
 * @returns {{el: HTMLTextAreaElement, value: () => string, markSent: () => void}}
 */
export function buildCommentBox({ placeholder = '', onSave }) {
  const input = document.createElement('textarea');
  input.className = 'fiq-comment';
  input.placeholder = placeholder;
  input.maxLength = COMMENT_MAX;
  input.rows = 2;
  for (const type of ['click', 'mousedown', 'keydown', 'keyup', 'keypress']) {
    input.addEventListener(type, (e) => e.stopPropagation());
  }
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  });
  let sent = '';
  const save = () => {
    const text = input.value.trim();
    if (!text || text === sent) return;
    sent = text;
    onSave(text);
  };
  input.addEventListener('blur', save);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    }
  });
  return {
    el: input,
    value: () => input.value.trim(),
    /** Forget the last saved text so a failed save can be retried. */
    markSent: () => { sent = ''; },
  };
}

let popoverEl = null;
let popoverAnchor = null;

/** @returns {boolean} */
export function isRatePopoverOpen() {
  return !!popoverEl;
}

/** @param {?Element} anchor @returns {boolean} true when the popover belongs to this anchor */
export function isRatePopoverFor(anchor) {
  return !!popoverEl && popoverAnchor === anchor;
}

/** Close the rating popover, if open. */
export function closeRatePopover() {
  if (!popoverEl) return;
  popoverEl.remove();
  popoverEl = null;
  popoverAnchor = null;
  document.removeEventListener('click', onDocumentClick, true);
  window.removeEventListener('scroll', closeRatePopover);
  setTipSuppressed(false);
}

function onDocumentClick(e) {
  if (!popoverEl) return;
  if (popoverEl.contains(e.target)) return;
  if (popoverAnchor && popoverAnchor.contains(e.target)) return;
  closeRatePopover();
}

/**
 * Open the feed rating popover next to a chip.
 * @param {Element} anchor the chip
 * @param {{title: string, subtitle: string, userScores: ?object,
 *          isStale: () => boolean,
 *          onPick: (axis: string, n: number) => Promise<object>}} opts
 *   `onPick` resolves with the new userScores (or rejects with an Error).
 */
export function openRatePopover(anchor, { title, subtitle, userScores, isStale, onPick }) {
  closeRatePopover();
  hideTip();
  setTipSuppressed(true);
  popoverEl = document.createElement('div');
  popoverEl.className = 'fiq-rate';
  popoverAnchor = anchor;

  const close = document.createElement('span');
  close.className = 'fiq-rate-close';
  close.textContent = '✕';
  close.addEventListener('click', closeRatePopover);

  const heading = document.createElement('b');
  heading.textContent = cleanText(title, CAPS.title);

  const err = document.createElement('div');
  err.className = 'fiq-err';

  const rows = buildRatingRows(userScores, (axis, n) => {
    err.textContent = '';
    if (isStale && isStale()) {
      closeRatePopover();
      return;
    }
    Promise.resolve(onPick(axis, n)).then(
      (next) => { if (popoverEl) rows.rehighlight(next); },
      (e) => { err.textContent = `Rating failed: ${e && e.message ? e.message : 'unknown error'}`; },
    );
  });

  popoverEl.append(close, heading, cleanText(subtitle, 200), rows.el, err);
  document.body.appendChild(popoverEl);
  placeNear(popoverEl, anchor);
  document.addEventListener('click', onDocumentClick, true);
  // no capture: scroll does not bubble, so this fires only for real page
  // scrolls (capture would catch YouTube's inner containers and close instantly)
  window.addEventListener('scroll', closeRatePopover, { passive: true });
}

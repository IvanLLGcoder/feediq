/* Chips + the pure helpers the rest of the content UI (and the I6 unit tests)
 * build on: video-id extraction, live-badge detection, chip<->href
 * revalidation, live-consumer test, band mapping, composites and the
 * client-side re-application of the bridge's model-output caps.
 *
 * This module imports nothing: it must stay loadable in a bare Node test
 * process (no chrome/browser globals, no side effects at import time).
 */

/** Tile elements that can carry a chip (feed + watch sidebar, modern & legacy). */
export const TILE_SELECTOR =
  'ytd-rich-item-renderer, yt-lockup-view-model, ytd-compact-video-renderer';

/** Matches the video id inside a /watch?v=… href or a location.search. */
export const WATCH_HREF_RE = /[?&]v=([\w-]{11})/;

/** Text-based LIVE badges the CSS :has() selectors miss (locale-dependent). */
export const LIVE_BADGE_RE =
  /^(LIVE|EN DIRECT|EN VIVO|DIRECTO|AO VIVO|IN DIRETTA|LIVE-STREAM|ПРЯМОЙ ЭФИР|生放送|直播)$/i;

/** Grading axes, in display order. Uniform polarity: higher is better. */
export const AXES = [
  { key: 'insight', label: 'insight' },
  { key: 'depth', label: 'depth' },
  { key: 'craft', label: 'craft' },
  { key: 'novelty', label: 'novelty' },
];

/** Client-side mirror of the bridge's model-output truncation caps. Cached
 *  rows may predate a cap change, so the client re-applies them. */
export const CAPS = {
  glance: 80,
  tldr: 600,
  summary: 300,
  label: 40,
  short: 200,
  detail: 2000,
  title: 500,
  channel: 300,
};

/* C0/C1 controls plus the bidi overrides the bridge strips. Re-applied here
 * because a cached row can predate the sanitizer. */
const UNSAFE_CHARS_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Normalize an untrusted (model-authored or page-authored) string: strip
 * control/bidi characters, collapse whitespace and truncate.
 * @param {unknown} value
 * @param {number} [cap]
 * @returns {string}
 */
export function cleanText(value, cap = 0) {
  if (value == null) return '';
  let out = String(value).replace(UNSAFE_CHARS_RE, '');
  out = out.replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  if (cap > 0 && out.length > cap) out = out.slice(0, cap);
  return out;
}

/**
 * @param {?string} href
 * @returns {?string} 11-char video id, or null
 */
export function videoIdFromHref(href) {
  const m = WATCH_HREF_RE.exec(String(href || ''));
  return m ? m[1] : null;
}

/**
 * @param {?Element} tile
 * @returns {boolean} true when the tile is a live stream (badge attribute or
 *   localized badge text).
 */
export function isLiveTile(tile) {
  if (!tile) return false;
  if (tile.querySelector('[overlay-style="LIVE"]')) return true;
  const badges = tile.querySelectorAll(
    '[class*="badge"], ytd-thumbnail-overlay-time-status-renderer');
  for (const b of badges) {
    if (LIVE_BADGE_RE.test((b.textContent || '').trim())) return true;
  }
  return false;
}

/**
 * @param {?Element} tile
 * @returns {?string} the video id the tile currently points at
 */
export function tileVideoId(tile) {
  if (!tile) return null;
  const a = tile.querySelector('a[href*="/watch?v="]');
  return a ? videoIdFromHref(a.getAttribute('href')) : null;
}

/**
 * chip<->href revalidation. Polymer recycles tile DOM, rebinding a new video
 * onto a node that still carries our chip: resolve the id at interaction time
 * and refuse to act when the tile no longer matches the chip's id (or became a
 * Short / live tile).
 * @param {?Element} chip
 * @returns {?string} the still-valid id, else null
 */
export function liveChipId(chip) {
  if (!chip || !chip.isConnected) return null;
  const tile = chip.closest(TILE_SELECTOR);
  if (!tile) return null;
  if (tile.querySelector('a[href*="/shorts/"]') || isLiveTile(tile)) return null;
  const id = tileVideoId(tile);
  return id && id === chip.dataset.fiqId ? id : null;
}

/**
 * Is anything still waiting for this grade? A tile whose chip no longer
 * matches its href, or a navigated-away watch page, cancels the work.
 * @param {string} id
 * @param {{chipsById: Map<string, Set<Element>>, watchId: ?string}} state
 * @returns {boolean}
 */
export function hasLiveConsumer(id, { chipsById, watchId } = {}) {
  if (!id) return false;
  if (watchId && watchId === id) return true;
  const set = chipsById && chipsById.get(id);
  if (!set) return false;
  for (const chip of set) {
    if (liveChipId(chip) === id) return true;
  }
  return false;
}

/**
 * Band for a composite score.
 * @param {number} iq
 * @param {{threshold: number, goodScore: number}} prefs
 * @returns {'low'|'mid'|'high'}
 */
export function bandFor(iq, { threshold = 5, goodScore = 6.5 } = {}) {
  const n = Number(iq);
  if (!Number.isFinite(n) || n < threshold) return 'low';
  return n >= goodScore ? 'high' : 'mid';
}

/**
 * Below this, the model told us the transcript did not really support its
 * judgement — missing captions, a heavily sampled long video, one that is
 * mostly non-verbal. A grade that weak may still be shown, but it may not be
 * turned into the flat assertion "this is below your bar".
 */
export const CONFIDENCE_FLOOR = 0.6;

/**
 * The model's own confidence in a grade, 0..1. Absent or unusable means a
 * neutral 0.5 — old rows predate the field, and a missing value must never
 * read as certainty.
 * @param {?object} grade
 * @returns {number}
 */
export function gradeConfidence(grade) {
  const raw = grade == null ? null : grade.confidence;
  // Deliberately strict: only a real number counts. `Number(null)` is 0, which
  // is finite, and reading a missing field as "no confidence at all" would be
  // exactly as wrong as reading it as certainty.
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0.5;
  return Math.min(1, Math.max(0, raw));
}

/** @param {number} x @returns {number} one decimal */
export function round1(x) {
  return Math.round(x * 10) / 10;
}

/**
 * Model composite. The bridge is the single source of truth for `iq`; the
 * average is only recomputed when a row predates that field.
 * @param {?object} grade
 * @returns {?number}
 */
export function modelComposite(grade) {
  if (!grade) return null;
  const iq = Number(grade.iq);
  if (Number.isFinite(iq)) return iq;
  const vals = AXES.map((ax) => Number(grade[ax.key]));
  if (vals.some((v) => !Number.isFinite(v))) return null;
  return round1(vals.reduce((a, b) => a + b, 0) / vals.length);
}

/** @param {?object} userScores @returns {boolean} */
export function hasUserScores(userScores) {
  return !!userScores && AXES.some((ax) => userScores[ax.key] != null);
}

/** @param {?object} userScores @returns {boolean} */
export function hasCompleteUserScores(userScores) {
  return !!userScores && AXES.every((ax) => userScores[ax.key] != null);
}

/**
 * Display composite: user-rated axes overlay the model's before averaging.
 * Display-side only — the bridge never stores this.
 * @param {?object} grade
 * @param {?object} userScores
 * @returns {?number}
 */
export function overlayComposite(grade, userScores) {
  if (!grade) return null;
  const us = userScores || {};
  const vals = AXES.map((ax) => Number(us[ax.key] != null ? us[ax.key] : grade[ax.key]));
  if (vals.some((v) => !Number.isFinite(v))) return modelComposite(grade);
  return round1(vals.reduce((a, b) => a + b, 0) / vals.length);
}

/**
 * Clamp a model-supplied axis/trust value to an integer in 1..10. Colors and
 * bands derive from these numbers only — never from model-supplied names.
 * @param {unknown} value
 * @returns {?number}
 */
export function clampScore(value) {
  // Mirrors the bridge's guard: only a number or a numeric string is a score,
  // so a null/absent axis never renders as a legitimate-looking 1.
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(10, Math.max(1, Math.round(n)));
}

/**
 * Re-apply the bridge's clamps and truncation caps to a grade row. Cached rows
 * can predate a cap change, so the client never trusts what it is handed.
 * @param {?object} grade
 * @returns {?object} a new object; `null` in, `null` out
 */
export function normalizeGrade(grade) {
  if (!grade || typeof grade !== 'object') return null;
  const out = { ...grade };
  for (const ax of AXES) out[ax.key] = clampScore(grade[ax.key]);
  const iq = Number(grade.iq);
  out.iq = Number.isFinite(iq) ? round1(Math.min(10, Math.max(1, iq))) : modelComposite(out);
  out.glance = cleanText(grade.glance, CAPS.glance);
  out.tldr = cleanText(grade.tldr, CAPS.tldr);
  out.title = cleanText(grade.title, CAPS.title);
  out.channel = cleanText(grade.channel, CAPS.channel);
  // sqlite hands booleans back as 0/1, so accept truthy — but never the string
  out.listenable = !!grade.listenable && grade.listenable !== 'false';
  out.userScores = grade.userScores && typeof grade.userScores === 'object'
    ? grade.userScores : null;
  return out;
}

/**
 * What a chip should look like for a record.
 * @param {object} rec
 * @param {{threshold: number, goodScore: number}} prefs
 * @returns {{state: string, text: string, spin: boolean, user: boolean, stick: string}}
 */
export function chipView(rec, prefs) {
  const base = { state: 'idle', text: '·', spin: false, user: false, stick: '' };
  if (!rec) return base;
  switch (rec.status) {
    case 'idle':
      return { ...base, text: '✨' };
    case 'probing':
    case 'queued':
    case 'fetching':
    case 'grading':
      return { ...base, state: 'pending', text: '', spin: true };
    case 'nocap':
      return { ...base, state: 'nocap', text: '∅' };
    case 'error':
      return { ...base, state: 'error', text: '!' };
    case 'done': {
      const grade = rec.grade;
      const user = hasUserScores(rec.userScores);
      const fullyRated = hasCompleteUserScores(rec.userScores);
      const iq = user ? overlayComposite(grade, rec.userScores) : modelComposite(grade);
      if (iq == null) return { ...base, state: 'error', text: '!' };
      const band = bandFor(iq, prefs);
      // Below the bar: a bare ✗, and never the 🔊 sticker. But the ✗ is an
      // assertion, so the model has to have earned it: a low score the model
      // itself was unsure of is shown as an ordinary number in a neutral chip
      // instead. Only a complete four-axis viewer rating replaces all of the
      // uncertain model evidence and may bypass that gate.
      if (band === 'low') {
        if (fullyRated || gradeConfidence(grade) >= CONFIDENCE_FLOOR) {
          return { ...base, state: 'low', text: '✗', user };
        }
        return { ...base, state: 'unsure', text: String(Math.round(iq)), user };
      }
      return {
        ...base,
        state: band,
        text: String(Math.round(iq)),
        user,
        stick: grade && grade.listenable ? '🔊' : '',
      };
    }
    default:
      return base;
  }
}

/** Marks a YouTube element whose inline `position` FeedIQ set, so it can be
 *  reverted. The only style we ever write outside our own `.fiq-*` nodes. */
export const HOST_POSITION_ATTR = 'data-fiq-pos';

/**
 * Undo the inline `position` {@link attachChip} set on a YouTube element.
 * @param {?Element} host
 * @returns {boolean} true when something was reverted
 */
export function releaseHostPosition(host) {
  if (!host || typeof host.getAttribute !== 'function') return false;
  if (host.getAttribute(HOST_POSITION_ATTR) === null) return false;
  host.removeAttribute(HOST_POSITION_ATTR);
  // Removing the inline declaration restores the computed `static` it had.
  if (host.style) host.style.position = '';
  return true;
}

/**
 * Create a chip on a tile.
 * @param {Element} tile
 * @param {string} id
 * @param {{onClick: (chip: Element) => void, onEnter: (chip: Element) => void,
 *          onLeave: () => void}} handlers
 * @returns {HTMLElement} the chip element
 */
export function attachChip(tile, id, handlers) {
  const host = tile.querySelector(
    'ytd-thumbnail, [class*="content-image"], a[href*="/watch"]') || tile;
  // The chip is absolutely positioned, so its host needs a containing block.
  // The inline style is MARKED so teardown can put YouTube's DOM back exactly
  // as it was: turning the extension off must leave no trace behind.
  if (getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
    host.setAttribute(HOST_POSITION_ATTR, '1');
  }
  const wrap = document.createElement('div');
  wrap.className = 'fiq-wrap';
  const chip = document.createElement('div');
  chip.className = 'fiq-chip';
  chip.dataset.fiqId = id;
  chip.dataset.fiqState = 'idle';
  const stick = document.createElement('div');
  stick.className = 'fiq-stick';
  stick.style.display = 'none';
  chip.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handlers.onClick(chip);
  });
  wrap.addEventListener('mouseenter', () => handlers.onEnter(chip));
  wrap.addEventListener('mouseleave', () => handlers.onLeave());
  wrap.append(chip, stick);
  host.appendChild(wrap);
  return chip;
}

/**
 * Paint a single chip from a record.
 * @param {Element} chip
 * @param {object} rec
 * @param {{threshold: number, goodScore: number}} prefs
 */
export function paintChip(chip, rec, prefs) {
  const view = chipView(rec, prefs);
  chip.dataset.fiqState = view.state;
  if (view.user) chip.dataset.fiqUser = '1';
  else delete chip.dataset.fiqUser;
  chip.textContent = '';
  if (view.spin) {
    const sp = document.createElement('span');
    sp.className = 'fiq-spin';
    sp.textContent = '↻';
    chip.appendChild(sp);
  } else {
    chip.textContent = view.text;
  }
  const stick = chip.parentElement && chip.parentElement.querySelector('.fiq-stick');
  if (stick) {
    stick.textContent = view.stick;
    stick.style.display = view.stick ? '' : 'none';
  }
}

/**
 * Paint every live chip registered for an id, dropping disconnected ones.
 * @param {string} id
 * @param {object} rec
 * @param {{threshold: number, goodScore: number}} prefs
 * @param {Map<string, Set<Element>>} chipsById
 */
export function paintChips(id, rec, prefs, chipsById) {
  const set = chipsById.get(id);
  if (!set) return;
  for (const chip of [...set]) {
    if (!chip.isConnected) {
      set.delete(chip);
      continue;
    }
    paintChip(chip, rec, prefs);
  }
  if (set.size === 0) chipsById.delete(id);
}

/**
 * Remove a chip that no longer describes its tile and let the tile be
 * re-processed on the next scan.
 * @param {Element} tile
 * @param {Element} chip
 * @param {?string} id
 * @param {Map<string, Set<Element>>} chipsById
 */
export function detachChip(tile, chip, id, chipsById) {
  const set = id ? chipsById.get(id) : null;
  if (set) {
    set.delete(chip);
    if (set.size === 0) chipsById.delete(id);
  }
  const wrap = chip.closest('.fiq-wrap') || chip;
  // Read the host before detaching: `remove()` clears parentElement.
  const host = wrap.parentElement;
  wrap.remove();
  releaseHostPosition(host);
  if (tile) delete tile.dataset.fiqSeen;
}

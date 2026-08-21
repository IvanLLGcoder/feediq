/* Watch-page panel: replaces the video description with the FeedIQ readout
 * (scores + TLDR), the four rating rows, "Discuss with Claude" and the
 * on-demand fact-check.
 *
 * Two constraints shape this module:
 *  - The ORIGINAL description nodes are never removed, only `display:none`d, so
 *    the toggle (and teardown on navigation) restores exactly what YouTube
 *    rendered — including nodes it adds late.
 *  - Everything the model authored (`glance`, `tldr`, fact-check fields) is
 *    untrusted data: it is written with textContent only, capped client-side,
 *    and colors come from clamped numbers / a closed enum, never from strings
 *    the model chose.
 *
 * Grading itself is NOT done here: the panel asks main.js to grade the video
 * and re-renders from the shared record whenever main pushes an update, so the
 * watch page and the feed chips can never disagree.
 */

import { bridgeGet, bridgePost } from '../runtime/client-runtime.js';
import { ERR, ROUTES, TIMEOUTS } from '../shared/protocol.js';
import {
  AXES, CAPS, cleanText, clampScore, hasUserScores, modelComposite, overlayComposite, round1,
} from './chips.js';
import { buildCommentBox, buildRatingRows, submitRating } from './rating.js';
import { createDiscussButton, resolveTranscript } from './discuss.js';
import { hideTip, showTipText } from './tooltip.js';

/** Where the panel is injected (the collapsible description block). */
export const DESCRIPTION_SELECTOR = 'ytd-watch-metadata #description-inline-expander';

/** Closed enum of fact-check assessments; anything else is treated as unverified. */
export const ASSESSMENTS = ['false', 'misleading', 'questionable', 'unverified'];

/* A fact-check can outlive the background worker: Chrome caps a service-worker
 * request at ~5 min and the keepalive ticker cannot extend that, while the
 * bridge's own budget is 9 min. The port then dies (ERR.INTERRUPTED) even
 * though the bridge finishes and caches the answer — so the panel re-asks
 * instead of reporting a failure. A re-issued POST joins the bridge's in-flight
 * fact-check (or returns the cached row instantly); it never starts a second. */
const FACTCHECK_REPOLL_ATTEMPTS = 5;
const FACTCHECK_REPOLL_SPACING_MS = 3000;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Map an untrusted assessment string onto the enum.
 * @param {unknown} value
 * @returns {'false'|'misleading'|'questionable'|'unverified'}
 */
export function assessmentOf(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  return ASSESSMENTS.includes(s) ? /** @type {any} */ (s) : 'unverified';
}

/**
 * Trust pill band from the clamped 1-10 number (never from a model string).
 * @param {unknown} trust
 * @returns {'low'|'mid'|'high'}
 */
export function trustBand(trust) {
  const n = clampScore(trust);
  if (n == null || n < 5) return 'low';
  return n >= 8 ? 'high' : 'mid';
}

/** Fact-check retained in the shared record, or carried by a richer grade payload. */
export function cachedFactcheckOf(rec) {
  const value = rec && (rec.factcheck || (rec.grade && rec.grade.factcheck));
  return value && value.trust != null ? value : null;
}

/**
 * One-line score readout: model axes, the composite, and the user's overlay.
 * @param {?object} grade
 * @param {?object} userScores
 * @returns {string}
 */
export function scoresLine(grade, userScores) {
  if (!grade) return '';
  const parts = AXES
    .filter((ax) => grade[ax.key] != null)
    .map((ax) => `${ax.label} ${grade[ax.key]}`);
  const model = modelComposite(grade);
  if (model != null) parts.push(`iq ${round1(model)}`);
  if (grade.listenable) parts.push('🔊');
  if (grade.glance) parts.push(cleanText(grade.glance, CAPS.glance));
  let line = parts.join(' · ');
  if (hasUserScores(userScores)) {
    const yours = AXES
      .filter((ax) => userScores[ax.key] != null)
      .map((ax) => `${ax.label} ${userScores[ax.key]}`)
      .join(' · ');
    const overlay = overlayComposite(grade, userScores);
    line += ` · you: ${yours}`;
    if (overlay != null) line += ` · iq ${round1(overlay)}`;
  }
  return line;
}

/**
 * Create the watch-panel controller.
 *
 * @param {{
 *   prefs: () => {showWatchPanel: boolean, factcheckEnabled: boolean,
 *                 threshold: number, goodScore: number},
 *   watchInfo: () => ?{id: string, title: ?string, channel: ?string, durationSec: ?number},
 *   getRecord: (id: string) => any,
 *   requestGrade: (info: object) => void,
 *   retryGrade: (id: string) => void,
 *   fetchTranscriptQueued: (id: string) => Promise<?string>,
 *   rememberTranscript: (id: string, text: string) => void,
 *   onUserScores: (id: string, userScores: ?object) => void,
 *   post?: (route: string, body: object, opts: object) => Promise<any>
 * }} deps
 * @returns {{sync: () => void, mount: () => void, teardown: () => void,
 *            currentId: () => ?string, applyRecord: (id: string, rec: object) => void}}
 */
export function createWatchPanel(deps) {
  /** @type {any} */
  let st = null;

  /** @returns {?string} the video the panel is currently bound to */
  const currentId = () => (st ? st.id : null);

  /** Restore every description node we hid and drop the panel. */
  function teardown() {
    if (!st) return;
    for (const el of st.hidden || []) el.style.display = '';
    st.panel.remove();
    hideTip();
    st = null;
  }

  /** Build the panel DOM for `id` (no bridge traffic here). */
  function build(id) {
    const panel = document.createElement('div');
    panel.className = 'fiq-panel';
    // the description block is itself a click-to-expand surface
    panel.addEventListener('click', (e) => e.stopPropagation());

    const content = document.createElement('div');
    const head = document.createElement('div');
    const name = document.createElement('b');
    name.textContent = 'FeedIQ';
    const scoresEl = document.createElement('span');
    scoresEl.className = 'fiq-scores';
    head.append(name, scoresEl);

    const tldrEl = document.createElement('p');
    tldrEl.textContent = 'Grading…';
    const rateEl = document.createElement('div');
    const actionsEl = document.createElement('div');
    const factEl = document.createElement('div');
    content.append(head, tldrEl, rateEl, actionsEl, factEl);

    const toggleEl = document.createElement('div');
    toggleEl.className = 'fiq-toggle';
    toggleEl.textContent = 'show original description';
    toggleEl.addEventListener('click', () => {
      if (!st || st.panel !== panel) return;
      st.showOriginal = !st.showOriginal;
      content.style.display = st.showOriginal ? 'none' : '';
      for (const el of st.hidden || []) el.style.display = st.showOriginal ? '' : 'none';
      toggleEl.textContent = st.showOriginal ? 'show FeedIQ panel' : 'show original description';
    });
    panel.append(content, toggleEl);

    st = {
      id,
      panel,
      content,
      scoresEl,
      tldrEl,
      rateEl,
      actionsEl,
      factEl,
      hidden: [],
      box: null,
      autoExpanded: false,
      showOriginal: false,
      renderedGrade: null,
      rows: null,
      comment: null,
      factRunning: false,
    };

    // Discuss works off the transcript alone: available as soon as the panel
    // mounts, even while the grade is still running.
    actionsEl.appendChild(createDiscussButton({
      getContext: () => {
        const info = deps.watchInfo() || {};
        const rec = deps.getRecord(id);
        return {
          videoId: id,
          title: (rec && rec.info && rec.info.title) || info.title || null,
          channel: (rec && rec.info && rec.info.channel) || info.channel || null,
        };
      },
      getTranscript: () => transcriptFor(id),
      isCurrent: () => !!st && st.id === id,
    }));
  }

  /**
   * Transcript for the Discuss button: memory -> bridge cache -> fresh queued
   * YouTube fetch. A captionless video resolves to null and still opens Claude.
   * @param {string} id
   * @returns {Promise<?string>}
   */
  function transcriptFor(id) {
    return resolveTranscript(id, {
      memory: () => {
        const rec = deps.getRecord(id);
        return (rec && rec.transcript) || null;
      },
      fromBridge: async (videoId) => {
        const res = await bridgeGet(ROUTES.TRANSCRIPT, {
          query: { v: videoId },
          timeoutMs: TIMEOUTS.transcript,
        });
        return (res && typeof res.text === 'string' && res.text) || null;
      },
      fromYouTube: (videoId) => deps.fetchTranscriptQueued(videoId),
    }).then((text) => {
      if (text) deps.rememberTranscript(id, text);
      return text;
    });
  }

  /**
   * (Re-)insert the panel into the description block. Idempotent: called on
   * every scan tick because YouTube renders the block late and can replace it
   * during a same-video rerender.
   */
  function mount() {
    if (!st) return;
    const box = document.querySelector(DESCRIPTION_SELECTOR);
    if (!box) return; // not rendered yet; the next scan tick retries
    if (st.box !== box || st.panel.parentElement !== box) {
      for (const el of st.hidden) el.style.display = '';
      st.hidden = [];
      box.insertBefore(st.panel, box.firstChild);
      if (st.box !== box) st.autoExpanded = false;
      st.box = box;
    }
    // the collapsed description clips the panel behind "…more": expand once
    if (!st.autoExpanded) {
      const expand = box.querySelector('#expand');
      if (expand) {
        expand.click();
        st.autoExpanded = true;
      }
    }
    // Runs on every tick so description nodes YouTube adds late are remembered
    // (and restored) even while the original is being shown.
    for (const el of box.children) {
      if (el === st.panel) continue;
      if (!st.hidden.includes(el)) st.hidden.push(el);
      if (!st.showOriginal && el.style.display !== 'none') el.style.display = 'none';
    }
  }

  /** Navigation entry point: rebind the panel to the open video. */
  function sync() {
    const info = deps.watchInfo();
    const id = info ? info.id : null;
    if (st && st.id === id) {
      // duplicate yt-navigate-finish for the same video: keep the panel
      mount();
      return;
    }
    teardown();
    if (!id || !deps.prefs().showWatchPanel) return;
    build(id);
    mount();
    deps.requestGrade(info);
    const rec = deps.getRecord(id);
    if (rec) applyRecord(id, rec);
  }

  // ------------------------------------------------------------- rendering ---

  /**
   * Re-render from the shared record. Called by main.js on every status change.
   * @param {string} id
   * @param {object} rec
   */
  function applyRecord(id, rec) {
    if (!st || st.id !== id || !rec) return;
    switch (rec.status) {
      case 'fetching':
        if (!rec.grade) st.tldrEl.textContent = 'Fetching transcript…';
        break;
      case 'probing':
      case 'queued':
      case 'grading':
        if (!rec.grade) st.tldrEl.textContent = 'Grading…';
        break;
      case 'nocap':
        st.scoresEl.textContent = '';
        st.tldrEl.textContent = 'No transcript — grading and fact-check unavailable.';
        st.factEl.textContent = '';
        break;
      case 'error':
        if (!rec.grade) renderError(rec);
        break;
      case 'done':
        renderGrade(rec);
        break;
      default:
        if (!rec.grade) st.tldrEl.textContent = 'Grading…';
    }
  }

  /** @param {object} rec */
  function renderError(rec) {
    const actionable = rec.errorRetryable !== false || rec.errorAction === 'settings';
    st.tldrEl.textContent = `Grading failed: ${cleanText(rec.error, 200) || 'unknown error'}`
      + (actionable ? ' — ' : '');
    st.factEl.textContent = '';
    if (!actionable) return;
    const retry = document.createElement('span');
    retry.className = 'fiq-toggle';
    retry.textContent = rec.errorAction === 'settings' ? 'open settings' : 'retry';
    retry.addEventListener('click', () => {
      if (!st) return;
      st.tldrEl.textContent = 'Grading…';
      deps.retryGrade(st.id);
    });
    st.tldrEl.appendChild(retry);
  }

  /** @param {object} rec */
  function renderGrade(rec) {
    const grade = rec.grade;
    if (!grade) return;
    st.scoresEl.textContent = scoresLine(grade, rec.userScores);
    if (st.renderedGrade === grade) {
      if (st.rows) st.rows.rehighlight(rec.userScores);
      return;
    }
    st.renderedGrade = grade;
    st.tldrEl.textContent = cleanText(grade.tldr, CAPS.tldr);
    renderRating(rec);
    renderFactSection(rec);
  }

  /** Four 1-10 rows pre-filled from `userScores` + the optional comment box. */
  function renderRating(rec) {
    const id = st.id;
    const displayedGrade = rec.grade;
    st.rateEl.textContent = '';
    const note = document.createElement('span');

    const showSaved = () => {
      note.className = 'fiq-saved';
      note.textContent = 'saved ✓';
      clearTimeout(st.savedTimer);
      st.savedTimer = setTimeout(() => {
        if (note.textContent === 'saved ✓') note.textContent = '';
      }, 2000);
    };
    const showError = (err) => {
      note.className = 'fiq-err';
      note.textContent = `Rating failed: ${(err && err.message) || 'unknown error'}`;
    };

    const comment = buildCommentBox({
      placeholder: 'optional: why? it feeds your profile (saved on blur, or ⌘/Ctrl+↩)',
      onSave: (text) => {
        // A comment typed AFTER rating still has to reach the bridge: re-send an
        // already-rated axis (the merge is idempotent) carrying the comment.
        const us = (deps.getRecord(id) || {}).userScores || {};
        const axis = AXES.map((ax) => ax.key).find((key) => us[key] != null);
        if (!axis) return; // no rated axis yet: the first score click carries it
        submitRating(id, { [axis]: us[axis] }, text, displayedGrade).then(
          () => { if (st && st.id === id) showSaved(); },
          (err) => {
            if (!st || st.id !== id) return;
            comment.markSent();
            showError(err);
          },
        );
      },
    });

    const rows = buildRatingRows(rec.userScores, (axis, n) => {
      note.className = '';
      note.textContent = '';
      submitRating(id, { [axis]: n }, comment.value(), displayedGrade).then(
        (res) => {
          if (!st || st.id !== id) return;
          const next = (res && res.userScores) || { ...((deps.getRecord(id) || {}).userScores || {}), [axis]: n };
          deps.onUserScores(id, next);
          rows.rehighlight(next);
          const current = deps.getRecord(id);
          if (current && current.grade) st.scoresEl.textContent = scoresLine(current.grade, next);
          showSaved();
        },
        (err) => {
          if (!st || st.id !== id) return;
          showError(err);
        },
      );
    });
    st.rows = rows;
    st.comment = comment;

    const commentRow = document.createElement('div');
    commentRow.className = 'fiq-rate-row';
    commentRow.append(comment.el, note);
    st.rateEl.append(rows.el, commentRow);
  }

  /** Fact-check never auto-runs: it costs a live web search. */
  function renderFactSection(rec) {
    st.factEl.textContent = '';
    if (!deps.prefs().factcheckEnabled) return;
    const cached = cachedFactcheckOf(rec);
    if (cached) {
      renderFactCheck(st.factEl, cached);
      return;
    }
    st.factEl.appendChild(factButton());
    restoreCachedFactcheck(rec);
  }

  /**
   * Ask the bridge whether it already holds a fact-check for this video. The
   * in-memory record only survives the tab, and a result that cost a minute of
   * live web search should not have to be paid for twice because the browser
   * restarted. `cacheOnly` guarantees this can never start a model run.
   * @param {?object} rec
   */
  function restoreCachedFactcheck(rec) {
    const id = st && st.id;
    if (!id) return;
    const post = deps.post || bridgePost;
    post(ROUTES.FACTCHECK, { videoId: id, cacheOnly: true }, { timeoutMs: TIMEOUTS.grades })
      .then((res) => {
        if (!res || res.cached !== true || res.trust == null) return;
        if (!st || st.id !== id) return;
        const record = rec || deps.getRecord(id);
        if (record) record.factcheck = res;
        st.factEl.textContent = '';
        renderFactCheck(st.factEl, res);
      })
      .catch(() => { /* the button is already there; nothing to recover */ });
  }

  /** @returns {HTMLButtonElement} */
  function factButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fiq-btn';
    btn.textContent = 'Fact-check';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      runFactCheck();
    });
    return btn;
  }

  async function runFactCheck() {
    if (!st || st.factRunning) return;
    const id = st.id;
    st.factRunning = true;
    st.factEl.textContent = 'Fact-checking… (~1 min) ';
    const spinner = document.createElement('span');
    spinner.className = 'fiq-spin';
    spinner.textContent = '↻';
    st.factEl.appendChild(spinner);
    try {
      const res = await requestFactcheck(id, () => !!st && st.id === id);
      if (!st || st.id !== id) return;
      const rec = deps.getRecord(id);
      if (rec) rec.factcheck = res;
      renderFactCheck(st.factEl, res);
    } catch (err) {
      if (!st || st.id !== id) return;
      st.factEl.textContent = '';
      const line = document.createElement('div');
      line.className = 'fiq-err';
      line.textContent = `Fact-check unavailable: ${cleanText(err && err.message, 200) || 'unknown error'}`;
      st.factEl.append(line, factButton());
    } finally {
      if (st && st.id === id) st.factRunning = false;
    }
  }

  return { sync, mount, teardown, currentId, applyRecord };
}

/**
 * POST /factcheck, treating a mid-request port disconnect as "not an error":
 * the bridge kept working, so re-ask until it answers or the panel moves on.
 * `post`/`wait` are injectable so I6 can drive the recovery without a browser.
 * @param {string} id
 * @param {() => boolean} stillWanted false once the viewer navigated away
 * @param {{post?: (route: string, body: object, opts: object) => Promise<any>,
 *          wait?: (ms: number) => Promise<void>}} [io]
 * @returns {Promise<any>}
 */
export async function requestFactcheck(id, stillWanted = () => true, io = {}) {
  const post = io.post || bridgePost;
  const wait = io.wait || sleep;
  let last = null;
  for (let attempt = 0; attempt <= FACTCHECK_REPOLL_ATTEMPTS; attempt += 1) {
    try {
      return await post(ROUTES.FACTCHECK, { videoId: id }, { timeoutMs: TIMEOUTS.factcheck });
    } catch (err) {
      if (!err || err.code !== ERR.INTERRUPTED) throw err;
      last = err;
      if (!stillWanted()) throw err;
      await wait(FACTCHECK_REPOLL_SPACING_MS);
      if (!stillWanted()) throw err;
    }
  }
  throw last;
}

/**
 * Render a fact-check payload. Exported so I6 can drive it with a fixture and
 * assert that assessments map onto the enum's colors and nothing reaches the
 * DOM as markup.
 * @param {HTMLElement} el destination (cleared)
 * @param {?object} fc bridge fact-check payload
 */
export function renderFactCheck(el, fc) {
  el.textContent = '';
  if (!fc || fc.trust == null) {
    el.textContent = 'No fact-check result.';
    return;
  }
  const trust = clampScore(fc.trust);
  const head = document.createElement('div');
  const pill = document.createElement('span');
  pill.className = 'fiq-trust';
  pill.dataset.fiqBand = trustBand(trust);
  pill.textContent = `Trust ${trust == null ? '?' : trust}/10`;
  head.append(pill, cleanText(fc.summary, CAPS.summary));
  el.appendChild(head);

  const issues = Array.isArray(fc.issues) ? fc.issues : [];
  if (!issues.length) {
    const ok = document.createElement('div');
    ok.className = 'fiq-fc-ok';
    ok.textContent = 'No problems found in checked claims.';
    el.appendChild(ok);
    return;
  }
  for (const issue of issues) {
    const assessment = assessmentOf(issue && issue.assessment);
    const row = document.createElement('div');
    row.className = 'fiq-pill-row';
    const chip = document.createElement('span');
    chip.className = 'fiq-pill';
    // closed enum -> CSS color; a model-supplied color name never reaches CSS
    chip.dataset.fiqAssessment = assessment;
    chip.textContent = cleanText(issue && issue.label, CAPS.label) || assessment;

    const detailText = cleanText(issue && issue.detail, CAPS.detail);
    const detail = document.createElement('div');
    detail.className = 'fiq-pill-detail';
    detail.style.display = 'none';
    detail.textContent = detailText;

    chip.addEventListener('mouseenter', () => showTipText(chip, detailText));
    chip.addEventListener('mouseleave', hideTip);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      detail.style.display = detail.style.display === 'none' ? '' : 'none';
    });
    row.append(chip, cleanText(issue && issue.short, CAPS.short));
    el.append(row, detail);
  }
}

/* "💬 Discuss with Claude": on an explicit click, copy a small context header
 * plus the transcript to the clipboard and open a new claude.ai chat.
 *
 * Never copied: profile, grades, ratings, fact-checks. Nothing is auto-sent —
 * the user pastes. The toast always states exactly what was copied.
 */

import { copyText } from '../runtime/client-runtime.js';
import { showToast } from './toast.js';
import { cleanText, CAPS } from './chips.js';

/** Hard client-side cap on the transcript we put on the clipboard. */
export const TRANSCRIPT_CHAR_CAP = 200000;
/** Marker appended when the transcript hit the cap. */
export const TRUNCATION_MARKER = '[transcript truncated]';
/** claude.ai target; the user picks the model there. */
export const CLAUDE_URL = 'https://claude.ai/new';

/**
 * Truncate a transcript to the clipboard cap, flagging the cut.
 * @param {?string} text
 * @returns {?string}
 */
export function capTranscript(text) {
  if (text == null) return null;
  const s = String(text);
  if (s.length <= TRANSCRIPT_CHAR_CAP) return s;
  return `${s.slice(0, TRANSCRIPT_CHAR_CAP)}\n\n${TRUNCATION_MARKER}`;
}

/**
 * @param {?string} text
 * @returns {number} whitespace-separated word count
 */
export function countWords(text) {
  const s = String(text || '').trim();
  return s ? s.split(/\s+/).length : 0;
}

/**
 * Build the clipboard message. Deliberately minimal context: it frames the
 * video and hands over the transcript, nothing about the user's preferences.
 * Only `null` lines are dropped — empty strings stay as spacers.
 * @param {string} videoId
 * @param {?string} title
 * @param {?string} channel
 * @param {?string} transcript already capped by {@link capTranscript}
 * @returns {string}
 */
export function buildClaudeMessage(videoId, title, channel, transcript) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const head = [
    "I just watched this YouTube video and I'd like to discuss it with you.",
    '',
    `Title: ${title || '(unknown)'}`,
    channel ? `Channel: ${channel}` : null,
    `URL: ${url}`,
    '',
    transcript
      ? "The full transcript is below for context. I'll follow up with what I want to talk about — no need to summarize it unless I ask."
      : '(No transcript was available for this video.)',
  ].filter((line) => line !== null).join('\n');
  return transcript ? `${head}\n\n--- TRANSCRIPT ---\n${transcript}` : head;
}

/**
 * Transcript resolution order: the copy already in memory, then the bridge's
 * cached transcript, then a fresh (queued, rate-limited) YouTube fetch. A
 * captionless video still opens Claude with just the header.
 * @param {string} videoId
 * @param {{memory?: () => ?string, fromBridge?: (id: string) => Promise<?string>,
 *          fromYouTube?: (id: string) => Promise<?string>}} sources
 * @returns {Promise<?string>}
 */
export async function resolveTranscript(videoId, { memory, fromBridge, fromYouTube } = {}) {
  const inMemory = memory ? memory() : null;
  if (inMemory) return inMemory;
  if (fromBridge) {
    try {
      const cached = await fromBridge(videoId);
      if (cached) return cached;
    } catch { /* cache miss or bridge down: fall through */ }
  }
  if (fromYouTube) {
    try {
      const fresh = await fromYouTube(videoId);
      if (fresh) return fresh;
    } catch { /* no captions: still open Claude with the header */ }
  }
  return null;
}

function pasteHint() {
  const platform = (navigator.userAgentData && navigator.userAgentData.platform)
    || navigator.platform || '';
  return /mac|iphone|ipad/i.test(platform) ? '⌘V' : 'Ctrl+V';
}

/**
 * Create the Discuss button.
 * @param {{getContext: () => {videoId: string, title: ?string, channel: ?string},
 *          getTranscript: () => Promise<?string>,
 *          isCurrent: () => boolean,
 *          openWindow?: () => any, copy?: (text:string) => Promise<boolean>,
 *          notify?: (text:string) => void}} deps
 * @returns {HTMLButtonElement}
 */
export function createDiscussButton({
  getContext,
  getTranscript,
  isCurrent,
  openWindow = () => window.open('about:blank', '_blank'),
  copy = copyText,
  notify = showToast,
}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fiq-btn';
  btn.textContent = '💬 Discuss with Claude';
  btn.title = 'Copies this video + transcript to your clipboard and opens a new Claude chat';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    // User activation exists only in this synchronous handler. Reserve the tab
    // before any bridge, YouTube or clipboard await can consume it.
    const preparedWindow = openWindow();
    if (preparedWindow) {
      try { preparedWindow.opener = null; } catch { /* browser-owned property */ }
    }
    void runDiscuss(btn, {
      getContext, getTranscript, isCurrent, preparedWindow, copy, notify,
    });
  });
  return btn;
}

export async function runDiscuss(btn, {
  getContext, getTranscript, isCurrent, preparedWindow, copy = copyText, notify = showToast,
}) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  try {
    const ctx = getContext();
    if (!ctx || !ctx.videoId) {
      preparedWindow?.close?.();
      return;
    }
    const transcript = capTranscript(await getTranscript());
    if (isCurrent && !isCurrent()) {
      preparedWindow?.close?.();
      return;
    }
    const message = buildClaudeMessage(
      ctx.videoId,
      cleanText(ctx.title, CAPS.title) || null,
      cleanText(ctx.channel, CAPS.channel) || null,
      transcript,
    );
    const copied = await copy(message);
    if (preparedWindow) {
      if (preparedWindow.location && typeof preparedWindow.location.replace === 'function') {
        preparedWindow.location.replace(CLAUDE_URL);
      } else if (preparedWindow.location) preparedWindow.location.href = CLAUDE_URL;
    }
    const what = transcript
      ? `Transcript (~${countWords(transcript)} words) + video details copied`
      : 'Video details copied (no transcript available)';
    if (!copied) {
      notify(`Copy was blocked by the browser — ${what.replace('copied', 'not copied')}. `
        + `Open ${CLAUDE_URL} and describe the video there.`);
    } else if (!preparedWindow) {
      notify(`${what} — open ${CLAUDE_URL} and press ${pasteHint()} (pop-up blocked).`);
    } else {
      notify(`${what} — press ${pasteHint()} in the new Claude tab.`);
    }
  } catch (error) {
    preparedWindow?.close?.();
    notify(`Could not prepare the Claude discussion: ${(error && error.message) || 'unknown error'}`);
  } finally {
    if (!isCurrent || isCurrent()) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}

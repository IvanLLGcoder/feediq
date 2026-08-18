/* "💬 Discuss with Claude": on an explicit click, copy a small context header
 * plus the transcript to the clipboard and open a new claude.ai chat.
 *
 * Never copied: profile, grades, ratings, fact-checks. Nothing is auto-sent —
 * the user pastes. The toast always states exactly what was copied.
 */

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
 * Copy text to the clipboard: async clipboard API first, hidden textarea as a
 * fallback. The textarea is always removed, even if the copy throws.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the execCommand path */ }
  const ta = document.createElement('textarea');
  try {
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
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
 *          isCurrent: () => boolean}} deps
 * @returns {HTMLButtonElement}
 */
export function createDiscussButton({ getContext, getTranscript, isCurrent }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fiq-btn';
  btn.textContent = '💬 Discuss with Claude';
  btn.title = 'Copies this video + transcript to your clipboard and opens a new Claude chat';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    runDiscuss(btn, { getContext, getTranscript, isCurrent });
  });
  return btn;
}

async function runDiscuss(btn, { getContext, getTranscript, isCurrent }) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  try {
    const ctx = getContext();
    if (!ctx || !ctx.videoId) return;
    const transcript = capTranscript(await getTranscript());
    if (isCurrent && !isCurrent()) return;
    const message = buildClaudeMessage(
      ctx.videoId,
      cleanText(ctx.title, CAPS.title) || null,
      cleanText(ctx.channel, CAPS.channel) || null,
      transcript,
    );
    const copied = await copyText(message);
    const win = window.open(CLAUDE_URL, '_blank', 'noopener,noreferrer');
    const what = transcript
      ? `Transcript (~${countWords(transcript)} words) + video details copied`
      : 'Video details copied (no transcript available)';
    if (!copied) {
      showToast(`Copy was blocked by the browser — ${what.replace('copied', 'not copied')}. `
        + `Open ${CLAUDE_URL} and describe the video there.`);
    } else if (!win) {
      showToast(`${what} — open ${CLAUDE_URL} and press ${pasteHint()} (pop-up blocked).`);
    } else {
      showToast(`${what} — press ${pasteHint()} in the new Claude tab.`);
    }
  } finally {
    if (!isCurrent || isCurrent()) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}

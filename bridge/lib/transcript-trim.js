// Transcript normalization for the bridge side.
//
// IDEMPOTENT and deliberately narrow: whitespace normalization plus head/tail
// sampling of transcripts too long to prompt with. Consecutive-duplicate
// segment removal happens ONCE, in the extension's yt/transcript.js - re-doing
// it here would silently change the words/min evidence the rubric is
// calibrated on. trim(trim(x)) === trim(x) for every input.

/** Hard ceiling on an accepted transcript (SPEC: transcript <= 5 MiB). */
export const MAX_TRANSCRIPT_CHARS = 5 * 1024 * 1024;

/** Word budget for a prompt; longer transcripts are sampled head + tail. */
export const MAX_PROMPT_WORDS = 24000;

/** Marker inserted at the sampling seam; counted in the word budget. */
export const TRIM_MARKER = '[... transcript trimmed ...]';

const MARKER_WORDS = TRIM_MARKER.split(' ').length;

/**
 * Collapse all whitespace to single spaces and trim.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeWhitespace(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Count space-separated words in already-normalized text.
 * @param {string} text
 * @returns {number}
 */
export function countWords(text) {
  return text ? text.split(' ').filter(Boolean).length : 0;
}

/**
 * Normalize and, if needed, sample a transcript down to the prompt budget.
 * @param {unknown} raw
 * @param {{maxWords?: number, maxChars?: number}} [options]
 * @returns {{normalizedText: string, promptText: string, originalWords: number,
 *   promptWords: number, sampled: boolean}}
 */
export function trimTranscript(raw, { maxWords = MAX_PROMPT_WORDS, maxChars = MAX_TRANSCRIPT_CHARS } = {}) {
  const text = normalizeWhitespace(raw);
  if (text.length > maxChars)
    throw Object.assign(new Error(`transcript exceeds ${maxChars} characters`), { status: 400 });
  const words = text ? text.split(' ') : [];
  if (words.length <= maxWords)
    return {
      normalizedText: text,
      promptText: text,
      originalWords: words.length,
      promptWords: words.length,
      sampled: false,
    };
  // Head-and-tail sample sized so the result lands exactly on the budget: a
  // second pass therefore finds it already within budget and changes nothing.
  const budget = maxWords - MARKER_WORDS;
  const head = Math.round(budget * 0.6);
  const tail = budget - head;
  const sampledText = [
    words.slice(0, head).join(' '),
    TRIM_MARKER,
    words.slice(words.length - tail).join(' '),
  ].join(' ');
  return {
    normalizedText: text,
    promptText: sampledText,
    originalWords: words.length,
    promptWords: maxWords,
    sampled: true,
  };
}

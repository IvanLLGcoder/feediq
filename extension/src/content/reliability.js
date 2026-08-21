import { ERR } from '../shared/protocol.js';

/** Three total transport attempts before an explicit viewer retry is required. */
export const MAX_TRANSCRIPT_ATTEMPTS = 3;

/**
 * Turn a typed transcript failure into the scheduler action and viewer copy.
 * Permanent YouTube outcomes never enter the automatic retry loop.
 * @param {any} error
 * @param {number} attempt one-based transport attempt count
 * @returns {{state:'nocap'|'error'|'idle', retry:boolean, retryable:boolean,
 *   action:null|'settings', message:string}}
 */
export function transcriptFailureDecision(error, attempt) {
  const kind = String((error && error.kind) || '');
  const status = Number(error && error.status);
  const message = String((error && error.message) || 'transcript request failed');

  if (kind === 'unavailable' || kind === 'invalid'
      || /no transcript segments|bad video id/i.test(message)) {
    return {
      state: 'nocap', retry: false, retryable: false, action: null,
      message: 'No transcript is available for this video.',
    };
  }
  if (kind === 'auth' || status === 401 || status === 403) {
    return {
      state: 'error', retry: false, retryable: false, action: 'settings',
      message: 'YouTube denied transcript access. Open FeedIQ settings to repair access, then reload this page.',
    };
  }
  if (kind === 'context' || kind === 'malformed' || kind === 'http') {
    return {
      state: 'error', retry: false, retryable: false, action: null,
      message: 'YouTube transcript data is unavailable on this page. Reload the page and try again.',
    };
  }

  const transient = kind === 'transport' || kind === 'timeout'
    || (error && error.code === ERR.TIMEOUT)
    || status === 408 || status === 429 || status >= 500;
  if (transient && attempt < MAX_TRANSCRIPT_ATTEMPTS) {
    return { state: 'idle', retry: true, retryable: true, action: null, message };
  }
  return {
    state: 'error', retry: false, retryable: true, action: null,
    message: transient
      ? `Transcript request failed after ${MAX_TRANSCRIPT_ATTEMPTS} attempts. Click to try again.`
      : 'Transcript request failed. Click to try again.',
  };
}

/** Auto-grade eligibility belongs to the current page, not the video record forever. */
export function isAutoEligible(recordPage, currentPage, onFeedPage) {
  return !!onFeedPage && recordPage === currentPage;
}

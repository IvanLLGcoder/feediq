import { hasLiveConsumer } from './chips.js';

/** Inactive records retain transcripts, so keep only a bounded recent tail. */
export const MAX_INACTIVE_VIDEO_RECORDS = 300;

const IN_FLIGHT_STATES = new Set(['probing', 'queued', 'fetching', 'grading']);

/**
 * Remove disconnected chip nodes from every id and drop empty registry sets.
 * @param {Map<string, Set<Element>>} chipsById
 * @returns {number} removed chip references
 */
export function sweepDisconnectedChips(chipsById) {
  let removed = 0;
  for (const [id, set] of chipsById) {
    for (const chip of [...set]) {
      if (chip && chip.isConnected) continue;
      set.delete(chip);
      removed += 1;
    }
    if (set.size === 0) chipsById.delete(id);
  }
  return removed;
}

/** @param {any} rec @returns {boolean} */
function inFlight(rec) {
  return IN_FLIGHT_STATES.has(rec && rec.status)
    || !!(rec && (rec.probePending || rec.probeTimer || rec.gradeTimer || rec.gradeRequest));
}

/**
 * Evict the least-recently-seen inactive records while preserving anything
 * visible, queued, fetching, grading, probing, or waiting on a retry timer.
 * @param {Map<string, any>} videos
 * @param {{chipsById:Map<string, Set<Element>>, watchId:?string, maxInactive?:number}} state
 * @returns {string[]} evicted ids, oldest first
 */
export function evictInactiveRecords(videos, {
  chipsById,
  watchId,
  maxInactive = MAX_INACTIVE_VIDEO_RECORDS,
} = {}) {
  const candidates = [];
  for (const [id, rec] of videos) {
    if (inFlight(rec) || hasLiveConsumer(id, { chipsById, watchId })) continue;
    candidates.push([id, Number(rec && rec.lastTouched) || 0]);
  }
  candidates.sort((a, b) => a[1] - b[1]);
  const excess = Math.max(0, candidates.length - Math.max(0, maxInactive));
  const evicted = [];
  for (let i = 0; i < excess; i += 1) {
    const id = candidates[i][0];
    videos.delete(id);
    chipsById?.delete(id);
    evicted.push(id);
  }
  return evicted;
}

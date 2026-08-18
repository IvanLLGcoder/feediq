// Concurrency and spend limiters.
//
// One slot limiter gates ALL LLM work so a burst of feed tiles can never fan
// out into unbounded children or API calls; a rolling window bounds how many
// NEW videos may be graded in five minutes.

/**
 * FIFO queue with a concurrency ceiling and a promotion hook: a job already
 * waiting can be moved to the head when the user interacts with its video.
 * @param {number} max
 */
export function slotLimiter(max) {
  let active = 0;
  /** @type {{fn: () => any, resolve: Function, reject: Function, priority: string, key: string|null}[]} */
  const waiting = [];

  const pump = () => {
    while (active < max && waiting.length) {
      let at = waiting.findIndex((job) => job.priority === 'interactive');
      if (at < 0) at = 0;
      const [job] = waiting.splice(at, 1);
      active += 1;
      Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => {
        active -= 1;
        pump();
      });
    }
  };

  return {
    /**
     * @template T
     * @param {() => Promise<T>|T} fn
     * @param {{priority?: 'interactive'|'background', key?: string|null}} [options]
     * @returns {Promise<T>}
     */
    run(fn, { priority = 'background', key = null } = {}) {
      return new Promise((resolve, reject) => {
        waiting.push({ fn, resolve, reject, priority, key });
        pump();
      });
    },
    /**
     * Move a queued job to the head of the queue.
     * @param {string} key
     */
    promote(key) {
      const job = waiting.find((candidate) => candidate.key === key);
      if (job) job.priority = 'interactive';
    },
    stats: () => ({ active, waiting: waiting.length, max }),
  };
}

/**
 * Rolling-window counter: `take()` records one event when the window still has
 * room, otherwise reports how long until the oldest event expires.
 * @param {{max: number, windowMs: number, now?: () => number}} options
 */
export function rollingWindow({ max, windowMs, now = Date.now }) {
  /** @type {{at: number, id: number}[]} */
  let hits = [];
  const prune = (t) => { hits = hits.filter((hit) => t - hit.at < windowMs); };
  let seq = 0;
  return {
    /**
     * Take one slot. The granted result carries its OWN release, which drops
     * exactly the entry it took — a bare `hits.pop()` would drop whichever
     * concurrent caller happened to take last.
     * @returns {{ok: true, release: () => void}|{ok: false, retryAfter: number}}
     *   retryAfter in seconds
     */
    take() {
      const t = now();
      prune(t);
      if (hits.length < max) {
        const entry = { at: t, id: (seq += 1) };
        hits.push(entry);
        let released = false;
        return {
          ok: true,
          release() {
            if (released) return;
            released = true;
            const at = hits.findIndex((candidate) => candidate.id === entry.id);
            if (at >= 0) hits.splice(at, 1);
          },
        };
      }
      const retryAfter = Math.max(1, Math.ceil((windowMs - (t - hits[0].at)) / 1000));
      return { ok: false, retryAfter };
    },
    count() {
      prune(now());
      return hits.length;
    },
  };
}

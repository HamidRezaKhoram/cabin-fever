/* One inference at a time, with one pending newest job. Foreground speech supersedes background
 * preparation; preparation never cancels foreground speech. AGPLv3 — see LICENSE.
 */

/**
 * @template {{ id: number, background?: boolean }} Job
 * @param {(job: Job, isCurrent: () => boolean) => Promise<void>} run
 */
export function createNewestWins(run) {
  /** @type {{ job: Job, valid: boolean } | null} */
  let active = null;
  /** @type {{ job: Job, valid: boolean } | null} */
  let pending = null;
  /** @type {Promise<void> | null} */
  let draining = null;

  async function drain() {
    try {
      while (pending) {
        active = pending;
        pending = null;
        const current = active;
        try { await run(current.job, () => current.valid); } catch { /* keep draining newer work */ }
      }
    } finally {
      active = null;
      draining = null;
      // A job submitted between the last await and cleanup starts a fresh drain.
      if (pending) start();
    }
  }

  function start() {
    if (!draining) draining = drain();
  }

  /** @param {Job} job */
  function submit(job) {
    // Coalesce a caller that escalates the same prepared line to speech: do not restart inference.
    if (active && active.job.id === job.id) {
      if (!job.background) active.job.background = false;
      return;
    }
    if (pending && pending.job.id === job.id) {
      if (!job.background) pending.job.background = false;
      return;
    }
    const entry = { job, valid: true };
    const foregroundActive = active && !active.job.background;
    if (job.background && foregroundActive) {
      // Speech keeps the model. A newer foreground pending job is never replaced by preparation.
      if (!pending || pending.job.background) pending = entry;
    } else {
      if (active) active.valid = false; // stale active output is discarded after its inference returns
      if (pending) pending.valid = false;
      pending = entry;
    }
    start();
  }

  /** Escalate an already queued prepared line without restarting it. @param {number} id */
  function boost(id) {
    if (active && active.job.id === id) active.job.background = false;
    if (pending && pending.job.id === id) pending.job.background = false;
  }

  /** Cancel one job without affecting unrelated preparation. @param {number} id */
  function cancel(id) {
    if (active && active.job.id === id) active.valid = false;
    if (pending && pending.job.id === id) { pending.valid = false; pending = null; }
  }

  /** Cancel speech only: useful background preparation may continue. */
  function cancelForeground() {
    if (active && !active.job.background) active.valid = false;
    if (pending && !pending.job.background) { pending.valid = false; pending = null; }
  }

  /** Resolve after active and pending work has drained (used by deterministic tests). */
  async function idle() { while (draining) await draining; }

  return { submit, boost, cancel, cancelForeground, idle };
}

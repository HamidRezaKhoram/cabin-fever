/* Narrator text and Web Audio policy, kept separate so it can be tested without an audio device.
 * The TV loads this before host-character.js; unit tests load it with a fake window.Rumpus.
 * AGPLv3 — see LICENSE.
 */
(function () {
  'use strict';
  const R = window.Rumpus;

  /** Which natural-voice endpoint the TV should use. `server` and `worker` mean actually ready;
   * native loading stays `loading` (and is polled), never a slow line that counts against the TV.
   * @param {{ available?: boolean, server?: boolean, loading?: boolean, status?: string } | null | undefined} v
   * @param {boolean} canWorker @returns {'server' | 'loading' | 'worker' | 'none'} */
  function endpoint(v, canWorker) {
    if (v && v.server) return 'server';
    if (v && (v.loading || v.status === 'loading')) return 'loading';
    return v && v.available && canWorker ? 'worker' : 'none';
  }

  /** The model takes 300 letters at a time: a longer clause is cut at a space. */
  const PART_MAX = 250;
  /** Cut at sentence and punctuation/clause boundaries. Long unpunctuated sentences stay whole:
   * an arbitrary four-word prefix made the model restart its prosody in the middle of a thought.
   * Tiny clauses join only within the same sentence. @param {string} t @returns {string[]} */
  function parts(t) {
    /** @type {string[]} */
    const merged = [];
    for (const raw of t.split(/(?<=[.!?…])\s+/)) {
      const sentence = raw.trim();
      if (!sentence) continue;
      const clauses = sentence.length <= 50 ? [sentence] : sentence.split(/(?<=[,;:—])\s+/);
      for (const part of clauses.map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x))) {
        const previous = merged[merged.length - 1];
        if (previous && !/[.!?…]$/.test(previous) && (part.length < 14 || previous.length < 14) && previous.length + part.length < 60) merged[merged.length - 1] += ' ' + part;
        else merged.push(part);
      }
    }
    return merged.flatMap((x) => (x.length <= PART_MAX ? [x] : x.match(new RegExp(`\\S(?:.{0,${PART_MAX - 2}}\\S)?(?=\\s|$)|\\S{${PART_MAX}}`, 'gu')) || [x]));
  }

  /** @param {AudioBuffer} buf @returns {number} */
  function peak(buf) {
    let value = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > value) value = v; }
    }
    return value;
  }

  const VOICE_PEAK = 0.5;
  const FADE_SECONDS = 0.008;
  /** The boost chosen once, from the first part of a line. @param {AudioBuffer} buf */
  function lineGain(buf) {
    const p = peak(buf);
    return p > 0 ? Math.min(2, VOICE_PEAK / p) : 1;
  }
  /** Later parts share the line's boost; they may only be attenuated to avoid a new loud peak.
   * Unlike per-fragment normalization, a quiet fragment is not independently made loud again.
   * @param {AudioBuffer} buf @param {number} line */
  function partGain(buf, line) {
    const p = peak(buf);
    return p > 0 ? Math.max(0, Math.min(line, VOICE_PEAK / p)) : Math.min(line, 1);
  }

  /**
   * A replaceable line player. Buffered parts join exactly; first/last edges and cancellation have
   * short gain ramps so replacing a line cannot click. New audio starts after the old fade ends.
   * @param {AudioContext} ctx @param {AudioNode} destination @param {(seconds: number) => void} [onActivity]
   */
  function createPlayer(ctx, destination, onActivity = () => {}) {
    /** @type {{ src: AudioBufferSourceNode, level: GainNode, at: number }[]} */
    let playing = [];
    let nextAt = 0;
    /** @type {number | null} */
    let boost = null;

    /** Stop the previous line (idempotent). */
    function stop() {
      const now = ctx.currentTime;
      const old = playing;
      playing = [];
      boost = null;
      nextAt = now + FADE_SECONDS;
      for (const entry of old) {
        const { src, level, at } = entry;
        try {
          if (at > now + FADE_SECONDS) src.stop(now); // booked but never audible: no ramp needed
          else {
            const gain = level.gain;
            if (typeof gain.cancelAndHoldAtTime === 'function') gain.cancelAndHoldAtTime(now);
            else { gain.cancelScheduledValues(now); gain.setValueAtTime(gain.value, now); }
            gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
            src.stop(now + FADE_SECONDS);
          }
        } catch (e) { /* already stopped */
        }
      }
    }

    /** @param {AudioBuffer} buf @param {{ last?: boolean }} [opts] @returns {number} start time */
    function schedule(buf, opts = {}) {
      const first = boost === null;
      const lineBoost = first ? lineGain(buf) : /** @type {number} */ (boost);
      const gainValue = first ? lineBoost : partGain(buf, lineBoost);
      boost = lineBoost;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const level = ctx.createGain();
      src.connect(level);
      level.connect(destination);
      const at = Math.max(ctx.currentTime + 0.03, nextAt);
      const end = at + buf.duration;
      const edge = Math.min(FADE_SECONDS, buf.duration / 2);
      const gain = level.gain;
      gain.setValueAtTime(first ? 0 : gainValue, at);
      if (first) gain.linearRampToValueAtTime(gainValue, at + edge);
      if (opts.last) {
        gain.setValueAtTime(gainValue, end - edge);
        gain.linearRampToValueAtTime(0, end);
      }
      src.start(at);
      const entry = { src, level, at };
      playing.push(entry);
      nextAt = end;
      src.onended = () => { playing = playing.filter((x) => x !== entry); };
      onActivity(Math.max(0, end - ctx.currentTime));
      return at;
    }

    /** Seconds of booked speech still to be heard. */
    const left = () => (playing.length ? Math.max(0, nextAt - ctx.currentTime) : 0);
    return { schedule, stop, startLine: stop, left };
  }

  /** Asks the server for voice a few parts at a time. It makes one part at a time anyway, and a browser opens only 6
   * connections to one server: a screen's worth of lines prepared at once took them all, and on a slow computer the
   * page's own reload and the classic voice's sound then waited behind them (15 s and more).
   * Spoken parts go first; only one part is prepared at a time. */
  function createLane(max = 3) {
    /** @type {{ run: () => Promise<unknown>, spoken: () => boolean }[]} */
    const waiting = [];
    let active = 0, preparing = 0;
    function pump() {
      while (active < max) {
        let i = waiting.findIndex((x) => x.spoken());
        const silent = i < 0;
        if (silent) i = waiting.length && !preparing ? 0 : -1;
        if (i < 0) return;
        const [next] = waiting.splice(i, 1);
        active++;
        if (silent) preparing++;
        void next.run().catch(() => {}).then(() => { active--; if (silent) preparing--; pump(); });
      }
    }
    return {
      /** @param {() => Promise<unknown>} run @param {() => boolean} spoken someone is waiting to hear it (asked when its turn comes)
       * @returns {() => void} take it out of the queue */
      add(run, spoken) {
        const entry = { run, spoken };
        waiting.push(entry);
        pump();
        return () => { const i = waiting.indexOf(entry); if (i >= 0) waiting.splice(i, 1); };
      },
      pump,
    };
  }

  /** Small insertion-ordered cache; a hit refreshes recency. @param {number} max */
  function createCache(max) {
    /** @type {Map<string, AudioBuffer>} */
    const values = new Map();
    return {
      /** @param {string} key */
      get(key) {
        const hit = values.get(key);
        if (hit) { values.delete(key); values.set(key, hit); }
        return hit;
      },
      /** @param {string} key @param {AudioBuffer} value */
      set(key, value) {
        if (values.has(key)) values.delete(key);
        values.set(key, value);
        while (values.size > max) values.delete(/** @type {string} */ (values.keys().next().value));
      },
      keys: () => [...values.keys()],
    };
  }

  /** Last-line timing only: a few records per chunk, not a per-frame log or an unbounded history.
   * @param {() => number} [now] */
  function createTrace(now = () => performance.now()) {
    const requested = now();
    const stages = { requested: 0, ready: /** @type {number | null} */ (null), unlocked: /** @type {number | null} */ (null) };
    /** @type {Map<number, Record<string, number | boolean>>} */
    const chunks = new Map();
    return {
      /** @param {'ready' | 'unlocked'} stage @param {number} [at] */
      mark(stage, at = now()) { stages[stage] = Math.max(0, at - requested); },
      /** @param {number} [at] */
      elapsed(at = now()) { return Math.max(0, at - requested); },
      /** @param {number} index @param {Record<string, number | boolean>} data */
      chunk(index, data) { chunks.set(index, { ...(chunks.get(index) || {}), ...data }); },
      snapshot() {
        return { ...stages, chunks: [...chunks.entries()].sort((a, b) => a[0] - b[0]).map(([index, data]) => ({ index, ...data })) };
      },
    };
  }

  R.narratorAudio = { endpoint, parts, lineGain, partGain, createPlayer, createLane, createCache, createTrace, VOICE_PEAK, FADE_SECONDS };
})();

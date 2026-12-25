/* Rocco, the TV host (an original pixel raccoon) + the offline narrator.
 *
 *   Rumpus.host.say('Ann wins the round!')   — speech bubble + voice (if the narrator is on)
 *   Rumpus.host.cheer()                       — jumps for joy on reveals
 *
 * Voices, best first:
 *  1. Kokoro-82M, a small natural-sounding model (Apache-2.0) in a background worker
 *     (public/tts-worker.js), English, 4 voices (US/UK × female/male) — when its files are in tts/;
 *  2. the server's /api/tts (espeak-ng in the container; offline, robotic, also French);
 *     — on the website the same espeak-ng, in WebAssembly in a worker on this TV (robot-worker.js);
 *  3. the browser's speechSynthesis, only if that fails too (many TVs have no voice behind it).
 * Kokoro speaks a line part by part (sentences / clauses), so it starts after the first part; a new
 * line cuts the old one off, so it never lags behind the screen. It needs the TV page to be
 * cross-origin isolated (multi-threaded: server.js headers, sw.js on GitHub Pages).
 * Every line is spoken: one the natural voice can't start in time (or while it still loads) is read by
 * the classic voice, and a TV too slow for it (2 lines in a row late) stays with the classic voice.
 * Animation runs on the shared 30 fps clock. AGPLv3 — see LICENSE.
 */
'use strict';

(function () {
  const R = window.Rumpus;
  const el = document.createElement('div');
  el.id = 'rocco';
  el.innerHTML = '<div class="rocco-bubble" hidden></div><img class="rocco-img" alt="Rocco the host" width="96" height="96">';
  document.body.appendChild(el);
  const img = /** @type {HTMLImageElement} */ (el.querySelector('.rocco-img'));
  const bubble = /** @type {HTMLElement} */ (el.querySelector('.rocco-bubble'));
  let talkUntil = 0, cheerUntil = 0, bubbleUntil = 0;
  /** The last moment Rocco had something to say or cheer about: he hides a little after it. */
  let lastActive = 0;
  el.classList.add('away');
  let enabled = R.store('rumpus.narrator') !== false; // on by default; lobby toggle
  /** Narrator voice: a Kokoro voice id, or 'classic' (espeak / the browser's voice). */
  let voiceId = R.store('rumpus.voice') || 'af_heart';
  const VOICES = [['af_heart', 'Natural — US female'], ['am_michael', 'Natural — US male'], ['bf_emma', 'Natural — UK female'], ['bm_george', 'Natural — UK male'], ['classic', 'Classic robot']];

  // ---- Australian: the natural-voice model has American and British voices only. If this TV's
  // browser has its own Australian English voice (macOS, Windows and Edge do; Chrome on Linux
  // doesn't), it is offered as a choice and spoken by the browser.
  const hasSpeech = 'speechSynthesis' in window;
  /** @returns {SpeechSynthesisVoice[]} */
  const aussies = () => (hasSpeech ? speechSynthesis.getVoices().filter((v) => /^en[-_]AU/i.test(v.lang)).slice(0, 4) : []);
  /** The voice picker's list. Each: [id, label, disabled?]. */
  function voiceList() {
    const au = aussies().map((v) => ['sys:' + v.voiceURI, `Australian — ${v.name.replace(/\s*\(.*?\)\s*/g, ' ').trim()} (this TV's own voice)`]);
    return [...VOICES.slice(0, -1), ...(au.length ? au : [['', 'Australian — this TV\'s browser has none', 'disabled']]), VOICES[VOICES.length - 1]];
  }
  /** Stop the browser's voice — only when it's saying something (cancel() on an idle engine still costs). */
  const hush = () => { if (hasSpeech && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel(); };
  if (hasSpeech) speechSynthesis.addEventListener('voiceschanged', () => document.dispatchEvent(new CustomEvent('cf:voices'))); // they load late
  /** The line the browser is reading: kept here, or Chrome may collect it and its events never come. */
  let uttering = /** @type {SpeechSynthesisUtterance | null} */ (null);
  /** Say it, and call `failed` once if it errors or hasn't started in 2.5 s (unless a newer line took over).
   * @param {SpeechSynthesisUtterance} u @param {() => void} failed */
  function speakUtterance(u, failed) {
    hush();
    uttering = u;
    const mine = seq;
    const fail = () => {
      clearTimeout(timer);
      if (uttering !== u) return;
      uttering = null;
      if (mine === seq && enabled) { hush(); failed(); }
    };
    const timer = setTimeout(fail, 2500);
    u.onstart = () => clearTimeout(timer);
    u.onend = () => { clearTimeout(timer); if (uttering === u) uttering = null; };
    u.onerror = fail;
    speechSynthesis.speak(u);
  }
  /** Speak with one of the browser's own voices. @param {string} t @returns {boolean} false if it's gone */
  function speakSystem(t) {
    const v = hasSpeech ? speechSynthesis.getVoices().find((x) => 'sys:' + x.voiceURI === voiceId) : null;
    if (!v) return false;
    const u = new SpeechSynthesisUtterance(t);
    u.voice = v; u.lang = v.lang; u.rate = 1.05;
    speakUtterance(u, () => { void classic(t, false); });
    return true;
  }

  // ---- Kokoro: made by the server when it can (Docker: native, fast), else in a worker on this TV
  /** @type {Worker | null} */
  let worker = null;
  /** 'server' / 'worker' only once a natural voice is actually ready. */
  let engine = /** @type {'loading' | 'server' | 'worker' | 'none'} */ ('loading');
  let seq = 0;
  const C = /** @type {any} */ (window).CABIN;
  const base = C ? '' : '/';
  /** A line asked for while either model was still loading: only the newest one, and only for LOADING_MS. */
  /** @type {{ t: string, trace: VoiceTrace } | null} */
  let waiting = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let voicePoll = null;
  /** How the natural voice is doing (the debug panel and tests). */
  const info = { engine: 'loading', threads: 0, firstMs: /** @type {number | null} */ (null) };
  /** @typedef {{ queueMs?: number, inferenceMs?: number, encodeMs?: number, responseMs?: number, decodeMs?: number, cached?: boolean }} VoiceMeta */
  /** @typedef {{ mark: (stage: 'ready' | 'unlocked', at?: number) => void, elapsed: (at?: number) => number, chunk: (index: number, data: VoiceMeta & { durationMs?: number, scheduledMs?: number, audibleMs?: number, leadMs?: number }) => void, snapshot: () => { requested: number, ready: number | null, unlocked: number | null, chunks: Array<Record<string, number | boolean>> } }} VoiceTrace */
  /** @typedef {{ part: (k: number, buf: AudioBuffer, meta: VoiceMeta) => void, fail: () => void }} JobListener */
  /** @typedef {{ key: string, id: number, list: string[], voice: string, buffers: Map<number, AudioBuffer>, meta: Map<number, VoiceMeta>, listeners: Set<JobListener>, background: boolean, remaining: number, promise: Promise<boolean>, done: (ok: boolean) => void, abort: () => void }} EnsureJob */
  /** @type {Map<number, { job: EnsureJob, indexes: number[] }>} */
  const workerJobs = new Map();
  /** @type {{ speak: VoiceTrace | null, prepare: VoiceTrace | null }} */
  const traces = { speak: null, prepare: null };

  const ready = (/** @type {'server' | 'worker'} */ e) => {
    if (voicePoll) { clearTimeout(voicePoll); voicePoll = null; }
    engine = e; info.engine = e;
    const w = waiting; waiting = null;
    if (w && enabled) void speakNatural(w.t, { trace: w.trace });
    flushPrepare();
  };
  /** The line that waited for the natural voice won't get it: the classic voice reads it. */
  function speakWaiting() {
    const w = waiting;
    waiting = null;
    if (w && enabled) void classic(w.t, false);
  }
  let retryMs = 5000;
  /** @type {string | null} */
  let lastDtype = null;
  /** The model didn't load, or its worker died: the classic voice speaks, and the model is tried again later. */
  function workerFailed() {
    if (worker) worker.terminate();
    worker = null; engine = 'none'; info.engine = 'none'; speakWaiting();
    for (const { job } of [...workerJobs.values()]) finishJob(job, false);
    failPrepare();
    setTimeout(() => { if (engine === 'none') startWorker(lastDtype); }, retryMs);
    retryMs = Math.min(120000, retryMs * 2);
  }
  /** The model in a worker on this TV (GitHub Pages, or a server without the native runtime). @param {string | null} dtype */
  function startWorker(dtype) {
    if (worker || engine === 'worker') return;
    lastDtype = dtype;
    engine = 'loading'; info.engine = 'loading';
    try {
      worker = new Worker(base + 'tts-worker.js', { type: 'module' });
      worker.onmessage = (e) => {
        const d = e.data || {};
        if (d.ready) {
          retryMs = 5000;
          info.threads = d.threads || 1;
          if (info.threads < 2) console.info('[narrator] natural voice on 1 thread (page not cross-origin isolated): it may lag');
          return ready('worker');
        }
        if (d.id === 0 && (d.error || d.dropped)) { workerFailed(); return; } // the model didn't load
        const routed = workerJobs.get(d.id);
        if (!routed) return; // an old line: dropped
        if (d.dropped) { redoJob(routed.job); return; }
        if (d.error || !d.samples) { finishJob(routed.job, false); return; }
        const index = routed.indexes[d.k];
        if (index == null) return; // malformed/old chunk number: ignore it
        const ctx = actx;
        if (!ctx) { finishJob(routed.job, false); return; }
        const decodeAt = performance.now();
        const buf = ctx.createBuffer(1, d.samples.length, d.rate);
        buf.copyToChannel(d.samples, 0);
        completePart(routed.job, index, buf, {
          queueMs: Number(d.queueMs) || 0, inferenceMs: Number(d.inferenceMs) || 0,
          responseMs: 0, decodeMs: performance.now() - decodeAt,
        });
      };
      worker.onerror = workerFailed;
      worker.postMessage({ id: 0, text: '', dtype }); // load the model now, while the room fills up
    } catch (e) { worker = null; engine = 'none'; info.engine = 'none'; speakWaiting(); failPrepare(); }
  }
  // Native startup is asynchronous. Poll its state rather than treating loading as ready; a failed
  // native model selects the browser worker on the next response.
  function checkVoice() {
    void fetch(base + 'api/voice').then((r) => r.json()).then((/** @type {{ available?: boolean, server?: boolean, loading?: boolean, status?: string, dtype?: string }} */ v) => {
      const route = R.narratorAudio.endpoint(v, typeof Worker !== 'undefined');
      if (route === 'server') return ready('server');
      if (route === 'loading') {
        engine = 'loading'; info.engine = 'loading';
        voicePoll = setTimeout(checkVoice, 250);
        return;
      }
      if (route === 'worker') return startWorker(v && typeof v.dtype === 'string' ? v.dtype : null);
      engine = 'none'; info.engine = 'none'; speakWaiting(); failPrepare();
    }).catch(() => {
      engine = 'none'; info.engine = 'none'; speakWaiting(); failPrepare();
      setTimeout(checkVoice, 5000); // one missed request used to mean no natural voice until a reload
    });
  }
  checkVoice();

  // Natural and classic narration share one Web Audio context and one fade-safe player.
  /** @type {AudioContext | null} */
  let actx = null;
  /** @returns {Promise<AudioContext | null>} null when the browser has not unlocked audio */
  async function audio() {
    // The music's AudioContext, not a second one (see music.js audio()).
    if (!actx) {
      try {
        const m = window.Rumpus.music;
        actx = m && m.audio ? /** @type {AudioContext} */ (m.audio().ctx) : new AudioContext();
      } catch (e) { return null; }
    }
    const c = /** @type {AudioContext} */ (actx);
    // A context that can't start (sound output gone, 'interrupted') leaves resume() pending for ever, and the
    // line with it. Before PRESS START that wait is right: the line is read when the TV is unlocked.
    try {
      if (c.state !== 'running') {
        const unlocked = !window.Rumpus.music || window.Rumpus.music.isEnabled();
        await (unlocked ? Promise.race([c.resume(), new Promise((r) => { setTimeout(r, RESUME_MS); })]) : c.resume());
      }
    } catch (e) { return null; }
    return c.state === 'running' ? c : null;
  }
  /** @typedef {{ schedule: (buf: AudioBuffer, opts?: { last?: boolean }) => number, stop: () => void, startLine: () => void, left: () => number }} NarratorPlayer */
  /** @type {NarratorPlayer | null} */
  let player = null;
  /** Recently made parts by voice + text: repeated lines start from memory and hits refresh recency. */
  const made = R.narratorAudio.createCache(20);
  /** Requests to the server's voice, a few at a time. */
  const lane = R.narratorAudio.createLane();
  /** @type {Map<string, EnsureJob>} */
  const ensuring = new Map();
  let jobSeq = 0;
  /** @type {{ job: EnsureJob, listener: JobListener } | null} */
  let activeSpeech = null;
  /** @type {Map<string, { t: string, voice: string, trace: VoiceTrace, promise: Promise<boolean>, done: (ok: boolean) => void }>} */
  const prepareWaiting = new Map();
  /** Lines in a row whose first part came too late: this TV can't keep up → classic voice. */
  let lateLines = 0;
  /** How long a line may wait for its first sound; then the classic voice reads it (a skipped line left
   * questions unread). A part is made whole, so a long first sentence needs longer: the Docker voice takes
   * 1.5 s for 30 characters and 4 s for 96 on a laptop (measured Dec 2026: a flat 2 s cut off every long
   * question). Two late lines in a row → classic voice from then on. @param {string} first */
  const firstPartMs = (first) => Math.min(5000, 2000 + 35 * first.length);
  /** How long a line waits for a voice that is still loading (the model can take minutes to download). */
  const LOADING_MS = 2500;
  const LATE_LIMIT = 2;
  /** After that many, the natural voice gets another try this much later (a busy minute is not a slow TV). */
  const LATE_RETRY_MS = 60000;
  let lateAt = 0;
  const tooSlow = () => lateLines >= LATE_LIMIT && Date.now() - lateAt < LATE_RETRY_MS;
  /** How long a suspended sound output may take to come back. */
  const RESUME_MS = 1500;

  /** @type {AbortController | null} */
  let classicAbort = null;
  function stopNatural() {
    seq++; // also invalidates a line waiting for audio unlock
    if (classicAbort) { classicAbort.abort(); classicAbort = null; }
    if (activeSpeech) {
      const current = activeSpeech;
      activeSpeech = null;
      cancelListener(current.job, current.listener);
    }
    if (player) player.stop();
  }

  // The voice shares the music's AudioContext and ends in its master limiter. A second context made
  // some TVs resample songs and let the separate outputs clip in the system mixer.
  /** @type {AudioNode | null} */
  let voiceOut = null;
  /** @param {AudioContext} ctx */
  function voiceBus(ctx) {
    if (voiceOut) return voiceOut;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -9; lim.knee.value = 2; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.15;
    const m = window.Rumpus.music;
    lim.connect(m && m.audio && m.audio().ctx === ctx ? m.audio().out : ctx.destination);
    voiceOut = lim;
    return lim;
  }
  /** @param {AudioContext} ctx @returns {NarratorPlayer} */
  function playback(ctx) {
    if (player) return player;
    const created = R.narratorAudio.createPlayer(ctx, voiceBus(ctx), (/** @type {number} */ seconds) => {
      talkUntil = Math.max(talkUntil, Date.now() + seconds * 1000);
      if (R.music && R.music.duck) R.music.duck(seconds * 1000, 0.45); // as long as he really talks
      wake();
    });
    player = created;
    return created;
  }

  /** One line for the lobby: what the 🎙 picker will actually sound like right now. */
  function status() {
    if (voiceId === 'classic' || voiceId.startsWith('sys:')) return '';
    if (engine === 'loading') return 'natural voice loading…';
    if (engine === 'none') return 'no natural voice here — using the robot voice';
    if (tooSlow()) return 'this device is too slow for the natural voice — using the robot voice';
    return 'natural voice ready';
  }
  let lastStatus = '';
  setInterval(() => { const s = status(); if (s !== lastStatus) { lastStatus = s; document.dispatchEvent(new CustomEvent('cf:voice', { detail: s })); } }, 500);

  /** Can the natural voice speak right now? (While it loads, lines wait for it.) */
  const naturalOn = () => voiceId !== 'classic' && !voiceId.startsWith('sys:') && engine !== 'none' && !tooSlow();

  /** Finish a shared synthesis job exactly once. @param {EnsureJob} job @param {boolean} ok */
  function finishJob(job, ok) {
    if (job.remaining < 0) return;
    job.remaining = -1;
    ensuring.delete(job.key);
    workerJobs.delete(job.id);
    job.done(ok);
    if (!ok) for (const listener of [...job.listeners]) listener.fail();
  }

  /** The worker dropped this job for a newer one. Silent preparation just ends; if the current line has
   * joined it since, what is still missing is asked for again. @param {EnsureJob} job */
  function redoJob(job) {
    if (!worker || !activeSpeech || activeSpeech.job !== job) { finishJob(job, false); return; }
    workerJobs.delete(job.id);
    job.id = ++jobSeq;
    const indexes = job.list.map((_, k) => k).filter((k) => !job.buffers.has(k));
    workerJobs.set(job.id, { job, indexes });
    worker.postMessage({ id: job.id, parts: indexes.map((k) => job.list[k]), voice: job.voice, background: false });
  }

  /** Cache and fan out one completed chunk to every listener (speech and silent preparation).
   * @param {EnsureJob} job @param {number} k @param {AudioBuffer} buf @param {VoiceMeta} meta */
  function completePart(job, k, buf, meta) {
    if (job.remaining < 0) return;
    made.set(job.voice + '|' + job.list[k], buf);
    job.buffers.set(k, buf);
    job.meta.set(k, meta);
    job.remaining--;
    for (const listener of [...job.listeners]) listener.part(k, buf, meta);
    if (job.remaining === 0) finishJob(job, true);
  }

  /** Remove one listener without aborting a request another listener still needs.
   * @param {EnsureJob} job @param {JobListener} listener */
  function cancelListener(job, listener) {
    job.listeners.delete(listener);
    if (job.listeners.size || job.remaining < 0) return;
    job.abort();
    finishJob(job, false);
  }

  /** Synthesize a line into cache. Existing jobs are shared and replay their completed chunks.
   * @param {string} t @param {string} voice @param {AudioContext} ctx @param {boolean} background
   * @param {JobListener} listener @returns {EnsureJob} */
  function ensureLine(t, voice, ctx, background, listener) {
    const list = R.narratorAudio.parts(t);
    const key = voice + '|' + t;
    const existing = ensuring.get(key);
    if (existing) {
      const escalate = existing.background && !background;
      existing.background = existing.background && background;
      if (escalate && engine === 'worker' && worker) worker.postMessage({ boost: true, id: existing.id });
      if (escalate) lane.pump(); // its parts still in the queue go now
      existing.listeners.add(listener);
      for (const [k, buf] of existing.buffers) listener.part(k, buf, { ...(existing.meta.get(k) || {}), cached: true });
      return existing;
    }

    /** @type {(ok: boolean) => void} */
    let resolve = () => {};
    const promise = new Promise((/** @type {(ok: boolean) => void} */ r) => { resolve = r; });
    /** @type {EnsureJob} */
    const job = {
      key, id: ++jobSeq, list, voice, buffers: new Map(), meta: new Map(), listeners: new Set([listener]),
      background, remaining: 0, promise, done: resolve, abort: () => {},
    };
    ensuring.set(key, job);
    /** @type {number[]} */
    const todo = [];
    for (let k = 0; k < list.length; k++) {
      const hit = made.get(voice + '|' + list[k]);
      if (hit) { job.buffers.set(k, hit); job.meta.set(k, { cached: true }); }
      else todo.push(k);
    }
    job.remaining = todo.length;
    for (const [k, buf] of job.buffers) listener.part(k, buf, { cached: true });
    if (!todo.length) { finishJob(job, true); return job; }

    /** @type {(() => void)[]} */
    const aborts = [];
    job.abort = () => {
      for (const abort of aborts) abort();
      if (workerJobs.has(job.id) && worker) worker.postMessage({ cancelId: job.id });
    };
    if (engine === 'worker') {
      workerJobs.set(job.id, { job, indexes: todo });
      /** @type {Worker} */ (worker).postMessage({ id: job.id, parts: todo.map((k) => list[k]), voice, background });
      return job;
    }

    // Server: requests share this job; ordered playback is handled by each listener's `early` map.
    for (const part of todo) {
      const ac = new AbortController();
      let requestedAt = performance.now();
      const get = () => { requestedAt = performance.now(); return fetch(`${base}api/voice/say?v=${encodeURIComponent(voice)}&t=${encodeURIComponent(list[part])}${job.background ? '&bg=1' : ''}`, { signal: ac.signal })
        .then(async (r) => {
          if (!r.ok) throw new Error('voice ' + r.status);
          const queueMs = Number(r.headers.get('x-voice-queue-ms')) || 0;
          const inferenceMs = Number(r.headers.get('x-voice-inference-ms')) || 0;
          const encodeMs = Number(r.headers.get('x-voice-encode-ms')) || 0;
          const cached = r.headers.get('x-voice-cached') === '1';
          const ab = await r.arrayBuffer();
          const decodeAt = performance.now();
          const buf = await ctx.decodeAudioData(ab);
          completePart(job, part, buf, {
            queueMs, inferenceMs, encodeMs, responseMs: decodeAt - requestedAt,
            decodeMs: performance.now() - decodeAt, cached,
          });
        })
        .catch((e) => {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          job.abort();
          finishJob(job, false);
        }); };
      const unqueue = lane.add(get, () => !job.background);
      aborts.push(() => { unqueue(); ac.abort(); });
    }
    return job;
  }

  /** Run a silent prepare after the engine is ready. @param {string} t @param {string} voice
   * @param {VoiceTrace} trace */
  async function runPrepare(t, voice, trace) {
    if (!enabled || engine === 'none' || (R.i18n && R.i18n.lang() === 'fr')) return false;
    trace.mark('ready');
    const ctx = await audio();
    if (!ctx || !enabled) return false;
    trace.mark('unlocked');
    const job = ensureLine(t, voice, ctx, true, {
      part: (k, buf, meta) => trace.chunk(k, { ...meta, durationMs: buf.duration * 1000 }),
      fail: () => {},
    });
    return job.promise;
  }

  /** Start every prepare that waited for engine readiness. */
  function flushPrepare() {
    const jobs = [...prepareWaiting.values()];
    prepareWaiting.clear();
    for (const job of jobs) void runPrepare(job.t, job.voice, job.trace).then((ok) => job.done(ok));
  }

  /** Resolve loading prepares as unavailable, not as speech errors. */
  function failPrepare() {
    for (const job of prepareWaiting.values()) job.done(false);
    prepareWaiting.clear();
  }

  /** Prepare a line into cache without speech, ducking, cancellation, or a speech-bubble change.
   * @param {string} text @param {string} [voice] @returns {Promise<boolean>} */
  function prepare(text, voice = voiceId) {
    const t = speakable(text);
    const trace = R.narratorAudio.createTrace();
    traces.prepare = trace;
    if (!t || !enabled || !VOICES.slice(0, -1).some((v) => v[0] === voice) || (R.i18n && R.i18n.lang() === 'fr') || engine === 'none' || tooSlow()) return Promise.resolve(false);
    const key = voice + '|' + t;
    const already = prepareWaiting.get(key);
    if (already) return already.promise;
    if (engine !== 'loading') return runPrepare(t, voice, trace);
    /** @type {(ok: boolean) => void} */
    let done = () => {};
    const promise = new Promise((/** @type {(ok: boolean) => void} */ r) => { done = r; });
    prepareWaiting.set(key, { t, voice, trace, promise, done });
    return promise;
  }

  /** Speak with Kokoro, part by part. Falls back to the classic voice only if it fails.
   * @param {string} t @param {{ patience?: number, last?: boolean, done?: (ok: boolean) => void, trace?: VoiceTrace }} [opt] */
  async function speakNatural(t, opt = {}) {
    stopNatural();
    const done = opt.done || (() => {});
    const trace = opt.trace || R.narratorAudio.createTrace();
    traces.speak = trace;
    if (engine === 'loading') { // loading is not lateness
      const w = waiting = { t, trace };
      setTimeout(() => { if (waiting === w) speakWaiting(); }, LOADING_MS);
      done(false);
      return;
    }
    trace.mark('ready');
    const id = ++seq;
    const ctx = await audio();
    if (id !== seq) return; // replaced or muted while the browser unlocked audio
    if (!ctx || engine === 'none') { done(false); await classic(t, false); return; }
    trace.mark('unlocked');
    playback(ctx).startLine();
    const list = R.narratorAudio.parts(t);
    const t0 = Date.now();
    let got = 0;
    let started = false;
    /** Parts that arrived early, waiting for the ones before them. @type {Map<number, AudioBuffer>} */
    const early = new Map();
    let late = setTimeout(() => {
      if (started || id !== seq) return;
      lateLines++;
      lateAt = Date.now();
      if (lateLines >= LATE_LIMIT) console.warn('[narrator] this TV is too slow for the natural voice — using the classic one for a while');
      stopNatural();
      done(false);
      void classic(t, false, false, opt.last);
    }, opt.patience || firstPartMs(list[0] || ''));
    /** A part after the first failed or never came: the classic voice reads the rest, after what is already booked. */
    const finishClassic = () => {
      clearTimeout(late);
      if (id !== seq || got >= list.length) return;
      const current = activeSpeech;
      activeSpeech = null;
      if (current) cancelListener(current.job, current.listener);
      void classic(list.slice(got).join(' '), false, true, opt.last);
    };
    const play = (/** @type {number} */ k, /** @type {AudioBuffer} */ buf, /** @type {VoiceMeta} */ meta) => {
      trace.chunk(k, { ...meta, durationMs: buf.duration * 1000 });
      early.set(k, buf);
      while (early.has(got)) {
        const b = /** @type {AudioBuffer} */ (early.get(got));
        early.delete(got);
        const at = playback(ctx).schedule(b, { last: got === list.length - 1 });
        const scheduledAt = performance.now();
        const outputMs = 1000 * ((/** @type {AudioContext & { outputLatency?: number }} */ (ctx).outputLatency || 0) + (ctx.baseLatency || 0));
        let audibleAt = scheduledAt + (at - ctx.currentTime) * 1000 + outputMs;
        if (typeof ctx.getOutputTimestamp === 'function') {
          const stamp = ctx.getOutputTimestamp();
          if (typeof stamp.contextTime === 'number' && typeof stamp.performanceTime === 'number' && stamp.contextTime > 0) {
            audibleAt = stamp.performanceTime + (at - stamp.contextTime) * 1000;
          }
        }
        trace.chunk(got, { scheduledMs: trace.elapsed(scheduledAt), audibleMs: trace.elapsed(audibleAt), leadMs: Math.max(0, (at - ctx.currentTime) * 1000) });
        if (!started) {
          started = true; clearTimeout(late); lateLines = 0; info.firstMs = Date.now() - t0;
          done(true); // audio() awaited the running context; this is not a suspended-context false positive
        }
        got++;
        clearTimeout(late);
        if (got < list.length) late = setTimeout(finishClassic, playback(ctx).left() * 1000 + firstPartMs(list[got]));
      }
    };
    const listener = /** @type {JobListener} */ ({
      part: play,
      fail: () => { clearTimeout(late); if (id === seq && started) finishClassic(); else if (id === seq) { stopNatural(); done(false); void classic(t, false, false, opt.last); } },
    });
    const job = ensureLine(t, voiceId, ctx, false, listener);
    activeSpeech = { job, listener };
  }

  /** The browser's own voice closest to the chosen narrator (accent, then female/male by name —
   * browsers don't say which is which). Only used when the natural voice can't run. @param {boolean} fr */
  function browserVoice(fr) {
    // (An online voice fails at the cottage: only when there's no other.)
    const every = speechSynthesis.getVoices(), local = every.filter((v) => v.localService);
    const all = local.length ? local : every;
    const lang = fr ? 'fr' : voiceId[0] === 'b' ? 'en-GB' : 'en-US';
    const female = voiceId[1] !== 'm';
    const FEMALE = /female|samantha|victoria|karen|moira|tessa|fiona|zira|hazel|susan|aria|jenny|libby|sonia|emma|amelie|denise|woman/i;
    const MALE = /\bmale|daniel|alex|fred|george|david|mark|ryan|guy|thomas|oliver|arthur|henri|\bman\b/i;
    const score = (/** @type {SpeechSynthesisVoice} */ v) => (v.lang.replace('_', '-').startsWith(lang) ? 4 : v.lang.startsWith(lang.slice(0, 2)) ? 2 : 0)
      + ((female ? FEMALE : MALE).test(v.name) ? 1.5 : (female ? MALE : FEMALE).test(v.name) ? -1 : 0);
    return all.toSorted((a, b) => score(b) - score(a))[0] || null;
  }

  // ---- The website's classic voice: espeak-ng in a worker (robot-worker.js). The browser's own voice is
  // only the last resort: many TVs and Chrome on Linux have none, and then speak() just errors in silence.
  /** @type {Worker | null} */
  let robot = null;
  let robotSeq = 0;
  /** @type {Map<number, { ok: (d: any) => void, no: (e: Error) => void }>} */
  const robotJobs = new Map();
  /** How long a robot line may take (its first one loads ~2 MB) before the browser's voice is tried. */
  const ROBOT_MS = 6000;
  /** @param {string} text '' = only load it @param {string} voice @returns {Promise<any>} */
  function askRobot(text, voice) {
    return new Promise((ok, no) => {
      const id = ++robotSeq;
      const timer = setTimeout(() => { robotJobs.delete(id); no(new Error('robot voice: too slow')); }, text ? ROBOT_MS : 60000);
      const end = (/** @type {() => void} */ f) => { clearTimeout(timer); robotJobs.delete(id); f(); };
      robotJobs.set(id, { ok: (d) => end(() => ok(d)), no: (e) => end(() => no(e)) });
      if (!robot) {
        const w = robot = new Worker(base + 'robot-worker.js', { type: 'module' });
        w.onmessage = (e) => {
          const job = robotJobs.get(e.data.id);
          if (job) { if (e.data.error) job.no(new Error(e.data.error)); else job.ok(e.data); }
        };
        w.onerror = () => { w.terminate(); if (robot === w) robot = null; for (const job of [...robotJobs.values()]) job.no(new Error('robot voice: worker failed')); };
      }
      robot.postMessage({ id, text, voice });
    });
  }
  if (C) askRobot('', '').catch((e) => console.warn('[narrator]', e)); // ready before the first line

  /** One classic line as sound: made on this TV (website) or by the server (Docker).
   * @param {AudioContext} ctx @param {string} t @param {boolean} fr @param {AbortSignal} signal @returns {Promise<AudioBuffer>} */
  async function classicBuffer(ctx, t, fr, signal) {
    if (C) {
      const d = await askRobot(t.replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, ' '), fr ? 'fr-fr+m3' : (voiceId[0] === 'b' ? 'en-gb' : 'en-us') + (/^[ab]f_/.test(voiceId) ? '+f2' : '+m3'));
      const buf = ctx.createBuffer(1, d.samples.length, d.rate);
      buf.copyToChannel(d.samples, 0);
      return buf;
    }
    const get = () => fetch('/api/tts?text=' + encodeURIComponent(t) + (fr ? '&lang=fr' : ''), { signal });
    let r = await get();
    for (let k = 0; r.status === 503 && k < 4; k++) { // busy with other lines
      await new Promise((ok) => { setTimeout(ok, 400); });
      if (signal.aborted) break;
      r = await get();
    }
    if (!r.ok) throw new Error('classic voice ' + r.status);
    return ctx.decodeAudioData(await r.arrayBuffer());
  }

  /** Nothing else could read it: wait as long as it takes for the natural voice (late beats never). @param {string} t @param {boolean} fr @param {boolean} last */
  function naturalAnyway(t, fr, last) {
    if (last || fr || voiceId === 'classic' || voiceId.startsWith('sys:') || (engine !== 'worker' && engine !== 'server')) {
      console.warn('[narrator] this line had no voice at all:', t);
      return;
    }
    void speakNatural(t, { patience: 60000, last: true });
  }

  /** The browser's own voice, when the classic one failed. @param {string} t @param {boolean} fr @param {boolean} last */
  function browserSpeak(t, fr, last) {
    if (!hasSpeech || !speechSynthesis.getVoices().length) { naturalAnyway(t, fr, last); return; }
    const u = new SpeechSynthesisUtterance(t);
    u.lang = fr ? 'fr-FR' : voiceId[0] === 'b' ? 'en-GB' : 'en-US';
    const v = browserVoice(fr);
    if (v) u.voice = v;
    speakUtterance(u, () => naturalAnyway(t, fr, last));
  }

  /** espeak-ng through the shared voice bus, or the browser's own voice as a last resort.
   * @param {string} t @param {boolean} fr @param {boolean} [append] go on after the parts already booked
   * @param {boolean} [last] the natural voice has already had its second chance */
  async function classic(t, fr, append = false, last = false) {
    const id = ++seq;
    const ctx = await audio();
    if (id !== seq) return;
    if (!ctx) { browserSpeak(t, fr, last); return; }
    if (!append) playback(ctx).startLine();
    const ac = new AbortController();
    classicAbort = ac;
    try {
      const buf = await classicBuffer(ctx, t, fr, ac.signal);
      if (id === seq) playback(ctx).schedule(buf, { last: true });
    } catch (e) {
      if (id === seq && !(e instanceof DOMException && e.name === 'AbortError')) browserSpeak(t, fr, last);
    } finally {
      if (classicAbort === ac) classicAbort = null;
    }
  }

  // 30 fps clock: bob while idle, flap the mouth while talking, jump when cheering. Rocco is on the
  // clock only while he's out (say/cheer wake him; he leaves it once he's away again), and the DOM is
  // written only when his pose or height changes.
  let shownPose = '', shownBob = NaN, isAway = true;
  /** @type {(() => void) | null} */
  let offClock = null;
  /** @param {number} frame */
  function tick(frame) {
    const now = Date.now();
    const cheering = now < cheerUntil;
    const talking = now < talkUntil;
    const f = cheering ? 'cheer' : talking && frame % 8 < 4 ? 'talk' : 'idle';
    if (f !== shownPose) { shownPose = f; img.src = R.sprites.roccoUrl(f); }
    const bob = Math.round(cheering ? -Math.abs(Math.sin(frame / 4)) * 18 : (frame % 30 < 15 ? 0 : -3));
    if (bob !== shownBob) { shownBob = bob; img.style.transform = `translateY(${bob}px)`; }
    if (bubbleUntil && now > bubbleUntil) { bubble.hidden = true; bubbleUntil = 0; }
    // He pops up from the bottom edge to say his line (or cheer), and ducks back down after it.
    if (talking || cheering || !bubble.hidden) lastActive = now;
    const away = now - lastActive > 700;
    if (away !== isAway) { isAway = away; el.classList.toggle('away', away); }
    if (away && offClock) { offClock(); offClock = null; }
  }
  /** Put Rocco on the clock (he has something to say or cheer about). */
  tick(R.clock.frame()); // the idle pose, before he's first needed
  function wake() {
    lastActive = Date.now();
    if (!offClock) offClock = R.clock.add(tick);
  }

  /** Spoken version of on-screen text: blanks read as "blank". @param {string} text */
  const speakable = (text) => text.replace(/_{2,}/g, ' blank ').replace(/\s+/g, ' ').trim().slice(0, 1000);

  /** @param {string} text */
  function say(text) {
    const t = speakable(text);
    if (!t) return;
    bubble.textContent = t.length > 140 ? t.slice(0, 139).replace(/\s+\S*$/, '') + '…' : t; // the voice says it all
    bubble.hidden = false;
    const ms = Math.min(9000, 1500 + t.length * 60); // the bubble makes room again; the voice may go on
    bubbleUntil = Date.now() + ms;
    talkUntil = Date.now() + 600 + t.length * 55;
    wake();
    if (!enabled) return;
    hush();
    stopNatural();
    waiting = null;
    if (!/[\p{L}\p{N}]/u.test(t)) return; // only symbols: nothing to read
    const fr = !!(R.i18n && R.i18n.lang() === 'fr');
    if (R.music && R.music.duck) R.music.duck(Math.min(5000, 800 + t.length * 70), 0.45); // until he starts; then for as long as he talks
    // Kokoro speaks English only; French rooms, the "Classic robot" choice and TVs without the
    // model (or too slow for it) use the classic voice.
    if (!fr && voiceId.startsWith('sys:') && speakSystem(t)) return;
    if (fr || !naturalOn()) { void classic(t, fr); return; }
    void speakNatural(t);
  }

  function cheer() { cheerUntil = Date.now() + 1500; wake(); }

  R.host = {
    say, cheer, prepare,
    /** Not another word (the game was ended). */
    stop() { hush(); stopNatural(); waiting = null; bubbleUntil = Math.min(bubbleUntil, Date.now()); talkUntil = 0; },
    /** Is a line being made or read right now? */
    speaking: () => !!((activeSpeech && activeSpeech.job.remaining > 0) || waiting || classicAbort || (player && player.left() > 0)
      || (hasSpeech && (speechSynthesis.speaking || speechSynthesis.pending))),
    isEnabled: () => enabled,
    /** @param {boolean} on */
    setEnabled(on) { enabled = on; R.store('rumpus.narrator', on); if (!on) { hush(); stopNatural(); waiting = null; } },
    /** @param {boolean} on */
    show(on) { el.hidden = !on; },
    voices: voiceList,
    voiceStatus: status,
    voice: () => voiceId,
    /** @param {string} id */
    setVoice(id) { voiceId = id; lateLines = 0; R.store('rumpus.voice', id); },
    /** True once the natural voice is loaded (tests / the debug panel). */
    natural: () => engine === 'server' || engine === 'worker',
    /** Speak with the natural voice only; resolves whether it worked (tests). */
    testNatural: (/** @type {string} */ t, /** @type {number} */ ms) => new Promise((/** @type {(ok: boolean) => void} */ res) => { void speakNatural(speakable(t), { patience: ms, done: res }); }),
    /** Threads, last-line timing spans, and output-clock details (debug/tests; no unbounded log). */
    voiceInfo: () => ({
      ...info, isolated: !!window.crossOriginIsolated,
      timing: traces.speak ? traces.speak.snapshot() : null,
      prepareTiming: traces.prepare ? traces.prepare.snapshot() : null,
      contextState: actx ? actx.state : null,
      sampleRate: actx ? actx.sampleRate : null,
      baseLatency: actx ? actx.baseLatency || 0 : null,
      outputLatency: actx ? /** @type {AudioContext & { outputLatency?: number }} */ (actx).outputLatency || 0 : null,
    }),
    /** Tests: the boost chosen once for a line (peaks stay under VOICE_PEAK). */
    voicePeakGain: R.narratorAudio.lineGain,
  };
})();

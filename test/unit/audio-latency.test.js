'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '../..');
global.window = { Rumpus: {} };
require('../../public/narrator-audio.js');
const narrator = window.Rumpus.narratorAudio;
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('worker queue serializes inference, keeps one pending newest job, and discards stale output', async () => {
  const { createNewestWins } = await import(pathToFileURL(path.join(ROOT, 'public/tts-queue.mjs')).href);
  const gates = new Map();
  /** @type {Record<number, ReturnType<typeof deferred>>} */
  const gate = (/** @type {number} */ id) => {
    const d = deferred(); gates.set(id, d); return d;
  };
  const g1 = gate(1), g3 = gate(3);
  /** @type {number[]} */
  const order = [];
  /** @type {number[]} */
  const outputs = [];
  let active = 0, maxActive = 0;
  const queue = createNewestWins(async (/** @type {{ id: number }} */ job, /** @type {() => boolean} */ isCurrent) => {
    active++; maxActive = Math.max(maxActive, active);
    order.push(job.id);
    await gates.get(job.id).promise;
    if (isCurrent()) outputs.push(job.id);
    active--;
  });
  queue.submit({ id: 1 });
  queue.submit({ id: 2 });
  queue.submit({ id: 3 }); // replaces pending 2
  assert.deepStrictEqual(order, [1]);
  assert.strictEqual(maxActive, 1, 'only one generate() is in flight');
  g1.resolve();
  await settle();
  assert.deepStrictEqual(order, [1, 3], 'stale pending 2 never runs');
  assert.deepStrictEqual(outputs, [], 'superseded active output is discarded');
  g3.resolve();
  await queue.idle();
  assert.deepStrictEqual(outputs, [3]);
  assert.strictEqual(maxActive, 1);
});

test('background preparation never cancels speech; speech supersedes background and boost escalates one job', async () => {
  const { createNewestWins } = await import(pathToFileURL(path.join(ROOT, 'public/tts-queue.mjs')).href);
  const gates = new Map();
  const gate = (/** @type {number} */ id) => { const d = deferred(); gates.set(id, d); return d; };
  const g1 = gate(1), g3 = gate(3), g4 = gate(4), g10 = gate(10), g11 = gate(11);
  /** @type {number[]} */
  const order = [], outputs = [];
  const queue = createNewestWins(async (/** @type {{ id: number }} */ job, /** @type {() => boolean} */ isCurrent) => {
    order.push(job.id);
    await gates.get(job.id).promise;
    if (isCurrent()) outputs.push(job.id);
  });
  queue.submit({ id: 1 });
  queue.submit({ id: 2, background: true });
  queue.submit({ id: 3, background: true }); // newest waiting preparation replaces the older one
  g1.resolve();
  await settle();
  assert.deepStrictEqual(order, [1, 3]);
  queue.submit({ id: 4 }); // foreground can drop an active background inference
  g3.resolve();
  await settle();
  assert.deepStrictEqual(order, [1, 3, 4]);
  assert.deepStrictEqual(outputs, [1], 'inactive background output is dropped');
  g4.resolve();
  await queue.idle();
  assert.deepStrictEqual(outputs, [1, 4]);

  // boost() escalates prepared job 10 to foreground, so later background 11 waits instead of replacing it.
  // Cancelling foreground speech drops 10's result but must not throw away useful preparation 11.
  queue.submit({ id: 10, background: true });
  queue.boost(10);
  queue.submit({ id: 11, background: true });
  queue.cancelForeground();
  g10.resolve();
  await settle();
  assert.deepStrictEqual(order, [1, 3, 4, 10, 11], 'background 11 survives cancellation of foreground 10');
  assert.deepStrictEqual(outputs, [1, 4], 'cancelled foreground result 10 is discarded');
  g11.resolve();
  await queue.idle();
  assert.deepStrictEqual(outputs, [1, 4, 11]);
});

test('worker queue recovers from a rejected inference and cancels a pending job by id', async () => {
  const { createNewestWins } = await import(pathToFileURL(path.join(ROOT, 'public/tts-queue.mjs')).href);
  const g2 = deferred();
  /** @type {number[]} */
  const order = [];
  const queue = createNewestWins(async (/** @type {{ id: number, background?: boolean }} */ job) => {
    order.push(job.id);
    if (job.id === 1) throw new Error('synthetic inference failure');
    if (job.id === 2) await g2.promise;
  });
  queue.submit({ id: 1, background: true });
  await settle();
  queue.submit({ id: 2 });
  // While foreground 2 is active, prepared 3 waits; cancelling 3 must leave speech alone.
  queue.submit({ id: 3, background: true });
  queue.cancel(3);
  g2.resolve();
  await queue.idle();
  assert.deepStrictEqual(order, [1, 2], 'throwing does not stall the next job, and cancel(3) removed only 3');
});

test('audio trace records relative stages and merges ordered chunk spans', () => {
  let now = 100;
  const trace = narrator.createTrace(() => now);
  assert.strictEqual(trace.snapshot().requested, 0);
  now = 110; trace.mark('ready');
  now = 120; trace.mark('unlocked');
  now = 125;
  assert.strictEqual(trace.elapsed(), 25);
  trace.chunk(1, { inferenceMs: 40, durationMs: 500 });
  trace.chunk(0, { queueMs: 5, inferenceMs: 20, cached: false });
  trace.chunk(1, { scheduledMs: 80, audibleMs: 130, leadMs: 30 });
  trace.chunk(2, { cached: true, durationMs: 300 });
  const snap = trace.snapshot();
  assert.deepStrictEqual(snap, {
    requested: 0, ready: 10, unlocked: 20,
    chunks: [
      { index: 0, queueMs: 5, inferenceMs: 20, cached: false },
      { index: 1, inferenceMs: 40, durationMs: 500, scheduledMs: 80, audibleMs: 130, leadMs: 30 },
      { index: 2, cached: true, durationMs: 300 },
    ],
  });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(snap)), snap, 'debug snapshot is serializable');
  trace.chunk(0, { cached: true });
  assert.strictEqual(snap.chunks[0].cached, false, 'snapshot does not alias later trace mutations');
});

test('cache hits refresh recency and evict the least recently used entry', () => {
  const cache = narrator.createCache(2);
  const a = /** @type {any} */ ({ id: 'a' }), b = /** @type {any} */ ({ id: 'b' }), c = /** @type {any} */ ({ id: 'c' });
  cache.set('a', a); cache.set('b', b);
  assert.strictEqual(cache.get('a'), a);
  assert.deepStrictEqual(cache.keys(), ['b', 'a'], 'a hit moved a to the recent end');
  cache.set('c', c);
  assert.deepStrictEqual(cache.keys(), ['a', 'c']);
  assert.strictEqual(cache.get('b'), undefined, 'b, not recently used a, was evicted');
  cache.set('a', a);
  assert.deepStrictEqual(cache.keys(), ['c', 'a'], 'updating an existing key also refreshes recency');
});

function fakeNative(t) {
  const threads = require('worker_threads');
  const Original = threads.Worker;
  const holder = { worker: null };
  class FakeWorker extends EventEmitter {
    constructor() { super(); this.messages = []; holder.worker = this; }
    unref() {}
    postMessage(/** @type {any} */ message) { this.messages.push(message); }
  }
  threads.Worker = FakeWorker;
  const module = require.resolve('../../core/voice.js');
  delete require.cache[module];
  const voice = require(module);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-voice-timing-'));
  fs.mkdirSync(path.join(dir, 'model'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'model', 'config.json'), '{}');
  t.after(() => {
    threads.Worker = Original;
    delete require.cache[module];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { voice, dir, worker: () => holder.worker };
}

test('native voice reports queue/inference/encode timing and serves a cache hit without inference', async (t) => {
  const { voice, dir, worker } = fakeNative(t);
  voice.start(dir);
  /** @type {any} */
  let missTiming = null;
  const first = voice.speak('Timed line', 'af_heart', () => false, (/** @type {any} */ timing) => { missTiming = timing; });
  worker().emit('message', { ready: true });
  const job = worker().messages[0];
  worker().emit('message', { id: job.id, rate: 24000, samples: new Float32Array([0.1]), inferenceMs: 12.5 });
  const wav = await first;
  assert.ok(wav);
  assert.strictEqual(missTiming.cached, false);
  assert.strictEqual(missTiming.inferenceMs, 12.5);
  assert.ok(missTiming.queueMs >= 0 && missTiming.encodeMs >= 0);
  const messages = worker().messages.length;

  /** @type {any} */
  let hitTiming = null;
  const second = await voice.speak('Timed line', 'af_heart', () => false, (/** @type {any} */ timing) => { hitTiming = timing; });
  assert.ok(second);
  assert.deepStrictEqual(hitTiming, { cached: true, queueMs: 0, inferenceMs: 0, encodeMs: 0 });
  assert.strictEqual(worker().messages.length, messages, 'a cache hit does not queue another native inference');
});

test('server exposes timing headers from voice results before sending WAV', () => {
  const server = read('server.js');
  assert.match(server, /X-Voice-Cached/);
  assert.match(server, /X-Voice-Queue-Ms/);
  assert.match(server, /X-Voice-Inference-Ms/);
  assert.match(server, /X-Voice-Encode-Ms/);
  assert.match(server, /res\.set\(\{[\s\S]*'X-Voice-Cached'[\s\S]*\}\);[\s\S]*res\.type\('audio\/wav'\)/);
});

function fakeAudio() {
  /** @type {{ starts: number[], stops: number[], connect: (n: any) => any }[]} */
  const sourceLog = [];
  const ctx = {
    currentTime: 10, state: 'running', sampleRate: 48000, baseLatency: 0.01, outputLatency: 0.05,
    destination: {},
    sources: sourceLog,
    resume() { this.state = 'running'; return Promise.resolve(); },
    getOutputTimestamp() { return { contextTime: this.currentTime - 0.02, performanceTime: 1000 }; },
    createBuffer(/** @type {number} */ channels, /** @type {number} */ length, /** @type {number} */ rate) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels, duration: length / rate,
        getChannelData: () => data,
        copyToChannel(/** @type {ArrayLike<number>} */ src) { data.set(src); },
      };
    },
    decodeAudioData() { return Promise.resolve(ctx.createBuffer(1, 4800, 24000)); },
    createBufferSource() {
      const src = {
        buffer: null, starts: [], stops: [], onended: null,
        connect() { return this; },
        start(/** @type {number} */ at) { this.starts.push(at); },
        stop(/** @type {number} */ at) { this.stops.push(at); },
      };
      sourceLog.push(src);
      return src;
    },
    createGain() {
      const node = {
        gain: {
          value: 1,
          setValueAtTime(/** @type {number} */ v) { this.value = v; },
          linearRampToValueAtTime(/** @type {number} */ v) { this.value = v; },
          cancelAndHoldAtTime() {}, cancelScheduledValues() {},
        },
        connect() { return this; },
      };
      return node;
    },
    createDynamicsCompressor() {
      return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} };
    },
    createOscillator() { return { frequency: { setValueAtTime() {} }, connect() { return this; }, start() {}, stop() {} }; },
  };
  return ctx;
}

/** @param {any} [voice] what /api/voice answers */
function createHost(voice = { available: true, status: 'ready', server: false, dtype: 'uint8' }) {
  /** @type {string[]} lines the classic voice was asked for */
  const classicLines = [];
  const audio = fakeAudio();
  /** @type {{ posted: any[], onmessage: ((e: any) => void) | null, onerror: (() => void) | null }[]} */
  const workers = [];
  class FakeWorker {
    constructor(/** @type {string} */ _url, /** @type {any} */ _opts) {
      this.posted = []; this.onmessage = null; this.onerror = null;
      workers.push(this);
    }
    postMessage(/** @type {any} */ message) { this.posted.push(message); }
  }
  const bubbles = { textContent: '', hidden: true };
  const img = { src: '', style: {} };
  const document = {
    body: { appendChild() {} },
    createElement() {
      return {
        id: '', innerHTML: '',
        classList: { add() {}, toggle() {}, contains() { return false; } },
        querySelector(/** @type {string} */ sel) { return sel === '.rocco-img' ? img : sel === '.rocco-bubble' ? bubbles : null; },
      };
    },
    dispatchEvent() {},
  };
  const store = { 'rumpus.narrator': true, 'rumpus.voice': 'af_heart' };
  let clock = 1000;
  const timers = new Map(); let timerSeq = 0;
  let duckCalls = 0;
  let roccoPose = '';
  const R = {
    narratorAudio: narrator,
    store: (/** @type {string} */ key, /** @type {any} */ value) => {
      if (value === undefined) return store[key] === undefined ? null : store[key];
      store[key] = value; return value;
    },
    music: {
      audio: () => ({ ctx: audio, out: { id: 'voice-noise' } }),
      duck: () => { duckCalls++; }, isEnabled: () => false, sfx: {},
    },
    sprites: { roccoUrl: (/** @type {string} */ pose) => { roccoPose = pose; return pose; } },
    clock: { frame: () => 0, add: (/** @type {any} */ _fn) => () => {} },
    i18n: { lang: () => 'en' },
  };
  const windowObj = { Rumpus: R, crossOriginIsolated: true };
  const fetch = async (/** @type {string} */ url) => {
    if (url === '/api/voice') {
      return { ok: true, json: async () => voice };
    }
    if (url.startsWith('/api/tts?text=')) {
      classicLines.push(decodeURIComponent(url.slice('/api/tts?text='.length)));
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    }
    throw new Error('unexpected fetch ' + url);
  };
  const context = {
    window: windowObj, document, console, fetch, Worker: FakeWorker, AudioContext: class {},
    performance: { now: () => clock },
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (/** @type {number} */ id) => { timers.delete(id); },
    setInterval: () => { return 1; },
    clearInterval: () => {},
    CustomEvent: class { constructor(/** @type {string} */ type, opts) { this.type = type; this.detail = opts && opts.detail; } },
    SpeechSynthesisUtterance: class {},
    DOMException: class extends Error {},
    AbortController,
  };
  vm.runInNewContext(read('public/host-character.js'), context);
  const host = windowObj.Rumpus.host;
  return {
    host, audio, workers, bubbles, R, classicLines,
    /** Run the pending timers of this length. @param {(ms: number) => boolean} which */
    fire(which) { for (const [id, t] of [...timers]) if (which(t.ms)) { timers.delete(id); t.fn(); } },
    get duckCalls() { return duckCalls; },
    get pose() { return roccoPose; },
    clockNow: () => clock,
    advance: (/** @type {number} */ ms) => { clock += ms; },
    timers,
    /** @param {any} message */
    deliver(message) {
      assert.ok(workers.length, 'worker created');
      /** @type {any} */ (workers[workers.length - 1]).onmessage({ data: message });
    },
  };
}

async function readyWorkerHost() {
  const f = createHost();
  await settle();
  assert.strictEqual(f.workers.length, 1);
  assert.strictEqual(f.workers[0].posted.length, 1, 'model load/warmup posted once');
  assert.strictEqual(f.workers[0].posted[0].dtype, 'uint8');
  f.workers[0].onmessage({ data: { ready: true, threads: 2 } });
  await settle();
  assert.strictEqual(f.host.natural(), true);
  assert.deepStrictEqual(f.host.voiceInfo().threads, 2);
  return f;
}

test('prepare is silent, does not interrupt speech or ducking, and say reuses its cached chunk', async () => {
  const f = await readyWorkerHost();
  const worker = f.workers[0];
  f.host.say('First line.');
  await settle();
  const first = worker.posted.filter((m) => m.parts).at(-1);
  assert.ok(first && first.background === false);
  f.advance(40);
  f.deliver({ id: first.id, k: 0, rate: 24000, samples: new Float32Array(4800), last: true, queueMs: 5, inferenceMs: 25 });
  await settle();
  assert.strictEqual(f.audio.sources.length, 1);
  assert.strictEqual(f.bubbles.textContent, 'First line.');
  assert.strictEqual(f.duckCalls, 1);
  const firstInfo = f.host.voiceInfo();
  assert.strictEqual(firstInfo.contextState, 'running');
  assert.strictEqual(firstInfo.sampleRate, 48000);
  assert.strictEqual(firstInfo.baseLatency, 0.01);
  assert.strictEqual(firstInfo.outputLatency, 0.05);
  assert.strictEqual(firstInfo.timing.chunks[0].queueMs, 5);
  assert.strictEqual(firstInfo.timing.chunks[0].inferenceMs, 25);
  assert.strictEqual(firstInfo.timing.chunks[0].durationMs, 200);
  assert.strictEqual(Math.round(firstInfo.timing.chunks[0].leadMs), 30, 'first chunk is booked 30 ms ahead');
  assert.ok(firstInfo.timing.chunks[0].scheduledMs >= 40);
  assert.ok(firstInfo.timing.chunks[0].audibleMs >= firstInfo.timing.chunks[0].scheduledMs);

  const beforeSources = f.audio.sources.length;
  const prepared = f.host.prepare('Second line.');
  await settle();
  const prep = worker.posted.filter((m) => m.parts).at(-1);
  assert.ok(prep && prep.parts[0] === 'Second line.' && prep.background === true, 'prefetch is background, never foreground speech');
  assert.strictEqual(f.bubbles.textContent, 'First line.', 'prepare does not change the bubble');
  assert.strictEqual(f.audio.sources.length, beforeSources, 'prepare does not schedule audio');
  assert.strictEqual(f.duckCalls, 1, 'prepare does not duck music again');
  f.advance(20);
  f.deliver({ id: prep.id, k: 0, rate: 24000, samples: new Float32Array(2400), last: true, queueMs: 0, inferenceMs: 10 });
  assert.strictEqual(await prepared, true);
  assert.strictEqual(f.audio.sources.length, beforeSources, 'completing a prepared chunk stays silent');
  assert.strictEqual(f.audio.sources[0].stops.length, 0, 'the active spoken line was never cancelled by prepare');

  const postCount = worker.posted.length;
  f.host.say('Second line.');
  await settle();
  assert.strictEqual(f.audio.sources.length, beforeSources + 1, 'say plays the prepared line');
  assert.strictEqual(worker.posted.length, postCount, 'say reuses the cached chunk without a new inference job');
  assert.ok(f.audio.sources[0].stops.length >= 1, 'say cancels the previous spoken line');
  assert.strictEqual(f.bubbles.textContent, 'Second line.');
  const sayTiming = f.host.voiceInfo().timing.chunks[0];
  assert.strictEqual(sayTiming.cached, true);
  assert.ok(f.host.voiceInfo().prepareTiming.chunks[0].durationMs === 100);
});

test('identical in-flight prepares coalesce, and say joins one active job without duplicate inference or doubled playback', async () => {
  const f = await readyWorkerHost();
  const worker = f.workers[0];
  const p1 = f.host.prepare('Dedupe line.');
  const p2 = f.host.prepare('Dedupe line.');
  await settle();
  let jobs = worker.posted.filter((m) => m.parts && m.parts[0] === 'Dedupe line.');
  assert.strictEqual(jobs.length, 1, 'two prepares share one worker job');
  assert.strictEqual(jobs[0].background, true);

  f.host.say('Dedupe line.');
  await settle();
  jobs = worker.posted.filter((m) => m.parts && m.parts[0] === 'Dedupe line.');
  assert.strictEqual(jobs.length, 1, 'the speech request joins the same in-flight job');
  const boosts = worker.posted.filter((m) => m.boost === true);
  assert.strictEqual(boosts.length, 1, 'joining speech boosts prepared work rather than starting another job');
  assert.strictEqual(boosts[0].id, jobs[0].id);

  f.deliver({ id: jobs[0].id, k: 0, rate: 24000, samples: new Float32Array(4800), last: true, inferenceMs: 30 });
  await settle();
  assert.strictEqual(await p1, true);
  assert.strictEqual(await p2, true);
  assert.strictEqual(f.audio.sources.length, 1, 'prepare listeners stay silent; only speech schedules audio');
  assert.strictEqual(f.bubbles.textContent, 'Dedupe line.');
});

test('a replaced spoken line cancels its worker job; stale data is ignored and only the new line schedules audio', async () => {
  const f = await readyWorkerHost();
  const worker = f.workers[0];
  f.host.say('Old speech.');
  await settle();
  const oldJob = worker.posted.filter((m) => m.parts && m.parts[0] === 'Old speech.').at(-1);
  assert.ok(oldJob);
  f.host.say('New speech.');
  await settle();
  const cancel = worker.posted.find((m) => m.cancelId === oldJob.id);
  assert.ok(cancel, 'cancelling speech asks the worker to drop its active job');
  const newJob = worker.posted.filter((m) => m.parts && m.parts[0] === 'New speech.').at(-1);
  assert.ok(newJob && newJob.id !== oldJob.id, 'the replacement line gets a distinct job id');
  f.deliver({ id: oldJob.id, k: 0, rate: 24000, samples: new Float32Array(4800), last: true });
  await settle();
  assert.strictEqual(f.audio.sources.length, 0, 'stale result is ignored');
  f.deliver({ id: newJob.id, k: 0, rate: 24000, samples: new Float32Array(4800), last: true });
  await settle();
  assert.strictEqual(f.audio.sources.length, 1, 'only the replacement schedules audio');
  assert.strictEqual(f.bubbles.textContent, 'New speech.');
});

test('host prefetch prepares only the same current public line, and still says it at the original time', () => {
  const hostSrc = read('public/host.js');
  const promptStart = hostSrc.indexOf('function narratePrompt(');
  const promptEnd = hostSrc.indexOf('/** When the current intro card goes away (showIntro). */');
  assert.ok(promptStart > 0 && promptEnd > promptStart, 'narratePrompt function found');
  const promptBody = hostSrc.slice(promptStart, promptEnd);
  /** @type {any[]} */
  const calls = [];
  /** @type {{ fn: () => void, ms: number }[]} */
  const timers = [];
  const context = vm.createContext({
    Date, state: { phase: 'trivia-question' }, isRevealPhase: (/** @type {string} */ p) => /reveal/.test(p),
    window: { Rumpus: { host: {
      prepare: (/** @type {string} */ text) => { calls.push(['prepare', text]); return Promise.resolve(true); },
      say: (/** @type {string} */ text) => { calls.push(['say', text]); },
    } } },
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { timers.push({ fn, ms }); return timers.length; },
  });
  vm.runInContext(`let lastSpoken = ''; let introUntil = Date.now() + 4000; ${promptBody}`, context);
  const fn = vm.runInContext('narratePrompt', context);
  fn({ prompt: 'Who is most likely to bring snacks?' });
  assert.deepStrictEqual(calls, [['prepare', 'Who is most likely to bring snacks?']], 'public prompt synthesis starts during the intro');
  assert.strictEqual(timers.length, 1);
  assert.ok(timers[0].ms > 0 && timers[0].ms <= 4000);
  timers[0].fn();
  assert.deepStrictEqual(calls, [
    ['prepare', 'Who is most likely to bring snacks?'],
    ['say', 'Who is most likely to bring snacks?'],
  ], 'the exact same text is spoken at its original time');

  // Without an intro wait, the prompt is not pre-synthesized: say owns the same immediate path as before.
  calls.length = 0; timers.length = 0;
  vm.runInContext('introUntil = Date.now() - 1', context);
  fn({ prompt: 'Immediate public prompt' });
  assert.deepStrictEqual(calls, [['say', 'Immediate public prompt']]);
  assert.strictEqual(timers.length, 0);

  // Everyone answered before the intro card left: the old screen's line isn't read over the new one.
  calls.length = 0;
  vm.runInContext('introUntil = Date.now() + 4000', context);
  fn({ prompt: 'A question that is already over' });
  vm.runInContext("state.phase = 'cg-reveal'", context);
  timers[0].fn();
  assert.deepStrictEqual(calls, [['prepare', 'A question that is already over']]);
  // A game's own line takes the prompt's place.
  vm.runInContext("introUntil = 0; state.phase = 'dd-answer'", context);
  calls.length = 0;
  fn({ prompt: 'Name a fish' }, 'Name a fish. Dive deep.');
  assert.deepStrictEqual(calls, [['say', 'Name a fish. Dive deep.']]);
});

test('game-specific narration uses the existing 400 ms delay for background preparation only', () => {
  const hostSrc = read('public/host.js');
  const start = hostSrc.indexOf('const impl = window.Rumpus.games[g.gameId];');
  const end = hostSrc.indexOf('// …and big moments:', start);
  assert.ok(start > 0 && end > start, 'game narration block found');
  const block = hostSrc.slice(start, end);
  /** @type {any[]} */
  const calls = [];
  /** @type {{ fn: () => void, ms: number }[]} */
  const timers = [];
  const context = vm.createContext({
    state: { phase: 'storm-vote' }, g: { gameId: 'storm' },
    window: { Rumpus: {
      games: { storm: { narrate: () => 'The crew returns with the laundry.' } },
      host: {
        prepare: (/** @type {string} */ text) => { calls.push(['prepare', text]); return Promise.resolve(true); },
        say: (/** @type {string} */ text) => { calls.push(['say', text]); },
      },
    } },
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { timers.push({ fn, ms }); return timers.length; },
  });
  vm.runInNewContext(block, context);
  assert.deepStrictEqual(calls, [['prepare', 'The crew returns with the laundry.']]);
  assert.strictEqual(timers.length, 1);
  assert.strictEqual(timers[0].ms, 400, 'visual delay is unchanged');
  timers[0].fn();
  assert.deepStrictEqual(calls, [
    ['prepare', 'The crew returns with the laundry.'],
    ['say', 'The crew returns with the laundry.'],
  ]);
  assert.match(hostSrc, /void window\.Rumpus\.host\.prepare\(text\)/);
  assert.match(hostSrc, /void window\.Rumpus\.host\.prepare\(line\)/);
  assert.strictEqual((hostSrc.match(/Rumpus\.host\.prepare\(/g) || []).length, 2, 'only the two delayed public-line sites prefetch');
});

test('browser worker script uses the serialized newest-wins queue and guards postMessage after awaits', () => {
  const worker = read('public/tts-worker.js');
  assert.match(worker, /import \{ createNewestWins \} from '\.\/tts-queue\.mjs'/);
  assert.match(worker, /const queue = createNewestWins\(run, /);
  assert.match(worker, /if \(!isCurrent\(\)\) return;/);
  assert.match(worker, /self\.postMessage\(\{[\s\S]*?queueMs:[\s\S]*?inferenceMs:/);
  assert.match(worker, /madeAt/);
  assert.match(worker, /if \(msg\.cancel\) \{ queue\.cancelForeground\(\); return; \}/);
  assert.match(worker, /queue\.cancel\(msg\.cancelId\)/);
  const html = read('public/host.html');
  assert.ok(html.indexOf('/narrator-audio.js') < html.indexOf('/host-character.js'));
});

// ---- every line is spoken (Dec 2026: questions were sometimes not read)
test('a line the natural voice cannot start in time is read by the classic voice; a long first part gets longer', async () => {
  const f = await readyWorkerHost();
  const waits = () => [...f.timers.values()].map((t) => t.ms).filter((ms) => ms >= 2000);
  f.host.say('Who is it?');
  await settle();
  const short = Math.max(...waits());
  f.fire((ms) => ms === short);
  await settle();
  assert.deepStrictEqual(f.classicLines, ['Who is it?'], 'late: spoken anyway');
  assert.strictEqual(f.audio.sources.length, 1);

  const question = 'What name is given to the unripe, whole or ground berries of the climbing vine Piper nigrum that people use in kitchens?';
  f.host.say(question);
  await settle();
  const long = Math.max(...waits());
  assert.ok(short >= 2000 && long > short + 500 && long <= 5000, `${short} ms, then ${long} ms`);
  f.fire((ms) => ms === long);
  await settle();
  assert.strictEqual(f.classicLines[1], question);

  // Two late lines in a row: classic from the start.
  const posted = f.workers[0].posted.length;
  f.host.say('Third line.');
  await settle();
  assert.deepStrictEqual(f.classicLines.slice(2), ['Third line.']);
  assert.ok(!f.workers[0].posted.slice(posted).some((m) => m.parts));
});

test('a line said while the natural voice still loads: the natural voice if it is ready soon, else the classic one, never both', async () => {
  const slow = createHost();
  await settle();
  slow.host.say('Too early.');
  await settle();
  slow.fire((ms) => ms === 2500);
  await settle();
  assert.deepStrictEqual(slow.classicLines, ['Too early.']);
  slow.deliver({ ready: true, threads: 2 });
  await settle();
  assert.ok(!slow.workers[0].posted.some((m) => m.parts), 'not said again');

  const soon = createHost();
  await settle();
  soon.host.say('Just in time.');
  await settle();
  soon.deliver({ ready: true, threads: 2 });
  await settle();
  soon.fire((ms) => ms === 2500);
  await settle();
  assert.deepStrictEqual(soon.classicLines, []);
  assert.deepStrictEqual([...soon.workers[0].posted.at(-1).parts], ['Just in time.']);

  // It turns out there is no natural voice at all.
  const none = createHost({ available: false });
  none.host.say('Anyone there?');
  await settle();
  assert.deepStrictEqual(none.classicLines, ['Anyone there?']);
});

test('the worker says which jobs gave way to a newer one (not the cancelled ones)', async () => {
  const { createNewestWins } = await import(pathToFileURL(path.join(ROOT, 'public/tts-queue.mjs')).href);
  const gate = deferred();
  /** @type {number[]} */ const dropped = [];
  const queue = createNewestWins(() => gate.promise, (/** @type {{ id: number }} */ j) => dropped.push(j.id));
  queue.submit({ id: 1, background: true });
  queue.submit({ id: 2 }); // speech over preparation
  assert.deepStrictEqual(dropped, [1]);
  queue.submit({ id: 3, background: true }); // waits behind the pending speech? No room: refused
  assert.deepStrictEqual(dropped, [1, 3]);
  queue.cancel(2);
  gate.resolve();
  await queue.idle();
  assert.deepStrictEqual(dropped, [1, 3]);
  assert.match(read('public/tts-worker.js'), /postMessage\(\{ id: job\.id, dropped: true \}\)/);
});

test('a prepared line the worker dropped is made again when it is said, instead of waiting for it in silence', async () => {
  const f = await readyWorkerHost();
  const jobs = (/** @type {string} */ t) => f.workers[0].posted.filter((m) => m.parts && m.parts[0] === t);
  const chunk = { k: 0, rate: 24000, samples: new Float32Array(4800), last: true };
  // Dropped before it is said.
  const prepared = f.host.prepare('The question?');
  await settle();
  f.deliver({ id: jobs('The question?')[0].id, dropped: true });
  assert.strictEqual(await prepared, false);
  f.host.say('The question?');
  await settle();
  assert.strictEqual(jobs('The question?').length, 2, 'a fresh job');
  f.deliver({ ...chunk, id: jobs('The question?')[1].id });
  assert.strictEqual(f.audio.sources.length, 1);
  // Said first, then the news of the drop arrives.
  void f.host.prepare('Another one?');
  await settle();
  f.host.say('Another one?');
  await settle();
  f.deliver({ id: jobs('Another one?')[0].id, dropped: true });
  assert.strictEqual(jobs('Another one?').length, 2);
  assert.strictEqual(jobs('Another one?')[1].background, false);
  f.deliver({ ...chunk, id: jobs('Another one?')[1].id });
  assert.strictEqual(f.audio.sources.length, 2);
  assert.deepStrictEqual(f.classicLines, []);
});

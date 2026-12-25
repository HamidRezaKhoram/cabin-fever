'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '../..');
global.window = { Rumpus: {} };
require('../../public/narrator-audio.js');
const narrator = window.Rumpus.narratorAudio;

/** @param {number} value @param {number} [duration] */
const buffer = (value, duration = 0.2) => ({ numberOfChannels: 1, duration, getChannelData: () => new Float32Array([value]) });

function fakeNative(t) {
  const threads = require('worker_threads');
  const Original = threads.Worker;
  const holder = { worker: null };
  class FakeWorker extends EventEmitter {
    constructor() { super(); this.messages = []; holder.worker = this; }
    unref() {}
    postMessage(m) { this.messages.push(m); }
  }
  threads.Worker = FakeWorker;
  const module = require.resolve('../../core/voice.js');
  delete require.cache[module];
  const voice = require(module);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-audio-unit-'));
  fs.mkdirSync(path.join(dir, 'model'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'model', 'config.json'), '{}');
  t.after(() => {
    threads.Worker = Original;
    delete require.cache[module];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { voice, dir, worker: () => holder.worker };
}

test('voice endpoint: native loading is not ready; failure falls back to the browser worker', () => {
  assert.strictEqual(narrator.endpoint({ available: true, status: 'loading', loading: true }, true), 'loading');
  assert.strictEqual(narrator.endpoint({ available: true, status: 'ready', server: true }, true), 'server');
  assert.strictEqual(narrator.endpoint({ available: true, status: 'failed', server: false }, true), 'worker');
  assert.strictEqual(narrator.endpoint({ available: false, status: 'failed' }, true), 'none');
  assert.strictEqual(narrator.endpoint({ available: true, status: 'failed' }, false), 'none');
});

test('native initialization failure settles every request queued while loading', async (t) => {
  const { voice, dir, worker } = fakeNative(t);
  voice.start(dir);
  assert.strictEqual(voice.status(), 'loading');
  const pending = voice.speak('Hello', 'af_heart', () => false);
  worker().emit('message', { failed: 'mock initialization failure' });
  assert.strictEqual(await pending, null, 'the HTTP layer can finish with 503 and select the browser worker');
  assert.strictEqual(voice.status(), 'failed');
});

test('native voice WAV stays mono 24 kHz PCM16 and clamps instead of wrapping', async (t) => {
  const { voice, dir, worker } = fakeNative(t);
  voice.start(dir);
  const pending = voice.speak('Hello', 'af_heart', () => false);
  worker().emit('message', { ready: true });
  const job = worker().messages[0];
  assert.strictEqual(job.text, 'Hello');
  worker().emit('message', { id: job.id, rate: 24000, samples: new Float32Array([0, 0.5, -0.5, 1, 2, -2]) });
  const wav = await pending;
  assert.ok(wav);
  assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(wav.readUInt16LE(20), 1, 'PCM');
  assert.strictEqual(wav.readUInt16LE(22), 1, 'mono');
  assert.strictEqual(wav.readUInt32LE(24), 24000);
  assert.strictEqual(wav.readUInt16LE(34), 16);
  const samples = Array.from({ length: 6 }, (_, i) => wav.readInt16LE(44 + i * 2));
  assert.deepStrictEqual(samples, [0, 16384, -16383, 32767, 32767, -32767]);
});

test('TV title-screen SFX does not open a second AudioContext; phones keep their fallback', (t) => {
  let made = 0, musicJoins = 0;
  class FakeContext {
    constructor() { made++; this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createOscillator() { return { frequency: { setValueAtTime() {} }, connect() { return this; }, start() {}, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() { return this; } }; }
  }
  global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  window.AudioContext = FakeContext;
  window.Rumpus.music = { isEnabled: () => false, sfx: { join: () => { musicJoins++; } } };
  const module = require.resolve('../../public/common.js');
  delete require.cache[module];
  require(module);
  window.Rumpus.sfx.join();
  assert.strictEqual(made, 0, 'the TV stays silent until PRESS START unlocks its one real context');
  window.Rumpus.music.isEnabled = () => true;
  window.Rumpus.sfx.join();
  assert.strictEqual(musicJoins, 1);
  assert.strictEqual(made, 0);
  delete window.Rumpus.music; // phone pages do not load music.js
  window.Rumpus.sfx.join();
  assert.strictEqual(made, 1, 'the phone fallback still works');
  t.after(() => { delete require.cache[module]; delete window.AudioContext; delete window.Rumpus.music; });
});

test('sentence chunks use punctuation boundaries, never an arbitrary four-word prefix', () => {
  const long = 'The winner is the player who makes everyone else in the room laugh the hardest';
  assert.ok(long.length > 70);
  assert.deepStrictEqual(narrator.parts(long), [long]);
  assert.deepStrictEqual(narrator.parts('When the final scores are ready, every player should celebrate the winner together'),
    ['When the final scores are ready,', 'every player should celebrate the winner together']);
  assert.deepStrictEqual(narrator.parts('When the final scores are ready, celebrate, because everyone here played a brilliant game tonight'),
    ['When the final scores are ready, celebrate,', 'because everyone here played a brilliant game tonight']);
  for (const t of ['word '.repeat(100).trim(), 'a'.repeat(600), `${'b'.repeat(240)} ${'word '.repeat(80)}`.trim()]) {
    const cut = narrator.parts(t);
    assert.ok(cut.every((/** @type {string} */ x) => x.length <= 250), 'the model takes 300 letters at a time');
    assert.strictEqual(cut.join('').replace(/ /g, ''), t.replace(/ /g, ''), 'and nothing is lost');
  }
  assert.deepStrictEqual(narrator.parts('Hi! Yes!'), ['Hi!', 'Yes!'], 'tiny clauses never merge across sentence prosody');
  assert.deepStrictEqual(narrator.parts('The winner is finally here, and what a remarkable comeback it was — everybody deserves another round'),
    ['The winner is finally here,', 'and what a remarkable comeback it was —', 'everybody deserves another round']);
});

test('one line boost is shared; later quiet parts are not independently normalized', () => {
  const line = narrator.lineGain(buffer(0.1));
  assert.strictEqual(line, 2);
  assert.strictEqual(narrator.partGain(buffer(0.05), line), line, 'a quiet fragment receives the same line boost, not a new one');
  const loudGain = narrator.partGain(buffer(1), line);
  assert.strictEqual(loudGain, 0.5);
  assert.ok(loudGain <= narrator.VOICE_PEAK, 'a later full-scale fragment cannot clip the voice bus');
  assert.ok(Math.abs(0.05 * narrator.partGain(buffer(0.05), line) - 0.1) < 1e-9);
});

function fakeAudioContext() {
  const ctx = {
    currentTime: 10, destination: {}, sources: [], gains: [],
    createBufferSource() {
      const src = { buffer: null, starts: [], stops: [], start(at) { this.starts.push(at); }, stop(at) { this.stops.push(at); }, connect() {}, onended: null };
      this.sources.push(src);
      return src;
    },
    createGain() {
      const log = [];
      const gain = {
        value: 1, log,
        setValueAtTime(v, at) { this.value = v; log.push(['set', v, at]); },
        linearRampToValueAtTime(v, at) { this.value = v; log.push(['ramp', v, at]); },
        cancelAndHoldAtTime(at) { log.push(['hold', at]); },
        cancelScheduledValues(at) { log.push(['cancel', at]); },
      };
      const node = { gain, log, connect() {} };
      this.gains.push(node);
      return node;
    },
  };
  return ctx;
}

test('buffered parts join exactly and only the line edges fade', () => {
  const ctx = fakeAudioContext();
  const player = narrator.createPlayer(ctx, {});
  player.startLine();
  player.schedule(buffer(0.1));
  player.schedule(buffer(0.05), { last: true });
  const [a, b] = ctx.sources;
  assert.strictEqual(a.starts[0], 10.03);
  assert.ok(Math.abs(b.starts[0] - 10.23) < 1e-9, 'no extra 30 ms gap for an already-buffered part');
  assert.ok(ctx.gains[0].log.some((e) => e[0] === 'ramp' && e[1] === 2), 'first edge fades in to the line boost');
  assert.ok(ctx.gains[1].log.some((e) => e[0] === 'set' && e[1] === 2), 'the second part keeps that same boost');
  assert.ok(ctx.gains[1].log.some((e) => e[0] === 'ramp' && e[1] === 0), 'last edge fades out');
  assert.ok(!ctx.gains[0].log.some((e) => e[0] === 'ramp' && e[1] === 0), 'internal boundary is not faded to silence');
});

test('replacement fades the old line before the new one starts: no post-fade overlap or hard stop', () => {
  const ctx = fakeAudioContext();
  const player = narrator.createPlayer(ctx, {});
  player.startLine();
  player.schedule(buffer(0.5, 1));
  const old = ctx.sources[0];
  ctx.currentTime = 10.1; // the first source is now audible, not merely booked for the future
  player.startLine();
  const stopAt = 10.1 + narrator.FADE_SECONDS;
  assert.deepStrictEqual(old.stops, [stopAt]);
  assert.ok(ctx.gains[0].log.some((e) => e[0] === 'ramp' && e[1] === 0 && e[2] === stopAt));
  player.schedule(buffer(0.25), { last: true });
  const next = ctx.sources[1];
  assert.ok(next.starts[0] >= stopAt, `old stop ${old.stops[0]} overlaps new start ${next.starts[0]}`);
  player.stop();
  player.stop(); // idempotent when say() and a transport error both cancel
});

test('classic Docker narration uses the shared player and unlock is awaited before reporting success', () => {
  const host = fs.readFileSync(path.join(ROOT, 'public/host-character.js'), 'utf8');
  assert.ok(!host.includes("new Audio('/api/tts"), 'no separate HTMLAudio output stream');
  assert.match(host, /await \(unlocked \? Promise\.race\(\[c\.resume\(\), .*\]\) : c\.resume\(\)\)/); // a dead sound output can't hold the line for ever
  assert.match(host, /const ctx = await audio\(\)/);
  assert.match(host, /playback\(ctx\)\.schedule\(buf, \{ last: true \}\)/);
  assert.match(host, /await classic\(t, false\)/);
  const html = fs.readFileSync(path.join(ROOT, 'public/host.html'), 'utf8');
  const helper = html.indexOf('/narrator-audio.js');
  assert.ok(helper >= 0 && helper < html.indexOf('/host-character.js'));
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(server, /server: status === 'ready', loading: status === 'loading'/);
});

test('voice requests: 3 at a time, one of them silent preparation, spoken ones first', async () => {
  const lane = narrator.createLane();
  /** @type {string[]} */ const started = [];
  /** @type {Record<string, () => void>} */ const finish = {};
  let urgentD = false;
  const add = (/** @type {string} */ id, /** @type {() => boolean} */ spoken) => lane.add(() => { started.push(id); return new Promise((r) => { finish[id] = () => r(null); }); }, spoken);
  const settle = () => new Promise((r) => { setImmediate(r); });
  const no = () => false, yes = () => true;
  add('a', no); add('b', no); const dropC = add('c', no); add('d', () => urgentD);
  assert.deepStrictEqual(started, ['a'], 'a screen of prepared lines takes one connection, not all six');
  add('s1', yes); add('s2', yes); add('s3', yes);
  assert.deepStrictEqual(started, ['a', 's1', 's2'], 'a line to be spoken doesn\'t wait behind them');
  finish.s1(); await settle();
  assert.deepStrictEqual(started.slice(3), ['s3']);
  urgentD = true; lane.pump(); finish.s2(); await settle();
  assert.strictEqual(started[4], 'd', 'a prepared line that is now wanted overtakes');
  dropC(); finish.a(); await settle(); finish.b(); await settle();
  assert.deepStrictEqual(started.slice(5), ['b'], 'a cancelled one never goes');
});

/* Test helper: was every line given to Rumpus.host.say() really heard on the TV page?
 * Listens to the sound itself (a meter on the narrator's bus and one on the speakers), not to calls.
 *   const heard = require('./heard');
 *   await heard.install(page);                       // before page.goto
 *   await heard.fakeVoice(page, { latency });        // optional: quick, exact-length speech (server build + worker)
 *   ... play ...
 * Autoplay tests: page.evaluate counts as a user gesture (it unlocks audio) — use addInitScript + timers, and launch
 * with --autoplay-policy=document-user-activation-required.
 *   const lines = await heard.lines(page);           // [{ text, at, firstMs, voicedMs, needMs, share, cutBy, browserVoice }]
 *   await heard.assertHeard(page, { minShare: 0.9 }) // throws naming every silent / cut-off line
 */
'use strict';
const CPS = 15; // characters a second (Kokoro at normal speed: 14-16)

function inPage() {
  const W = /** @type {any} */ (window);
  const log = W.__heard = { says: [], voice: [], out: [], tts: [], ctxs: new Set() };
  /** Tap a node on the audio thread (a busy page can't make the meter miss sound): every 20 ms [page time, rms]. */
  const METER = `registerProcessor('cf-meter', class extends AudioWorkletProcessor {
    constructor() { super(); this.e = 0; this.n = 0; this.out = []; }
    process(inputs) {
      const ch = inputs[0] && inputs[0][0];
      if (ch) for (const v of ch) this.e += v * v;
      this.n += 128;
      if (this.n >= sampleRate * 0.02) { this.out.push([currentTime, Math.sqrt(this.e / this.n)]); this.e = 0; this.n = 0; }
      if (this.out.length >= 5) { this.port.postMessage(this.out); this.out = []; }
      return true;
    }
  });`;
  const modules = new WeakMap();
  const realConnect = AudioNode.prototype.connect;
  async function tap(node, into) {
    const ctx = node.context;
    if (!modules.has(ctx)) modules.set(ctx, ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([METER], { type: 'text/javascript' }))));
    await modules.get(ctx);
    const meter = new AudioWorkletNode(ctx, 'cf-meter', { numberOfOutputs: 0 });
    // Page time = audio time + offset. Messages can only be late, so the smallest recent offset is the true one
    // (recent: the audio clock itself falls behind when the computer is overloaded).
    /** @type {number[]} */ const seen = [];
    meter.port.onmessage = (e) => {
      seen.push(performance.now() - e.data[e.data.length - 1][0] * 1000);
      if (seen.length > 10) seen.shift();
      const offset = Math.min(...seen);
      for (const [t, rms] of e.data) into.push([t * 1000 + offset, rms]);
    };
    realConnect.call(node, meter);
  }
  AudioNode.prototype.connect = function (dest, ...a) {
    if (dest instanceof AudioDestinationNode && !this.__tapped) { this.__tapped = true; void tap(this, log.out); }
    return realConnect.call(this, dest, ...a);
  };
  // What was played (and stopped), to tell a line that was cut from sound the meter missed.
  log.played = [];
  const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...a) {
    if (this.buffer && this.buffer.duration > 0.3) log.played.push({ node: this, at: performance.now(), wait: Math.round((when - this.context.currentTime) * 1000), ms: Math.round(this.buffer.duration * 1000), stopped: null });
    return start.call(this, when, ...a);
  };
  AudioBufferSourceNode.prototype.stop = function (...a) {
    const p = log.played.find((x) => x.node === this);
    if (p && p.stopped === null) { p.stopped = performance.now(); p.why = String(new Error().stack).split('\n').slice(2, 7).map((x) => x.trim().replace(/https?:\/\/[^/]+/, '')).join(' < '); }
    return stop.call(this, ...a);
  };
  document.addEventListener('DOMContentLoaded', () => {
    const R = W.Rumpus, audio = R.music.audio;
    const seen = new WeakSet();
    R.music.audio = () => { const a = audio(); if (!seen.has(a.out)) { seen.add(a.out); log.ctx = a.ctx; void tap(a.out, log.voice); } return a; };
    const say = R.host.say;
    R.host.say = (t) => { log.says.push({ text: t, at: performance.now(), on: R.host.isEnabled() }); return say(t); };
  });
  if ('speechSynthesis' in W) {
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => {
      const e = { text: u.text, at: performance.now(), voices: speechSynthesis.getVoices().length, start: null, end: null, error: null };
      log.tts.push(e);
      u.addEventListener('start', () => { e.start = performance.now(); });
      u.addEventListener('end', () => { e.end = performance.now(); });
      u.addEventListener('error', (x) => { e.error = x.error; });
      speak(u);
    };
  }
}

async function install(page) { await page.addInitScript(inPage); }

/** WAV that is speech-like enough to measure: a 180 Hz tone, chars/CPS long. */
function wav(sec, rate = 24000) {
  const n = Math.round(sec * rate), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i * 2 * Math.PI * 180 / rate)), 44 + i * 2);
  return b;
}
/** Replace the engines, keep the page's own code from "samples ready" on. latency(chars) = ms to make a part, one at a time. */
async function fakeVoice(page, { latency = (n) => 200 + 38 * n, server = true } = {}) {
  let free = 0; const made = new Set();
  const ctl = { fail: null, hang: null, latency };
  await page.route('**/api/voice', (r) => r.fulfill({ json: server ? { available: true, server: true, status: 'ready' } : { available: true, server: false, status: 'failed', dtype: 'uint8' } }));
  await page.route('**/api/voice/say*', async (r) => {
    const t = new URL(r.request().url()).searchParams.get('t') || '';
    if (ctl.hang && ctl.hang.test(t)) return;
    const start = Math.max(Date.now(), free);
    const ms = made.has(t) ? 5 : ctl.latency(t.length);
    if (!made.has(t)) free = start + ms;
    made.add(t);
    await new Promise((ok) => setTimeout(ok, start + ms - Date.now()));
    if (ctl.fail && ctl.fail.test(t)) return r.fulfill({ status: 503 }).catch(() => {});
    await r.fulfill({ contentType: 'audio/wav', body: wav(t.length / CPS) }).catch(() => {});
  });
  await page.route('**/api/tts*', (r) => r.fulfill({ contentType: 'audio/wav', body: wav((new URL(r.request().url()).searchParams.get('text') || '').length / CPS) }).catch(() => {}));
  // Website build: a worker with the same messages as public/tts-worker.js.
  await page.route('**/tts-worker.js', (r) => r.fulfill({ contentType: 'text/javascript', headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' }, body: `
    let q = Promise.resolve(); const off = new Set();
    onmessage = ({ data: m }) => {
      if (m.cancelId != null) { off.add(m.cancelId); return; } if (m.boost || m.cancel) return;
      if (!(m.parts || []).length) { postMessage({ id: m.id, ready: true, threads: 4 }); return; }
      q = q.then(async () => { for (let k = 0; k < m.parts.length; k++) {
        if (off.has(m.id)) return; const n = m.parts[k].length; await new Promise((r) => setTimeout(r, 200 + 38 * n)); if (off.has(m.id)) return;
        const s = new Float32Array(Math.round(24000 * n / ${CPS})).map((_, i) => 0.28 * Math.sin(i * 2 * Math.PI * 180 / 24000));
        postMessage({ id: m.id, k, rate: 24000, samples: s, last: k === m.parts.length - 1 }, [s.buffer]);
      } });
    };` }));
  return ctl;
}

async function lines(page, floor = 0.004) {
  return page.evaluate(([floor, cps]) => {
    const L = window.__heard;
    const now = performance.now();
    return L.says.map((s, i) => {
      const next = L.says[i + 1], end = next ? next.at : now;
      const spoken = s.text.replace(/_{2,}/g, ' blank ').replace(/\s+/g, ' ').trim();
      const loud = L.voice.filter(([t, e]) => t >= s.at + 40 && t < end && e > floor);
      const bv = L.tts.find((x) => x.at >= s.at && x.at < end) || null;
      const needMs = Math.round(spoken.length / cps * 1000);
      return { text: s.text, at: Math.round(s.at), firstMs: loud.length ? Math.round(loud[0][0] - s.at) : null, voicedMs: loud.length * 20, needMs, share: +(loud.length * 20 / needMs).toFixed(2), untilNext: next ? Math.round(end - s.at) : null, browserVoice: bv,
        audioMs: L.voice.filter(([t]) => t >= s.at && t < end).length * 20, // how long the sound output really ran meanwhile
        played: L.played.filter((p) => p.at >= s.at && p.at < end).map((p) => `${Math.round(p.at - s.at)}+${p.wait} ms: ${p.ms} ms long${p.stopped === null ? '' : `, stopped at ${Math.round(p.stopped - s.at)} by ${p.why}`}`),
        // 100 ms steps: loud blocks (of 5) and blocks measured
        steps: Array.from({ length: Math.min(60, Math.ceil((end - s.at) / 100)) }, (_, k) => { const w = L.voice.filter(([t]) => t >= s.at + k * 100 && t < s.at + k * 100 + 100); return `${w.filter(([, e]) => e > floor).length}/${w.length}`; }).join(' ') };
    });
  }, [floor, CPS]);
}
/** minLines: fewer say() calls than this fail too (a line nobody asked for is silent as well). A line still
 * playing when this is called counts as cut off: wait until it is over. */
async function assertHeard(page, { minShare = 0.9, minLines = 1 } = {}) {
  const all = await lines(page);
  if (all.length < minLines) throw new Error(`Only ${all.length} line(s) given to the narrator, ${minLines} expected: ${JSON.stringify(all.map((l) => l.text))}`);
  const bad = all.filter((l) => l.browserVoice ? !(l.browserVoice.start && !l.browserVoice.error) : l.share < minShare);
  if (bad.length) throw new Error('Lines not (fully) heard:\n' + bad.map((l) => `  ${Math.round(l.share * 100)}% of "${l.text.slice(0, 80)}"${l.untilNext ? ` — next line after ${l.untilNext} ms` : ''}${l.browserVoice ? ` — browser voice: ${JSON.stringify(l.browserVoice)}` : ''}`).join('\n'));
}
module.exports = { install, fakeVoice, lines, assertHeard, wav };

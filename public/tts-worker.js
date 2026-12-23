/*
 * The narrator's natural voice: Kokoro-82M (Apache-2.0) running in a background worker on the TV,
 * so speaking never stalls the 30 fps animation. Every file comes from the game itself (tts/,
 * downloaded once by tools/fetch-kokoro.js) — the library's Hugging Face URLs are redirected there,
 * so this works offline in Docker and from the browser cache on GitHub Pages.
 *
 * A line arrives already cut into short parts (sentences / clauses). Each part is sent back as soon
 * as it's made, so the TV starts talking after the first part instead of after the whole line.
 * The queue allows one generate() in flight and one pending newest line; a newer line discards the
 * stale result when it returns. Preparation ({background: true}) queues behind speech without
 * cancelling it; {boost: id} promotes a prepared job, {cancelId} drops one job and {cancel} drops
 * foreground speech only.
 * Speed: the uint8 model (~2× faster than q8 in WebAssembly) and threads — the TV page is
 * cross-origin isolated (server.js / sw.js headers). About real time on a laptop; the Docker server
 * makes the voice natively instead (core/voice.js), which is ~3× faster than that.
 *
 * Messages in:  {id, parts: string[], voice, background?} · {id, text: '', dtype} (load now)
 *               {cancel: true} · {cancelId} · {boost: true, id}
 * Messages out: {id, k, rate, samples: Float32Array, last, background, queueMs, inferenceMs, madeAt}
 *               per part · {id, ready, threads} · {id, k, error} · {id, dropped} (a newer line took its place)
 * AGPLv3 — see LICENSE.
 */
import { createNewestWins } from './tts-queue.mjs';

const HERE = new URL('./', self.location.href).href;
const HF = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const realFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return realFetch(url.startsWith(HF) ? HERE + 'tts/model/' + url.slice(HF.length) : input, init);
};

/** Threads the runtime may use: only possible when the page is cross-origin isolated. */
const THREADS = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2))) : 1;

/** Loaded once, on the first message. Precision from /api/voice (uint8 is ~2× faster than q8 here). */
let model = null;
let dtype = 'q8';
async function load() {
  if (!model) {
    model = (async () => {
      const { KokoroTTS, env } = await import(HERE + 'tts/kokoro.web.js');
      env.wasmPaths = HERE + 'tts/ort/';
      return KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype, device: 'wasm' });
    })();
  }
  return model;
}

/** Run one job. The queue supplies the staleness check: a replaced active result is discarded. */
async function run(msg, isCurrent) {
  const { id, voice, parts, receivedAt } = msg;
  try {
    const tts = await load();
    if (!isCurrent()) return;
    if (!parts.length) { // a warm-up request: load, and make one word (the first run is slower)
      await tts.generate('Ready.', { voice: 'af_heart' });
      if (isCurrent()) self.postMessage({ id, ready: true, threads: THREADS });
      return;
    }
    for (let k = 0; k < parts.length; k++) {
      if (!isCurrent()) return;
      const inferenceAt = performance.now();
      const audio = await tts.generate(String(parts[k]).slice(0, 300), { voice: voice || 'af_heart' });
      const madeAt = performance.now();
      if (!isCurrent()) return;
      const samples = audio.audio;
      self.postMessage({
        id, k, rate: audio.sampling_rate, samples, last: k === parts.length - 1,
        background: !!msg.background, queueMs: k === 0 ? Math.max(0, inferenceAt - receivedAt) : 0,
        inferenceMs: Math.max(0, madeAt - inferenceAt), madeAt,
      }, [samples.buffer]);
    }
  } catch (err) {
    if (isCurrent()) self.postMessage({ id, k: -1, background: !!msg.background, error: String(err && err.message || err) });
  }
}

// The TV must hear about a job that gave way: it would wait for it (and stay silent) otherwise.
const queue = createNewestWins(run, (job) => self.postMessage({ id: job.id, dropped: true }));
self.onmessage = (e) => {
  const msg = e.data || {};
  if (msg.cancel) { queue.cancelForeground(); return; }
  if (msg.cancelId != null) { queue.cancel(msg.cancelId); return; }
  if (msg.boost) { queue.boost(msg.id); return; }
  if (msg.dtype && !model) dtype = msg.dtype;
  const parts = Array.isArray(msg.parts) ? msg.parts : msg.text ? [msg.text] : [];
  queue.submit({ ...msg, parts, receivedAt: performance.now() });
};

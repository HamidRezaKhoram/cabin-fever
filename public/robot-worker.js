/*
 * The narrator's classic voice in the website build: espeak-ng compiled to WebAssembly (GPL-3.0-or-later,
 * robot/, English + French, saved with the game's own files), in a worker so a line never stalls the
 * 30 fps animation. It needs no voice on the TV and no internet. (Docker uses espeak-ng on the server.)
 * Messages in:  {id, text, voice} · {id, text: ''} (load now)
 * Messages out: {id, ready} · {id, rate, samples: Float32Array} · {id, error}
 * AGPLv3 — see LICENSE.
 */
import createEspeak from './robot/espeak-ng.js';

let engine = null;
const load = () => {
  if (!engine) {
    engine = createEspeak().then((m) => new m.eSpeakNGWorker());
    engine.catch(() => { engine = null; }); // a failed download is tried again on the next line
  }
  return engine;
};

self.onmessage = async (e) => {
  const { id, text, voice } = e.data;
  try {
    const tts = await load();
    if (!text) { self.postMessage({ id, ready: true }); return; }
    tts.set_voice(voice);
    tts.set_rate(165); // the same cheery voice as /api/tts (server.js)
    tts.set_pitch(60);
    const chunks = [];
    tts.synthesize(text, (pcm) => { if (pcm && pcm.length) chunks.push(pcm); return false; });
    const samples = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) { for (let i = 0; i < c.length; i++) samples[at + i] = c[i] / 32768; at += c.length; }
    if (!samples.length) throw new Error('no sound made');
    self.postMessage({ id, rate: 22050, samples }, [samples.buffer]);
  } catch (err) { self.postMessage({ id, error: String((err && err.message) || err) }); }
};

/*
 * Is every line the narrator is given really HEARD? The website build (dist/) plays every game with bots,
 * screen by screen (each screen is left once Rocco has finished), and the sound itself is measured on the way to
 * the speakers (heard.js), not the calls. No voice is installed in the container, like on many TVs.
 *   DIST=/dist node voice.js          the classic voice (robot-worker.js): no natural voice in the build
 *   DIST=/dist NATURAL=1 node voice.js   the build's own natural voice (dist/tts), the classic one behind it
 * VOICE_GAMES=a,b picks games. Exits non-zero naming every silent line. AGPLv3 — see LICENSE.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const heard = require('./heard');

const DIST = process.env.DIST || '/dist';
const NATURAL = !!process.env.NATURAL;
const GAMES = (process.env.VOICE_GAMES || 'quiplash,cah,fibbage,trivia,closest,majority,mostlikely,imposter,crush,twotruths,deepend,telephone,storm,minigames,lantern,looncall').split(',').filter(Boolean);
/** Pages at a time (the natural voice needs the processor to itself). */
const AT_ONCE = Number(process.env.AT_ONCE || (NATURAL ? 1 : 4));
/** A line may take this long to start (longer than any wait before the classic voice takes over). */
const START_MS = NATURAL ? 8000 : 3000;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf' };
const sleep = (/** @type {number} */ ms) => new Promise((r) => { setTimeout(r, ms); });

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname.slice(1)) || 'index.html';
  const file = path.join(DIST, rel);
  if ((rel.startsWith('tts/') && !NATURAL) || !file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  // (The headers the site's service worker adds: threads for the natural voice.)
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((r) => { server.listen(0, () => r(undefined)); });
  const base = `http://localhost:${/** @type {import('net').AddressInfo} */ (server.address()).port}/`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let lines = 0;
  /** @type {string[]} */ const bad = [];
  /** @type {string[]} */ const stalled = [];
  /** @type {number[]} */ const starts = [];

  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: 'block' });
    const tv = await ctx.newPage();
    tv.on('pageerror', (e) => bad.push(`page error: ${e.message}`));
    await heard.install(tv);
    await tv.route('**/api/voice', (r) => r.fulfill({ json: NATURAL ? { available: true, server: false, dtype: 'uint8' } : { available: false } }));
    await tv.goto(base + 'host.html?net=local&bots=1');
    await tv.waitForFunction(() => /^[A-Z]{4}$/.test((document.getElementById('start-code') || {}).textContent || ''), null, { timeout: 20000 });
    await tv.click('#start-overlay');
    if (NATURAL) await tv.waitForFunction(() => window.Rumpus.host.natural(), null, { timeout: 90000 });
    return { ctx, tv };
  };
  const emit = (/** @type {any} */ tv, /** @type {string} */ e, /** @type {any} */ d) => tv.evaluate(([e, d]) => { new Function('return socket')().emit(e, d); }, [e, d]);
  const until = async (/** @type {() => Promise<boolean>} */ f, /** @type {number} */ ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await sleep(150); } return false; };

  { // The measuring itself: a muted narrator must read as silence, music playing or not.
    const { ctx, tv } = await open();
    await sleep(1000);
    await tv.evaluate(() => { const h = window.Rumpus.host; const was = h.isEnabled(); h.setEnabled(false); /** @type {any} */ (window).__heard.says.length = 0; h.say('This line is muted and must not be heard.'); h.setEnabled(was); });
    await sleep(3000);
    const [muted] = await heard.lines(tv);
    if (!muted || muted.voicedMs > 0) bad.push(`the check hears something when nobody speaks: ${JSON.stringify(muted)}`);
    await ctx.close();
  }

  const play = async (/** @type {string} */ id) => {
    const { ctx, tv } = await open();
    try {
      await emit(tv, 'host:settings', { game: id, rounds: { quiplash: 1, telephone: 1, twotruths: 1, looncall: 1, crush: 2, imposter: 2, lantern: 2 }[id] || (['trivia', 'closest', 'mostlikely'].includes(id) ? 5 : ['majority', 'deepend'].includes(id) ? 4 : 3) });
      await emit(tv, 'host:addBots', { count: 5, speed: 6 });
      // …and one real phone that never answers, so a screen stays until he has finished reading it (bots alone
      // answer at once and cut him off, as they should).
      const idle = await ctx.newPage();
      await idle.goto(`${base}play.html?net=local&code=${await tv.evaluate(() => new Function('return state')().code)}`);
      await idle.fill('#nick-input', 'Sleepy');
      await idle.click('#join-form button[type="submit"]');
      await tv.waitForFunction(() => new Function('return state')().players.length >= 6, null, { timeout: 20000 });
      await tv.bringToFront();
      await tv.evaluate(() => { /** @type {any} */ (window).__heard.says.length = 0; });
      await emit(tv, 'host:startGame', { gameId: id });
      const view = () => tv.evaluate(() => { const s = new Function('return state')(), g = s.gameState || {}; return { phase: s.phase, key: `${s.phase}|${g.round}|${g.matchIndex}|${g.revealIndex}|${g.skipSeq}`, talking: window.Rumpus.host.speaking() }; });
      await sleep(4500); // the title card
      let key = '', since = Date.now(), quiet = Date.now(), over = false;
      const end = Date.now() + 300000;
      while (Date.now() < end) {
        const v = await view();
        if (v.key !== key) { key = v.key; since = Date.now(); }
        if (v.talking) quiet = Date.now();
        const done = Date.now() - since > 1500 && Date.now() - quiet > 700;
        if (v.phase === 'gameover' && done) { over = true; break; }
        if (v.phase !== 'gameover' && done) { await emit(tv, 'host:skip', undefined); since = Date.now(); }
        await sleep(150);
      }
      if (!over) bad.push(`${id}: the game didn't end (${key})`);
      await until(async () => !(await view()).talking, 20000);
      const all = await heard.lines(tv);
      lines += all.length;
      let cut = 0;
      if (all.length < (id === 'looncall' ? 2 : 3)) // (he keeps quiet over Loon Call's songs)
        bad.push(`${id}: only ${all.length} line(s) for the whole game`);
      for (const l of all) {
        const had = l.untilNext === null ? Infinity : l.untilNext;
        if (l.firstMs !== null) starts.push(l.firstMs);
        if (l.firstMs === null && had < START_MS) continue; // the next screen came before he could start
        if (l.firstMs === null || l.firstMs > START_MS) bad.push(`${id}: ${l.firstMs === null ? 'SILENT' : `started after ${l.firstMs} ms`}: "${l.text.slice(0, 90)}"`);
        else if (had < l.needMs + l.firstMs) cut++; // the room moved on before he could finish (everyone had answered)
        // The computer's own sound output stood still (overloaded): the whole line was handed to it, but it wasn't played.
        else if (had < Infinity && l.audioMs < had * 0.8 && l.played.length && l.share < 0.6) stalled.push(`${id}: "${l.text.slice(0, 50)}" (sound ran ${l.audioMs} of ${had} ms)`);
        else if (l.share < (l.text.length < 25 ? 0.4 : 0.6)) bad.push(`${id}: only ${Math.round(l.share * 100)}% heard: "${l.text.slice(0, 90)}"\n      played ${l.played.join('; ') || 'nothing'}\n      sound ${l.steps}`);
      }
      const skipped = all.filter((/** @type {any} */ l) => l.firstMs === null).length;
      console.log(`  ${id}: ${all.length} lines, ${all.length - skipped} heard${skipped ? `, ${skipped} replaced by the next line before he could start` : ''}${cut ? `, ${cut} cut short because the room moved on` : ''}`);
      if (process.env.VERBOSE) for (const l of all) console.log(`      ${l.firstMs} ms, ${Math.round(l.share * 100)}% ${l.untilNext ?? '-'} "${l.text.slice(0, 100)}"`);
    } catch (e) { bad.push(`${id}: ${/** @type {Error} */ (e).message.split('\n')[0]}`); }
    await ctx.close();
  };
  const queue = [...GAMES];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let id = queue.shift(); id; id = queue.shift()) await play(id); }));
  await browser.close();
  server.close();
  starts.sort((a, b) => a - b);
  console.log(`  ${lines} lines in ${GAMES.length} games; he starts after ${starts[starts.length >> 1]} ms (median), ${starts[Math.floor(starts.length * 0.95)]} ms (95%)`);
  if (stalled.length) console.log(`  (this computer's sound output stood still during ${stalled.length} line(s), not judged: ${stalled.join('; ')})`);
  if (stalled.length > Math.max(2, lines * 0.04)) bad.push('the sound output stood still too often to judge: run it on a quieter computer');
  if (bad.length) { console.error('  ✖ ' + bad.join('\n  ✖ ')); process.exit(1); }
  console.log('  ✔ every line was heard');
})().catch((e) => { console.error(e); process.exit(1); });

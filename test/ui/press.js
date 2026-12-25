/* Real fingers on the phone page (Chromium): held 0.14 s, rolling a little, while the screen changes under them. The
 * touch bots tap in an instant, so they never lose a press; people did ("the buttons sometimes don't submit").
 *   BASE_URL=http://localhost:8012 node press.js      AGPLv3 — see LICENSE. */
'use strict';
// @ts-nocheck
const { chromium, devices } = require('playwright'); const human = require('../kit/finger');
const B = process.env.BASE_URL || 'http://localhost:8012';
let bad = 0;
const say = (ok, what) => { if (!ok) bad++; console.log(`  ${ok ? '✔' : '✖'} ${what}`); };
(async () => {
  const br = await chromium.launch(); const tv = await br.newPage();
  await tv.goto(B + '/host?bots=1'); await tv.waitForFunction(() => /^[A-Z]{4}$/.test(document.getElementById('start-code').textContent)); await tv.click('#start-overlay');
  const code = await tv.textContent('#start-code'); const emit = (e, d) => tv.evaluate(([e, d]) => new Function('return socket')().emit(e, d), [e, d]);
  const ctx = await br.newContext({ ...devices['Pixel 7'] }); const p = await ctx.newPage(); p.on('pageerror', (e) => say(false, e.message));
  await p.goto(`${B}/play?code=${code}`); await p.fill('#nick-input', 'Ann'); await p.click('#join-form button[type=submit]'); await p.waitForSelector('#game-view:not([hidden])');
  const f = await human.finger(p);
  await p.evaluate(() => { window.__sub = []; const s = new Function('return socket')(); const t = s.timeout.bind(s); s.timeout = (ms) => { const x = t(ms); return { emit: (n, d, cb) => { if (n === 'player:submit') window.__sub.push(JSON.stringify(d && d.payload)); return x.emit(n, d, cb); } }; }; });
  await emit('host:addBots', { count: 3, speed: 1 });
  const rebuild = () => p.evaluate(() => new Function("lastControls=''; lastHtml+=' '; render();")());
  const shift = () => p.evaluate(() => { document.getElementById('game-view').style.paddingTop = '150px'; });
  const subs = () => p.evaluate(() => window.__sub.splice(0));
  const start = async (id, sel) => { await emit('host:endGame'); await p.waitForFunction(() => new Function('return state')().phase === 'lobby', null, { timeout: 8000 }).catch(() => {}); await p.evaluate(() => { document.getElementById('game-view').style.paddingTop = ''; }); await emit('host:startGame', { gameId: id }); await p.waitForSelector(sel, { timeout: 15000 }); await human.sleep(600); await subs(); };
  const row = async (name, id, sel, opt, prep) => { try { await start(id, sel); if (prep) await prep(); await f.press(sel, opt); await human.sleep(350); const s = await subs(); say(s.length === 1, `${name}: sent once`); } catch (e) { say(false, `${name}: ${e.message.split('\n')[0]}`); } };
  const V = '.vote-list [data-send]', G = '.text-form button[type=submit]';
  const type = async () => { await p.locator('.text-form input').tap(); await p.fill('.text-form input', 'a goose'); };
  for (const d of [0, 8, 12, 14]) await row(`vote drift ${d}`, 'mostlikely', V, { ms: 140, dx: d });
  await row('vote, screen rebuilt mid-press', 'mostlikely', V, { ms: 140, dx: 3, during: rebuild });
  await row('vote, layout moves mid-press', 'mostlikely', V, { ms: 140, during: shift });
  for (const d of [0, 8, 12, 14]) await row(`Send (typing) drift ${d}`, 'majority', G, { ms: 140, dx: d }, type);
  await row('Send (typing) rebuilt mid-press', 'majority', G, { ms: 140, during: rebuild }, type);
  await row('Send (typing) layout moves mid-press', 'majority', G, { ms: 140, during: shift }, type);
  await row('Send (keyboard closed) rebuilt mid-press', 'majority', G, { ms: 140, during: rebuild }, async () => { await type(); await p.evaluate(() => document.activeElement.blur()); await human.sleep(200); });
  // A screen that changed under the finger: the old press must not answer the new question.
  const next = () => p.evaluate(() => new Function("state.gameState.skipSeq = 99; lastHtml+=' '; render();")());
  await start('mostlikely', V); await f.press(V, { ms: 140, during: next }); await human.sleep(350);
  say(!(await subs()).length, 'an old press never answers the new screen');
  // A line appears above buttons a game listens to itself: they must still work (morph swapped them for dead copies).
  await start('mostlikely', V);
  await p.evaluate(() => {
    const g = window.Rumpus.games.mostlikely, was = { player: g.player, bind: g.bind }; window.__line = ''; window.__taps = 0; window.__was = was;
    g.player = () => `${window.__line}<button type="button" class="vote-btn" data-own="1">Pick</button>`;
    g.bind = (root) => root.querySelector('[data-own]').addEventListener('click', () => { window.__taps++; });
    new Function("lastControls=''; render();")(); window.__line = '<p>Someone is ready</p>'; new Function('render()')();
  });
  await f.press('[data-own]', { ms: 120 }); await human.sleep(200);
  say(await p.evaluate(() => { Object.assign(window.Rumpus.games.mostlikely, window.__was); return window.__taps; }) === 1, 'a button still works after a line appeared above it');
  // Another button slides under the finger: the pressed one counts.
  await start('mostlikely', V); const want = await p.evaluate((v) => document.querySelectorAll(v)[1].dataset.send, V);
  await f.press(p.locator(V).nth(1), { ms: 140, during: () => p.evaluate(() => { document.querySelector('.vote-list').style.marginTop = '90px'; }) }); await human.sleep(350);
  const got = await subs(); say(got.length === 1 && got[0] === want, 'the pressed button counts, not the one that slid under');
  // A double tap on Send: the second half mustn't answer the next screen (it placed a bet nobody chose).
  await start('majority', G); await type(); await f.press(G, { ms: 70 });
  await p.waitForSelector('.bet-btn', { timeout: 3000 }).catch(() => {});
  // (However long the TV took to show the next screen here, the second tap is 0.1 s after the first.)
  await p.evaluate(() => new Function('lastTouch.at = performance.now() - 100')());
  await f.tapAgain({ ms: 70 }); await human.sleep(400);
  { const s = await subs(); say(s.length === 1 && /text/.test(s[0]), `a double tap on Send places no bet (${s.join(' ')})`); }
  await f.press(p.locator('.bet-btn').first(), { ms: 90 }); await human.sleep(350);
  { const s = await subs(); say(s.length === 1 && /bet/.test(s[0]), 'and the bet tapped after it counts'); }
  // Cottage Crush: a double tap on a person doesn't send them the line that comes up there; a quick tap elsewhere counts.
  const LINE = '.crush-card', WHO = '[data-cr-to]:not([data-cr-to=""])', ago = () => p.evaluate(() => new Function('lastTouch.at = performance.now() - 100')());
  await start('crush', WHO); await f.press(WHO, { ms: 70 }); await p.waitForSelector(LINE);
  const under = await f.under(); await ago(); await f.tapAgain({ ms: 70 }); await human.sleep(400);
  say(!(await subs()).length && !!(await p.$(LINE)), `a double tap on a person sends nothing and stays on their page (under the finger: ${under})`);
  await f.press(p.locator(LINE).last(), { ms: 90 }); await human.sleep(400);
  say((await subs()).length === 1, 'and the line tapped after it goes');
  await p.waitForSelector(WHO); await f.press(WHO, { ms: 70 }); await p.waitForSelector(LINE); await ago(); await f.press(p.locator(LINE).last(), { ms: 90 }); await human.sleep(400);
  say((await subs()).length === 1, 'a quick tap somewhere else counts');
  // The link drops, the player taps, the link comes back: the answer goes by itself.
  await start('mostlikely', V); await p.evaluate(() => { const s = new Function('return socket')(); s.io.engine.close(); }); await f.press(V, { ms: 120 });
  await p.waitForFunction(() => /Vote cast|Vote in/.test(document.getElementById('game-view').textContent), null, { timeout: 12000 }).then(() => say(true, 'a tap during a blip arrives by itself'), () => say(false, 'a tap during a blip arrives by itself'));
  // Scrolling the page with a finger that starts on a button sends nothing.
  await start('mostlikely', V); await f.press(V, { ms: 200, dy: -160 }); await human.sleep(400); say(!(await subs()).length, 'a scroll sends nothing');
  await br.close();
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });

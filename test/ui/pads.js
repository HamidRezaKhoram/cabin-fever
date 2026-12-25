/* The real-time controls on a small phone (360×640, Chromium): every pad and big button of Cottage Olympics, Loon Call
 * and Lantern Lake is fully above the emoji bar (they take the touch, so nobody can scroll to a hidden part) and as big
 * as designed; Lantern Lake's pad still steers after "You're IT" appears; Storm Watch shows the hunch you picked. The screens are
 * drawn by the phone page itself from made-up states, so this takes seconds.
 *   BASE_URL=http://localhost:8012 node pads.js      AGPLv3 — see LICENSE. */
'use strict';
// @ts-nocheck
const { chromium } = require('playwright'); const human = require('../kit/finger');
const B = process.env.BASE_URL || 'http://localhost:8012';
let bad = 0;
const say = (ok, what) => { if (!ok) bad++; console.log(`  ${ok ? '✔' : '✖'} ${what}`); };
(async () => {
  const br = await chromium.launch(); const tv = await br.newPage();
  await tv.goto(B + '/host'); await tv.waitForFunction(() => /^[A-Z]{4}$/.test(document.getElementById('start-code').textContent));
  const code = await tv.textContent('#start-code');
  const ctx = await br.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage(); p.on('pageerror', (e) => say(false, e.message));
  await p.goto(`${B}/play?code=${code}`); await p.fill('#nick-input', 'Ann'); await p.click('#join-form button[type=submit]'); await p.waitForSelector('#game-view:not([hidden]) .lobby-card');
  const f = await human.finger(p);
  await p.evaluate(() => { window.__out = []; new Function('return socket')().onAnyOutgoing((ev, m) => { if (ev === 'player:submit') window.__out.push(m.payload); }); });
  let round = 0;
  const show = async (phase, gameState, you, wait = 600) => {
    await p.evaluate(([phase, gameState, you]) => {
      const now = window.Rumpus.time.now();
      const s = new Function('return state')();
      window.__next = { ...s, phase, gameState: { totalRounds: 9, endsAt: now + 60000, playStart: now, ...gameState }, you: { ...s.you, ...you }, pace: { allowed: ['wrap'], counts: {}, need: 2 } };
      new Function('state = window.__next; render();')();
    }, [phase, gameState, you]);
    await human.sleep(wait); // (the way-in animation)
  };
  /** Every control is whole, above the emoji bar, on top of everything, and at least this tall. */
  const fits = async (name, sel, min) => {
    const r = await p.evaluate((sel) => {
      const bar = document.getElementById('react-bar').getBoundingClientRect().top;
      return [...document.querySelectorAll(sel)].map((el) => {
        const b = el.getBoundingClientRect(), x = b.left + b.width / 2;
        const on = [b.top + 3, b.top + b.height / 2, b.bottom - 3].every((y) => { const t = document.elementFromPoint(x, y); return !!t && (t === el || el.contains(t)); });
        return { h: Math.round(b.height), bottom: Math.round(b.bottom), bar: Math.round(bar), on };
      });
    }, sel);
    say(r.length > 0 && r.every((x) => x.on && x.bottom <= x.bar && x.h >= min), `${name}: ${sel} on screen and ≥ ${min} px tall ${JSON.stringify(r.slice(0, 2))}`);
  };
  const mg = (mini, extra, you) => show('mg-play', { gameId: 'minigames', round: ++round, mini, sub: 'go', ...extra }, { early: false, done: false, throws: 0, team: 'red', ...you });
  await mg('tug'); await fits('Tug of Lake', '[data-mg="tap"]', 200);
  await mg('quickdraw'); await fits('Quick Draw', '[data-mg="draw"]', 200);
  await mg('roast', { target: 3200 }); await fits('Marshmallow Roast', '[data-mg="roast"]', 200);
  await mg('skip', { period: 1300, sweet: 0.5, zone: 0.1 }, { lastSkips: 5, skips: 12, throws: 1 }); await fits('Skip Stones', '[data-mg="skip"]', 150);
  await mg('spot', { cells: 12 }); await fits('Loon Spotting', '.spot-btn', 60);
  await mg('swat', { bugs: [] }, { swats: [] }); await fits('Mosquito Swat', '[data-mg-swat]', 200);
  await mg('balance', { ax: 1, ay: 1, px: 0, py: 0, radius: 0.18 }); await fits('Dock Balance', '[data-mg-balance]', 200);
  await mg('stack', { speed: 1, speedUp: 1.08 }); await fits('Woodpile Stack', '[data-mg-stack]', 200);
  await mg('paddle'); await fits('Canoe Sprint', '[data-mg-side]', 200);
  await mg('simon', { length: 4 }); await fits('Campfire Sequence', '[data-mg-colour]', 100);
  for (const [mini, x] of [['track', {}], ['angle', { base: 30, target: 137 }], ['split', { target: 640, flip: false }]]) {
    await mg(mini, x); await fits(mini, '[data-mg-aim], [data-mg-lock]', 48);
    await f.press('[data-mg-aim]', { ms: 120 }); await human.sleep(60);
    await p.evaluate(() => window.__out.splice(0)); await f.press('[data-mg-lock]', { ms: 140, dx: 6, dy: 8 }); await human.sleep(300);
    const out = await p.evaluate(() => window.__out.splice(0)); say(out.length >= 1 && mini in out[0], `${mini}: aim, then one press on Lock it in sends it ${JSON.stringify(out[0])}`);
  }
  const turn = await p.textContent('#status-line'); say(/Your turn/.test(turn), `the status line says it is your turn (“${turn.trim()}”)`);

  const at = await p.evaluate(() => window.Rumpus.time.now());
  await show('lc-song', { gameId: 'looncall', round: 1, sched: { kind: 'song', name: 'x', bpm: 90, root: 392, startAt: at, barMs: 2600, countIn: 1, endAt: at + 60000, clicks: [], steps: 8, beats: 4, phrases: [{ steps: [0, 4], by: null, callAt: at + 2600, echoAt: at + 5200 }] } }, { calib: 0, isCaller: false });
  await fits('Loon Call', '.lc-tap', 120);

  // Lantern Lake: "You're IT" comes and goes; the same finger, and the next one, still steer.
  const lake = (you, wait) => show('ll-play', { gameId: 'lantern', round: 1, scene: 'tag', sceneName: 'Lily Pad Tag', world: [320, 180] }, { colour: 0, gained: 5, pos: [10, 10], target: [90, 90], it: false, out: false, ...you }, wait);
  await lake({}); await fits('Lantern Lake', '.ll-pad', 200);
  const top = () => p.evaluate(() => Math.round(document.querySelector('.ll-pad').getBoundingClientRect().top + scrollY));
  await p.waitForFunction(() => document.getElementById('banner').hidden, null, { timeout: 9000 }); // (no game on the TV here: it turned the aims above down)
  const top0 = await top();
  for (const you of [{ it: true }, { it: false }, { out: true }]) {
    await lake(you, 200); await p.evaluate(() => window.__out.splice(0));
    await f.press('.ll-pad', { ms: 300, dx: -60 }); await human.sleep(150);
    const out = await p.evaluate(() => window.__out.splice(0));
    const y = await top();
    say(out.some((x) => x.tilt && x.tilt[0] < -0.3) && y === top0, `Lantern Lake ${JSON.stringify(you)}: the pad stays put (${top0} → ${y}) and steers ${JSON.stringify(out.map((x) => x.tilt && x.tilt[0].toFixed(1)))}`);
  }

  const role = { id: 'cottager', name: 'Cottager', side: 'cottage', desc: 'Get three chores done before the storm.' };
  const names = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, nickname: 'Maximilian ' + i }));
  const talk = { gameId: 'storm', round: 1, choreIndex: 0, choreNames: ['Tie down the dock'], leader: 'Bo', crewSize: 2, event: { id: 'calm', name: 'Calm', desc: 'Nothing special.' }, crew: [] };
  await show('st-talk', talk, { role, isLeader: false, hunchTargets: names, hunch: 'p1', canSnoop: [], candidates: [] });
  const looks = await p.evaluate(() => [...document.querySelectorAll('[data-send*="hunch"]')].map((b) => getComputedStyle(b).backgroundColor));
  say(looks[1] !== looks[0] && looks[2] === looks[0], 'Storm Watch: the picked hunch looks picked');
  await show('st-talk', { ...talk, round: 2 }, { role, isLeader: true, hunchTargets: [], candidates: names, canSnoop: [] });
  await fits('Storm Watch, six names', '[data-st-send]', 48);
  for (const i of [0, 3]) await f.press(p.locator('[data-st-pick]').nth(i), { ms: 140, dx: 6, dy: 8 });
  say(await p.evaluate(() => !document.querySelector('[data-st-send]').disabled), 'Storm Watch: two rolling presses pick a crew of two');
  await f.press(p.locator('[data-st-pick]').nth(1), { ms: 140 }); say(/crew is full/.test(await p.textContent('[data-st-hint]')), 'Storm Watch: a third name says the crew is full');
  await br.close();
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });

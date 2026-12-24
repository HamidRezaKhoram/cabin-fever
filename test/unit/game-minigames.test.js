// Cottage Olympics, checked event by event (Dec 2026): the server rules in-process, and the phone's
// controls by running public/games.js against a small fake page. Each test failed on the old code, except the
// perfect-finger one (it guards the new Dock Balance sum).
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-olympics-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Minigames = require('../../games/minigames');

/** Run `fn` with a game in a fake room (players p0, p1, …), always destroying it. */
async function withGame(/** @type {number} */ n, /** @type {any} */ settings, /** @type {(g: { game: any, room: any }) => any} */ fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3, ...settings },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Minigames(room, () => {});
  room.game = game;
  try { await fn({ game, room }); } finally { game.destroy(); }
}
/** Start one event right away. @param {any} game @param {string} mini */
function playMini(game, mini) { game.mini = mini; game.params = game.makeParams(mini); game.play(); }

/** The Olympics renderer from public/games.js, with a hand-driven 30 fps clock and page time. */
function phonePage() {
  const page = { t: 0, /** @type {any} */ state: null, /** @type {((f: number) => void)[]} */ ticks: [], /** @type {Record<string, any>} */ games: {} };
  const Rumpus = {
    esc: String, av: () => '', signed: String, scoredList: () => '', haptic: () => {}, hit: (/** @type {any} */ el) => el,
    register: (/** @type {string} */ id, /** @type {any} */ impl) => { page.games[id] = impl; },
    clock: { add: (/** @type {any} */ f) => { page.ticks.push(f); return () => {}; }, frame: () => 0 },
    time: { now: () => page.t }, getState: () => page.state,
  };
  const window = { Rumpus, addEventListener: () => {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8'), {
    window, document: { getElementsByClassName: () => [], addEventListener: () => {} }, performance: { now: () => page.t },
    setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {}, console });
  return page;
}
/** A fake control: listeners, a 400×400 box and a canvas that draws nowhere. */
function el() {
  /** @type {Record<string, ((e: any) => void)[]>} */ const on = {};
  const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
  return { dataset: /** @type {Record<string, string>} */ ({}), textContent: '', isConnected: true, clientWidth: 400, clientHeight: 400, width: 400, height: 400,
    classList: { add: () => {}, remove: () => {} }, getContext: () => ctx, setPointerCapture: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    addEventListener: (/** @type {string} */ k, /** @type {any} */ f) => { (on[k] = on[k] || []).push(f); }, removeEventListener: () => {},
    fire: (/** @type {string} */ k, /** @type {any} */ e = {}) => (on[k] || []).forEach((f) => f({ preventDefault: () => {}, pointerId: 1, ...e })) };
}
/** Bind a phone screen made of `parts` (selector → control). */
function phone(/** @type {any} */ gameState, /** @type {Record<string, any>} */ parts, /** @type {any} */ you = {}) {
  const page = phonePage(), root = /** @type {any} */ (el());
  root.querySelector = (/** @type {string} */ s) => parts[s] || null;
  root.querySelectorAll = () => [];
  /** @type {{ payload: any, onResult?: (ok: boolean) => void }[]} */ const sent = [];
  page.games.minigames.bind(root, { state: { gameState, you }, onCleanup: () => {}, send: (/** @type {any} */ payload, /** @type {any} */ onResult) => { sent.push({ payload: JSON.parse(JSON.stringify(payload)), onResult }); } });
  const run = (/** @type {number} */ to) => { while (page.t < to) { page.t += 1000 / 30; page.ticks.forEach((f) => f(0)); } };
  return { page, root, sent, run };
}

test('Quick Draw: a tap made before GO that arrives after it is a splash, not a perfect 0 ms', () => withGame(3, {}, ({ game }) => {
  playMini(game, 'quickdraw');
  game.sub = 'go'; game.goAt = Date.now() - 30; // GO was 30 ms ago
  game.handleSubmit('p0', { tap: 1 }, { at: Date.now() - 90 }); // tapped 60 ms before GO
  assert.ok(game.early.has('p0') && !game.reactions.has('p0'), 'jumping the gun is SPLASH on a slow link too');
  game.goAt = Date.now() - 300;
  game.handleSubmit('p1', { tap: 1 }, { at: Date.now() - 100 });
  assert.ok(game.reactions.get('p1') >= 195, 'an honest tap keeps its time');
}));

test('how-to slides off: the first event still waits for the TV\'s title card to leave', () => withGame(2, { tutorial: false }, ({ game }) => {
  game.start();
  assert.strictEqual(game.how, null);
  assert.ok(game.endsAt - Date.now() > 4400 + 1000, `the rule is on screen after the 4.4 s card (${game.endsAt - Date.now()} ms in all)`);
  game.nextRound();
  assert.ok(game.endsAt - Date.now() <= 3500, 'later events keep the short intro');
}));

test('Firefly Count: something that isn\'t a count is turned down, so the phone gets its form back', () => withGame(2, {}, ({ game }) => {
  playMini(game, 'fireflies');
  for (const number of ['about 40', '1000', '-3']) assert.strictEqual(game.handleSubmit('p0', { number }), false, number);
  assert.notStrictEqual(game.handleSubmit('p0', { number: '40' }), false);
  assert.strictEqual(game.entries.get('p0'), 40);
}));

test('Firefly Count: no firefly sits exactly on another (it would count but nobody could see it)', () => withGame(2, {}, ({ game }) => {
  for (let k = 0; k < 300; k++) {
    const { flies } = game.makeParams('fireflies');
    assert.ok(flies.length >= 18 && flies.length <= 64);
    assert.strictEqual(new Set(flies.map((/** @type {any} */ f) => `${f.x},${f.y}`)).size, flies.length);
  }
}));

test('result: two players sharing first place is a TIE on the TV, not one of them winning', () => withGame(3, {}, ({ game }) => {
  const { host } = phonePage().games.minigames;
  playMini(game, 'angle');
  const t = game.params.target;
  game.handleSubmit('p0', { angle: t }); game.handleSubmit('p1', { angle: t }); game.handleSubmit('p2', { angle: t > 90 ? 0 : 180 });
  const html = () => host({ phase: 'mg-result', gameState: game.hostView() });
  assert.match(html(), /Angle Match: TIE!/);
  game.result.rows[1].gained = 200;
  assert.match(html(), /Angle Match: N0 WINS!/);
}));

test('Marshmallow Roast: a second finger on the button neither restarts nor ends the hold', () => {
  const btn = el(), label = el();
  btn.dataset.mg = 'roast';
  const { page, sent } = phone({ mini: 'roast' }, { '[data-mg]': btn, '.mg-count': label });
  page.t = 1000; btn.fire('pointerdown', { pointerId: 1 });
  page.t = 3000; btn.fire('pointerdown', { pointerId: 2 });
  page.t = 3200; btn.fire('pointerup', { pointerId: 2 });
  assert.strictEqual(sent.length, 0, 'still holding with the first finger');
  page.t = 4000; btn.fire('pointerup', { pointerId: 1 });
  assert.deepStrictEqual(sent.map((s) => s.payload), [{ hold: 3000 }]);
});

test('Dock Balance: the score is time inside out of the whole round, also for a phone that was away', () => {
  const pad = el(), label = el();
  // The ring stands still in the middle; the round runs 0–12 s.
  const g = { mini: 'balance', playStart: 0, endsAt: 12000, ax: 0, ay: 0, px: 0, py: 0, radius: 0.2 };
  const { page, sent, run } = phone(g, { '[data-mg-balance]': pad, '[data-mg-bal]': label });
  pad.fire('pointerdown', { clientX: 200, clientY: 200 });
  run(3000); // 3 s inside…
  page.t = 11000; // …then the phone slept 8 s
  pad.fire('pointerup');
  run(11800);
  const final = sent.filter((s) => !s.payload.partial).map((s) => s.payload.balance);
  assert.strictEqual(final.length, 1);
  assert.ok(final[0] >= 24 && final[0] <= 29, `about 3 s of 11.6 (got ${final[0]}%)`);
});

test('Dock Balance: a touch the phone cancels (a system gesture) is a lifted finger', () => {
  const pad = el(), label = el();
  const { sent, run } = phone({ mini: 'balance', playStart: 0, endsAt: 12000, ax: 0, ay: 0, px: 0, py: 0, radius: 0.2 }, { '[data-mg-balance]': pad, '[data-mg-bal]': label });
  pad.fire('pointerdown', { clientX: 200, clientY: 200 });
  run(1000); pad.fire('pointercancel'); run(11800);
  assert.ok(sent[sent.length - 1].payload.balance <= 10, `got ${sent[sent.length - 1].payload.balance}%`);
});

test('Dock Balance: a perfect finger still scores 100%', () => {
  const pad = el(), label = el();
  const { sent, run } = phone({ mini: 'balance', playStart: 0, endsAt: 12000, ax: 0, ay: 0, px: 0, py: 0, radius: 0.2 }, { '[data-mg-balance]': pad, '[data-mg-bal]': label });
  pad.fire('pointerdown', { clientX: 200, clientY: 200 });
  run(11800);
  assert.strictEqual(sent[sent.length - 1].payload.balance, 100);
});

test('Campfire Sequence: an answer that never reached the TV can be tapped in again', () => {
  const label = el();
  const { root, sent } = phone({ mini: 'simon', sub: 'go', length: 4 }, { '[data-mg-seq]': label });
  const tapAll = () => [0, 2, 1, 3].forEach((c) => root.fire('pointerdown', { target: { dataset: { mgColour: String(c) } } }));
  tapAll(); tapAll();
  assert.strictEqual(sent.length, 1, 'one answer while it is on its way');
  if (sent[0].onResult) sent[0].onResult(false); // the link dropped
  assert.strictEqual(label.textContent.trim(), '○ ○ ○ ○');
  tapAll();
  assert.deepStrictEqual(sent.map((s) => s.payload.seq), [[0, 2, 1, 3], [0, 2, 1, 3]]);
});

test('Mosquito Swat: the tap hits the nearest mosquito, and a redrawn screen keeps its count', () => {
  const pad = el(), label = el();
  const bugs = [{ at: 0, life: 9000, x: 50, y: 50 }, { at: 0, life: 9000, x: 58, y: 50 }, { at: 0, life: 9000, x: 10, y: 10 }];
  const { sent } = phone({ mini: 'swat', playStart: 0, bugs }, { '[data-mg-swat]': pad, '[data-mg-swats]': label }, { swats: [2] });
  assert.strictEqual(label.textContent, '1 swatted');
  pad.fire('pointerdown', { clientX: 232, clientY: 200 }); // right on the second one
  assert.deepStrictEqual(sent.map((s) => s.payload), [{ swat: 1 }]);
});

test('Angle Match: an arm set but not locked when the clock runs out counts; an untouched dial sends nothing', () => {
  const g = { mini: 'angle', sub: 'go', base: 0, target: 90, endsAt: 12000 };
  const parts = () => ({ '[data-mg-aim]': Object.assign(el(), { dataset: { mgAim: 'angle' } }), '[data-mg-lock]': el(), '[data-mg-aimv]': el() });
  const p = parts(), one = phone(g, p);
  p['[data-mg-aim]'].fire('pointerdown', { clientX: 200, clientY: 0 }); // straight up
  one.run(11000);
  assert.strictEqual(one.sent.length, 0, 'time left: still theirs to change');
  one.run(11900);
  assert.deepStrictEqual(one.sent.map((s) => s.payload), [{ angle: 90 }]);
  p['[data-mg-lock]'].fire('click');
  assert.strictEqual(one.sent.length, 1, 'once');
  const none = phone(g, parts());
  none.run(11900);
  assert.strictEqual(none.sent.length, 0);
});

test('Track the Ball: the end of the watching time doesn\'t lock an early guess; the end of the guessing time does', () => {
  const p = { '[data-mg-aim]': Object.assign(el(), { dataset: { mgAim: 'track' } }), '[data-mg-lock]': el(), '[data-mg-aimv]': el() };
  const { page, sent, run } = phone({ mini: 'track', sub: 'show', endsAt: 2000 }, p);
  page.state = { gameState: { mini: 'track', sub: 'show', endsAt: 2000 } };
  p['[data-mg-aim]'].fire('pointerdown', { clientX: 100, clientY: 10 });
  run(1990);
  assert.strictEqual(sent.length, 0);
  page.state = { gameState: { mini: 'track', sub: 'guess', endsAt: 12000 } }; // the same screen, patched in place
  run(11000);
  assert.strictEqual(sent.length, 0);
  run(11900);
  assert.deepStrictEqual(sent.map((s) => s.payload), [{ track: 25 }]);
});

test('Dock Balance: a second finger that lifts leaves the first one counting', () => {
  const pad = el(), label = el();
  const { sent, run } = phone({ mini: 'balance', playStart: 0, endsAt: 12000, ax: 0, ay: 0, px: 0, py: 0, radius: 0.2 }, { '[data-mg-balance]': pad, '[data-mg-bal]': label });
  pad.fire('pointerdown', { pointerId: 1, clientX: 200, clientY: 200 });
  pad.fire('pointerdown', { pointerId: 2, clientX: 205, clientY: 200 });
  pad.fire('pointerup', { pointerId: 2 });
  run(11800);
  assert.strictEqual(sent[sent.length - 1].payload.balance, 100);
});

test('Skip Stones: a throw that arrives too late is turned down, not swallowed; a bouncing finger throws once', () => withGame(2, {}, ({ game }) => {
  playMini(game, 'skip');
  game.playStart = Date.now() - 5000;
  assert.strictEqual(game.handleSubmit('p0', { throw: Date.now() - 900 }), false);
  assert.notStrictEqual(game.handleSubmit('p0', { throw: Date.now() }), false);
  assert.strictEqual(game.throws.get('p0'), 1);
  const btn = el(); btn.dataset.mg = 'skip';
  const { page, sent } = phone({ mini: 'skip', playStart: 0, period: 1200, sweet: 0.5, zone: 0.1 }, { '[data-mg]': btn, '[data-mg-skip]': el() });
  page.t = 1000; btn.fire('pointerdown'); page.t = 1080; btn.fire('pointerdown'); page.t = 1500; btn.fire('pointerdown');
  assert.strictEqual(sent.length, 2);
}));

test('Mosquito Swat: a swat is timed from the finger, not from a slow link', () => withGame(2, {}, ({ game }) => {
  playMini(game, 'swat');
  const bug = game.params.bugs[0];
  game.playStart = Date.now() - (bug.at + bug.life + 380); // it arrives 380 ms after the bug left…
  game.handleSubmit('p0', { swat: 0 }, { at: Date.now() - 400 }); // …but was tapped while it was there
  assert.strictEqual(game.raw('p0'), 1);
}));

test('Marshmallow Roast: a hold the TV turned down gives the button back', () => {
  const btn = el(); btn.dataset.mg = 'roast';
  const { page, sent } = phone({ mini: 'roast' }, { '[data-mg]': btn, '.mg-count': el() });
  page.t = 100; btn.fire('pointerdown'); page.t = 900; btn.fire('pointerup');
  if (sent[0].onResult) sent[0].onResult(false);
  assert.strictEqual(btn.textContent, 'HOLD TO ROAST');
});

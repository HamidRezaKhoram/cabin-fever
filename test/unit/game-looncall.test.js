// Loon Call: one check per bug found in the Dec 2026 per-game review. Server rules are played in-process
// with a fake room; the TV and phone parts run the real public/ code in a small fake page.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-looncall-'));
const { test } = require('node:test');
const assert = require('node:assert');
const LoonCall = require('../../games/looncall');

const read = (/** @type {string} */ f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

/** Run `fn` with a game of `n` players (p0, p1, …); its real timers never outlive the test. */
function withGame(/** @type {number} */ n, /** @type {(g: any) => void} */ fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3 },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new LoonCall(room, () => {});
  room.game = game;
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const score = (/** @type {string} */ id) => room.players.get(id).score;
  try { fn({ game, room, leave, score }); } finally { game.destroy(); }
}
/** The note times of phrase `i`. */
const notesOf = (/** @type {any} */ game, i = 0) => game.sched.phrases[i].steps.map((/** @type {number} */ st) => game.sched.phrases[i].echoAt + (st * game.sched.barMs) / game.sched.steps);

// ---------------------------------------------------------------- server rules
test('tune-up: a delay near half a beat (a Bluetooth speaker) is not read as "early"', () => {
  const clicks = Array.from({ length: 8 }, (_, i) => 10000 + i * 600);
  // 290 ms late, give or take 20: half of these are nearer to the NEXT click.
  const taps = clicks.map((c, i) => c + 290 + (i % 2 ? 22 : -14));
  const got = LoonCall.calibrate(clicks, taps);
  assert.ok(Math.abs(got - 294) <= 10, `measured ${got}, not ~294`);
  assert.ok(Math.abs(LoonCall.calibrate(clicks, clicks.map((c) => c + 320)) - 320) <= 1, '320 ms is 320 late, not 280 early');
  assert.strictEqual(LoonCall.calibrate(clicks, clicks.map((c) => c - 120)), -120, 'tapping ahead of the click still works');
});

test('a phone that missed the tune-up and is steadily late is learned from its bars, not marked "too late" all game', () => withGame(2, ({ game, score }) => {
  game.round = 1; game.song();
  const delay = 200;
  for (let i = 0; i < 4; i++) { game.taps.set('p0', notesOf(game, i).map((/** @type {number} */ t) => t + delay)); game.scorePhrase(i); }
  assert.ok(game.calib.get('p0') >= 150, `delay learned: ${game.calib.get('p0')}`);
  assert.ok(game.judged.get('p0').get(3).clean, 'on the beat by the fourth bar');
  assert.ok(score('p0') > 0);
}));

test('a bar tapped at random is not taken for a delay', () => withGame(2, ({ game }) => {
  game.round = 1; game.song();
  game.sched.phrases[0].steps = [0, 4];
  const [a, b] = notesOf(game);
  game.taps.set('p0', [a - 200, b + 200]);
  game.scorePhrase(0);
  assert.ok(!game.calib.get('p0'));
}));

test('a sleeping phone neither blocks IN SYNC nor waters down the caller\'s points', () => withGame(4, ({ game, room, score }) => {
  room.players.get('p3').connected = false;
  game.round = 1; game.composer = 'p0';
  game.compose = () => {};
  game.schedule({ kind: 'call', name: "N0's Call", bpm: 92, root: 392, countIn: 1, clicks: 4, phrases: [[0, 4]], caller: 'p0' });
  for (const id of ['p0', 'p1', 'p2']) game.taps.set(id, notesOf(game));
  game.scorePhrase(0);
  assert.deepStrictEqual(game.phraseLog, [{ phrase: 0, sync: true }]);
  assert.strictEqual(score('p1'), 2 * 30 + 20 + 10, 'the sync bonus');
  assert.strictEqual(score('p0'), 90 + 20, 'everyone who was there echoed both notes: 10 each');
  assert.strictEqual(score('p3'), 0, 'the sleeping phone earns nothing');
}));

test('someone who is there but does not tap still breaks the sync', () => withGame(3, ({ game }) => {
  game.round = 1; game.song();
  game.taps.set('p0', notesOf(game)); game.taps.set('p1', notesOf(game));
  game.scorePhrase(0);
  assert.strictEqual(game.phraseLog[0].sync, false);
}));

test('the caller leaves while writing: someone else writes the call, and nobody is ever called "(left)"', () => withGame(4, ({ game, leave }) => {
  game.round = 2; game.compose();
  const first = game.composer, at = game.sched.startAt;
  leave(first);
  assert.strictEqual(game.phase, 'lc-compose');
  assert.ok(game.room.players.has(game.composer) && game.composer !== first);
  assert.strictEqual(game.sched.caller, game.composer);
  assert.ok(game.sched.startAt >= at);
  // Leaving once the room is echoing the call: it keeps its author's name.
  game.callSong();
  const nick = game.nick(game.composer);
  leave(game.composer);
  assert.strictEqual(game.phase, 'lc-song');
  assert.strictEqual(game.hostView().sched.caller, nick);
}));

test('a game that ends mid-song (too few players) scores nothing after the final standings', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });
  withGame(2, ({ game, score }) => {
    game.round = 1; game.song();
    game.taps.set('p0', notesOf(game));
    game.gameOver();
    t.mock.timers.tick(60000); // every bar's scoring time passes
    assert.strictEqual(score('p0'), 0);
  });
});

test('someone who drums all through a song can still play its last bars', () => withGame(2, ({ game }) => {
  game.round = 1; game.song();
  const s = game.sched, now = Date.now();
  // The last echo bar is on now; 200 taps were made before it.
  s.startAt = now - 60000; s.endAt = now + 5000;
  s.phrases.forEach((/** @type {any} */ p) => { p.echoAt = now - 50000; });
  s.phrases[5].echoAt = now - 100;
  game.taps.set('p0', Array.from({ length: 200 }, (_, i) => now - 40000 + i * 100));
  game.handleSubmit('p0', { tap: now });
  const taps = game.taps.get('p0');
  assert.ok(taps.includes(now), 'the tap counts');
  assert.ok(taps.length <= 200, 'still capped');
}));

// ---------------------------------------------------------------- the TV and the phone
/** The real public/games.js in a fake page. `clock.t` is the server time, `clock.perf` the page's. */
function page(/** @type {any} */ rhythm = null) {
  const clock = { t: 100000, perf: 5000 };
  /** @type {Record<string, any>} */ const games = {};
  /** @type {((f: number) => void)[]} */ const frames = [];
  /** @type {Record<string, any[]>} */ const live = {};
  /** @type {any[]} */ const buzz = [];
  const Rumpus = {
    esc: String, register: (/** @type {string} */ id, /** @type {any} */ impl) => { games[id] = impl; }, scoredList: () => '', av: () => '', signed: String,
    clock: { add: (/** @type {any} */ fn) => { frames.push(fn); } }, time: { now: () => clock.t },
    haptic: (/** @type {any} */ x) => buzz.push(x), sfx: { tick() {} }, music: rhythm ? { rhythm } : null, store: () => null,
  };
  const ctx = vm.createContext({
    window: { Rumpus, addEventListener() {}, matchMedia: () => ({ matches: false }) }, performance: { now: () => clock.perf }, console, setTimeout, clearTimeout,
    document: { getElementsByClassName: (/** @type {string} */ c) => (live[c] = live[c] || []), addEventListener() {} },
  });
  vm.runInContext(read('public/games.js'), ctx);
  return { game: games.looncall, clock, live, buzz, frame: () => frames.forEach((fn) => fn(0)) };
}
const SCHED = { kind: 'song', name: 'S', bpm: 120, root: 400, startAt: 102000, barMs: 2000, countIn: 1, endAt: 108000, beats: 4, steps: 8, feel: '', caller: null,
  clicks: [102000, 102500, 103000, 103500], phrases: [{ steps: [0, 4], by: null, callAt: 104000, echoAt: 106000 }], win: { perfect: 80, good: 150, match: 240 } };
const phoneState = (/** @type {any} */ you = {}) => ({ phase: 'lc-song', gameState: { sched: SCHED }, you: { calib: 0, ...you } });

/** A phone on the song screen: tap() presses the button. */
function phone(/** @type {any} */ you) {
  const p = page();
  /** @type {any} */ let down = null;
  const el = () => ({ dataset: {}, textContent: '', offsetWidth: 1, classList: { add() {}, remove() {}, toggle() {} } });
  const btn = /** @type {any} */ ({ ...el(), addEventListener: (/** @type {string} */ ev, /** @type {any} */ fn) => { if (ev === 'pointerdown') down = fn; } });
  const fb = el();
  /** @type {any[]} */ const sent = [];
  p.game.player(phoneState(you));
  p.game.bind({ querySelector: (/** @type {string} */ q) => (q === '.lc-tap' ? btn : fb) }, { send: (/** @type {any} */ x) => sent.push(x), state: phoneState(you) });
  const tap = (/** @type {number} */ t, late = 0) => { p.clock.t = t + late; p.clock.perf = 5000 + t - 100000 + late; down({ preventDefault() {}, timeStamp: 5000 + t - 100000 }); };
  return { ...p, tap, btn, fb, sent };
}

test('phone: PERFECT / late follows the delay the TV judges with, as it is retuned during the song', () => {
  const p = phone({ calib: 0 });
  p.game.player(phoneState({ calib: 120 })); // a bar was scored: the TV nudged this phone's delay
  p.tap(106120);
  assert.strictEqual(p.btn.dataset.hit, 'perfect', `said "${p.fb.textContent}"`);
});

test('phone: a tap counts from when the finger landed, not from when a busy page got round to it', () => {
  const p = phone({});
  p.tap(106000, 130); // the page was blocked for 130 ms
  assert.strictEqual(p.sent.length, 1);
  assert.ok(Math.abs(p.sent[0].tap - 106000) < 2, `sent ${p.sent[0].tap - 106000} ms late`);
  assert.strictEqual(p.btn.dataset.hit, 'perfect');
});

test('phone: a second finger landing with the first is one tap; the fastest real notes are two', () => {
  const p = phone({});
  p.tap(106000); p.tap(106030);
  assert.strictEqual(p.sent.length, 1, 'one press');
  p.tap(106160); // 16ths at 94 bpm
  assert.strictEqual(p.sent.length, 2);
});

test('the beat meter says GET READY before the count-in, then counts 4 3 2 1 once', () => {
  const p = page();
  p.game.player(phoneState());
  const btn = { dataset: {}, textContent: '', classList: { toggle() {} } };
  p.live['lc-tap'].push(btn);
  p.clock.t = 100400; p.frame(); p.clock.t = 100900; p.frame(); p.clock.t = 101600; p.frame();
  assert.deepStrictEqual(p.buzz, [], 'no beat to feel before the first click');
  assert.strictEqual(btn.textContent, 'GET READY');
  for (const c of SCHED.clicks) { p.clock.t = c + 10; p.frame(); }
  assert.strictEqual(p.buzz.length, 4);
});

/** A fake audio clock that records what gets booked. */
function fakeRhythm(lag = 0) {
  const r = { t: 10, stops: 0, /** @type {number[]} */ calls: [], /** @type {number[]} */ all: [],
    ready: () => true, now: () => r.t, latency: () => lag, stop: () => { r.stops++; r.calls = []; r.all = []; }, busy: () => true,
    call: (/** @type {number} */ t) => { r.calls.push(t); r.all.push(t); } };
  for (const k of ['kick', 'hat', 'click', 'bass', 'cue']) /** @type {any} */ (r)[k] = (/** @type {number} */ t) => { r.all.push(t); };
  return r;
}
const tvState = () => ({ phase: 'lc-song', gameState: { sched: SCHED, choir: [], round: 1, totalRounds: 3 }, you: {} });

test('TV: when the sound clock stops for a while mid-song, the rest of the song is put back on the beat', () => {
  const r = fakeRhythm();
  const p = page(r);
  p.game.host(tvState());
  p.live['lc-meter'] = p.live['lc-meter'] || [];
  p.live['lc-lead'].push({ classList: { toggle() {} } });
  assert.strictEqual(r.calls[0], 14, 'the call is booked for 4 s from now');
  const run = (/** @type {number} */ ms, /** @type {boolean} */ sound) => { for (let k = 0; k < ms / 40; k++) { p.clock.t += 40; if (sound) r.t += 0.04; p.frame(); } };
  const before = r.stops;
  run(1000, true);
  assert.strictEqual(r.stops, before, 'in step: left alone');
  run(600, false); // the TV held its audio for 0.6 s
  run(1400, true);
  const due = r.t + (SCHED.phrases[0].callAt - p.clock.t) / 1000;
  assert.ok(Math.abs(r.calls[0] - due) < 0.02, `call booked ${Math.round((r.calls[0] - due) * 1000)} ms off the beat`);
  assert.strictEqual(r.stops, before + 1, 'booked again once');
});

test('TV: a page that opens mid-song books nothing in the past (it all came out at once)', () => {
  const r = fakeRhythm(0.25);
  const p = page(r);
  p.clock.t = 102400; // the 2nd click is 100 ms away: with a 250 ms output delay it can't be on time
  p.game.host(tvState());
  assert.ok(r.all.length > 5);
  assert.ok(r.all.every((t) => t >= r.t), `booked ${Math.min(...r.all) - r.t} s ago`);
});

test('TV: nothing else plays over a song — no triple-stakes music in the last one, no countdown ticks', () => {
  const src = read('public/host.js');
  const part = (/** @type {string} */ name) => { const i = src.indexOf(`function ${name}(`); return src.slice(i, src.indexOf('\n}', i) + 2); };
  let ticks = 0;
  /** @type {boolean[]} */ const hurry = [];
  const ctx = vm.createContext({ sfx: { tick: () => { ticks++; } }, music: { setHurry: (/** @type {any} */ x) => hurry.push(!!x) }, state: { phase: 'lc-tune' } });
  vm.runInContext(part('cueFor') + '\n' + part('tick'), ctx);
  const cue = (/** @type {any} */ st) => { ctx.st = st; return vm.runInContext('cueFor(st)', ctx); };
  for (const phase of ['lc-song', 'lc-compose']) assert.strictEqual(cue({ phase, gameState: { gameId: 'looncall', multiplier: 3, stage: 3 } }), 'silence', phase);
  assert.strictEqual(cue({ phase: 'trivia-question', gameState: { gameId: 'trivia', multiplier: 3 } }), 'final', 'other games keep their final music');
  for (const phase of ['lc-tune', 'lc-song', 'lc-compose']) { ctx.state = { phase }; vm.runInContext('tick(3)', ctx); }
  assert.strictEqual(ticks, 0, 'one-a-second ticks over the clicks the phones are tuned to');
  ctx.state = { phase: 'trivia-question' }; vm.runInContext('tick(3)', ctx);
  assert.strictEqual(ticks, 1);
});

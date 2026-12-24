// Porch Confessions: bugs found in the per-game review, one check per fix. The game runs in-process with a
// fake room; the TV and phone screens are the real renderers from public/games.js, without a browser.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-tt-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Game = require('../../games/twotruths');

/** Run `fn` with a game of `n` players (p0, p1, … called N0, N1, …), then destroy it.
 * @param {number} n @param {number} rounds @param {(t: { game: any, room: any, leave: (id: string) => void, score: (id: string) => number, write: () => void, callAll: (ids: string[], v: boolean) => void }) => void} fn */
function withGame(n, rounds, fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Game(room, () => {});
  const write = () => { for (const id of game.playerIds()) game.handleSubmit(id, { text: 'the same story' }); };
  /** @param {string[]} ids @param {boolean} v */
  const callAll = (ids, v) => { for (const id of ids) game.handleSubmit(id, { calls: Object.fromEntries([...game.answers.keys()].filter((a) => a !== id).map((a) => [a, v])) }); };
  try {
    game.start();
    fn({ game, room, write, callAll, leave: (id) => { room.players.delete(id); game.onPlayerLeft(id); }, score: (id) => room.players.get(id).score });
  } finally { game.destroy(); }
}

/** The real renderer, with hand-driven timers and a known clock. */
function screens() {
  /** @type {Record<string, any>} */ const games = {};
  /** @type {Map<number, { fn: () => void, ms: number }>} */ const timers = new Map();
  let ids = 0;
  const Rumpus = {
    esc: (/** @type {unknown} */ s) => String(s == null ? '' : s), register: (/** @type {string} */ id, /** @type {any} */ r) => { games[id] = r; },
    scoredList: () => '', signed: (/** @type {number} */ x) => '+' + x, haptic() {}, time: { now: () => 1000 },
    av: (/** @type {string} */ n) => (n === 'Gone' ? '' : `<img alt="${n}">`), // (someone who left has no picture)
  };
  const window = { Rumpus, setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { const id = ++ids; timers.set(id, { ms, fn: () => { timers.delete(id); fn(); } }); return id; }, clearTimeout: (/** @type {number} */ id) => timers.delete(id) };
  // The shared helpers at the top of the file, then this game's section (others need a real page).
  const src = fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8');
  const part = src.indexOf('Porch Confessions\n  /**');
  const end = src.indexOf('  // -----', part);
  const helpers = src.slice(0, src.indexOf('  // -----'));
  assert.ok(part > 0 && end > part);
  vm.runInNewContext(`${helpers}// ${src.slice(part, end)}})();`, { window });
  return { tt: games.twotruths, timers };
}
/** A phone on the judging screen: tap() picks a call, sent[] is what reached the TV. */
function judging(/** @type {any} */ gs) {
  const { tt, timers } = screens();
  /** @type {any[]} */ const sent = [];
  /** @type {(() => void)[]} */ const cleanups = [];
  const state = { phase: 'tt-judge', gameState: { gameId: 'twotruths', round: 1, totalRounds: 1, multiplier: 1, prompt: 'A', endsAt: 21000, answers: [{ id: 'a', nickname: 'Ann', text: 'x' }, { id: 'b', nickname: 'Ben', text: 'y' }], ...gs }, you: { judged: false } };
  const button = { dataset: { tt: 'a', v: '1' }, on: () => {}, addEventListener(/** @type {string} */ _, /** @type {() => void} */ f) { this.on = f; } };
  const root = { querySelectorAll: () => [button], querySelector: () => null };
  const render = () => tt.player(state);
  const bind = () => tt.bind(root, { state, rerender: render, send: (/** @type {any} */ p) => sent.push(JSON.parse(JSON.stringify(p))), onCleanup: (/** @type {() => void} */ f) => cleanups.push(f) });
  render(); bind();
  return { tt, timers, sent, state, render, tap: () => button.on(), leaveScreen: () => cleanups.forEach((f) => f()) };
}

test('a refused confession or an empty set of calls is turned down, not "✓ Sent"', () => withGame(3, 1, ({ game, write }) => {
  assert.strictEqual(game.handleSubmit('p0', { text: '?!' }), false);
  assert.strictEqual(game.handleSubmit('p0', {}), false);
  assert.notStrictEqual(game.handleSubmit('p0', { text: 'fine' }), false);
  write();
  assert.strictEqual(game.phase, 'tt-judge');
  assert.strictEqual(game.handleSubmit('p0', { calls: { p0: true, nobody: true, p1: 'yes' } }), false);
  assert.strictEqual(game.handleSubmit('p0', { text: 'too late' }), false);
  assert.ok(!game.calls.has('p0'));
}));

test('an author who leaves while being judged keeps their name on the TV, and earns nothing', () => withGame(5, 1, ({ game, leave, write, callAll }) => {
  write();
  leave('p4');
  assert.ok(game.hostView().answers.some((/** @type {any} */ a) => a.nickname === 'N4'), 'the wall still says whose it is');
  assert.ok(!JSON.stringify(game.playerView('p0')).includes('(left)'));
  callAll(['p0', 'p1', 'p2', 'p3'], game.answers.get('p4').lie); // everyone gets p4 wrong
  while (!game.hostView().done) game.step();
  const row = game.revealed.find((/** @type {any} */ r) => r.author === 'N4');
  assert.ok(row, 'the reveal names them');
  assert.strictEqual(row.gained, 0, 'no "+200" for someone who is gone');
  assert.ok(!JSON.stringify(game.hostView()).includes('(left)'));
}));

test('a voter who left is named in the reveal, not "nobody"', () => {
  const { tt } = screens();
  const html = tt.host({ phase: 'tt-reveal', gameState: { round: 1, totalRounds: 1, prompt: 'A', revealed: [{}], total: 3, current: { author: 'Ann', text: 'x', lie: true, believed: ['Gone'], doubted: [], gained: 50 } } });
  assert.match(html, /Believed it: +Gone/);
});

test('too few left to play: the last calls are not half scored on the way out', () => withGame(3, 1, ({ game, leave, write, callAll, score }) => {
  write();
  callAll(['p0', 'p1'], true);
  leave('p2'); // the room ends the game right after this
  assert.deepStrictEqual([score('p0'), score('p1')], [0, 0], 'one random confession must not decide the winner');
}));

test('two quiet rounds at the end: no promise of a new prompt when the game is over', () => withGame(3, 1, ({ game }) => {
  const { tt } = screens();
  const tv = () => tt.host({ phase: game.phase, gameState: game.hostGameState() });
  const phone = () => tt.player({ phase: game.phase, ...game.playerView('p0') });
  game.judge();
  assert.match(tv(), /new prompt coming up/); assert.match(phone(), /new prompt coming up/);
  game.nextRound(); game.judge();
  assert.ok(game.empty);
  assert.doesNotMatch(tv(), /new prompt/); assert.doesNotMatch(phone(), /new prompt/);
  game.nextRound();
  assert.strictEqual(game.phase, 'gameover');
}));

test('the phone promises what a right call really pays (×1, ×1, ×3)', () => withGame(4, 3, ({ game, room, write, callAll, score }) => {
  const { tt } = screens();
  for (let round = 1; round <= 3; round++) {
    write();
    const promised = Number((/\+(\d+) for every right call/.exec(tt.player({ phase: game.phase, ...game.playerView('p0') })) || [])[1]);
    for (const p of room.players.values()) p.score = 0;
    callAll(game.playerIds(), true);
    const honest = [...game.answers].filter(([id, a]) => id !== 'p0' && !a.lie).length;
    while (!game.hostView().done) game.step();
    const fooled = game.answers.get('p0').lie ? 3 * 50 * game.mult() : 0;
    assert.strictEqual(score('p0') - fooled, honest * promised, `round ${round}`);
    assert.strictEqual(promised, 100 * game.mult());
    game.nextRound();
  }
}));

test('every confession\'s stamp gets its own suspense: the TV card is a new one each step', () => {
  const { tt } = screens();
  const card = (/** @type {number} */ n) => (/<div class="tt-card"[^>]*>/.exec(tt.host({ phase: 'tt-reveal', gameState: { round: 1, totalRounds: 1, prompt: 'A', revealed: Array(n).fill({}), total: 3, current: { author: 'Ann', text: 'x', lie: true, believed: [], doubted: [] } } })) || [''])[0];
  assert.match(card(1), /data-key=/);
  assert.notStrictEqual(card(1), card(2));
  assert.strictEqual(card(1), card(1));
});

test('calls picked but not locked in when the clock runs out are sent', () => {
  const p = judging({});
  p.tap();
  assert.strictEqual(p.timers.size, 1, 'one timer however often the screen redraws');
  p.state.gameState.endsAt = 11000; // someone hurried us
  p.render();
  const [t] = [...p.timers.values()];
  assert.ok(t.ms >= 10000 && t.ms <= 10500, `at the new end (${t.ms} ms), inside the server's 1.2 s grace`);
  t.fn();
  assert.deepStrictEqual(p.sent, [{ calls: { a: true } }]);
  p.render();
  p.leaveScreen();
  assert.strictEqual(p.timers.size, 0, 'nothing left running after the screen');
});

test('someone else\'s calls landing just as the clock hits 0 do not stop yours from going', () => {
  const p = judging({ endsAt: 1000 }); // (the page's clock says 1000: time is up this very moment)
  p.tap(); // the last pick, and the redraw it causes
  p.render(); // the update from another phone's calls
  assert.strictEqual(p.timers.size, 1, 'still about to send');
  [...p.timers.values()].forEach((t) => t.fn());
  assert.deepStrictEqual(p.sent, [{ calls: { a: true } }]);
  p.render();
  assert.strictEqual(p.timers.size, 0, 'once is enough');
  p.state.gameState.endsAt = -500; // 1.5 s ago: the TV has moved on
  p.render();
  assert.strictEqual(p.timers.size, 0);
});

test('nothing picked: nothing is sent when the clock runs out', () => {
  const p = judging({});
  [...p.timers.values()].forEach((t) => t.fn());
  assert.deepStrictEqual(p.sent, []);
});

test('a phone that slept through to the next game starts judging with no old calls picked', () => {
  const p = judging({});
  p.tap();
  assert.match(p.render(), /Lock in 1\/2/);
  p.state.gameState.prompt = 'B'; // round 1 again, another prompt: a new game in the same room
  assert.match(p.render(), /Lock in 0\/2/);
});

test('French: the menu says these prompts are in English (there is no French confession pack)', () => {
  const pool = /** @type {any[]} */ (require('../../games/library').load('confessions').all);
  const host = fs.readFileSync(path.join(__dirname, '../../public/host.js'), 'utf8');
  const list = (/const FRENCH_GAMES = \[(.*?)\]/.exec(host) || [])[1];
  assert.strictEqual(list.includes("'twotruths'"), pool.some((x) => x.lang === 'fr'));
});

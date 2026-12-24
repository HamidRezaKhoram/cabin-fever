// Campfire Quips: bugs found by reading every phase (Dec 2026). Each check failed on the old code,
// except the "writing is never shown as ×3" guard.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-quips-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Quips = require('../../games/quiplash');
const stats = require('../../games/stats');

/** A started game with players p0…; `rig` puts known matchups on, about to be voted on.
 * @param {number} n @param {(g: { game: any, room: any, leave: (id: string) => void, rig: (m: any[], round?: number) => void }) => void} fn */
function withQuips(n, fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 2, spicy: false },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Quips(room, () => {});
  room.game = game;
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const rig = (/** @type {any[]} */ m, round = 1) => { game.matchups = m; game.round = round; game.matchIndex = -1; game.phase = 'answering'; game.startVoting(); };
  try { game.start(); fn({ game, room, leave, rig }); } finally { game.destroy(); }
}
const pair = (/** @type {number} */ a, /** @type {number} */ b, /** @type {(string | null)[]} */ answers) => ({ prompt: `q${a}${b}`, authors: ['p' + a, 'p' + b], answers });
/** Everyone who may vote picks `side`. @param {any} game @param {number} side */
const allVote = (game, side) => { for (const v of game.voters()) game.handleSubmit(v, { choice: side }); };

test('the last matchup anyone answered pays ×3, even when nobody answered the one after it', () => withQuips(4, ({ game, room, rig }) => {
  rig([pair(0, 1, ['a', 'b']), pair(1, 2, ['c', 'd']), pair(3, 0, [null, null])], 2);
  assert.strictEqual(game.hostGameState().multiplier, 2, 'one more to come');
  allVote(game, 0);
  game.skip();
  assert.strictEqual(game.phase, 'voting');
  assert.strictEqual(game.hostGameState().multiplier, 3, 'the last one of the night');
  allVote(game, 0);
  assert.strictEqual(room.players.get('p1').score, (2 * 100 + 250) * 3);
  game.skip();
  assert.strictEqual(game.phase, 'gameover');
}));

test('"Matchup n of m" counts only the matchups that are shown', () => withQuips(4, ({ game, rig }) => {
  rig([pair(0, 1, [null, null]), pair(1, 2, ['a', 'b']), pair(2, 3, [null, null]), pair(3, 0, ['c', 'd'])]);
  const at = () => { const g = game.hostGameState(); return [g.matchIndex + 1, g.matchCount]; };
  assert.deepStrictEqual(at(), [1, 2]);
  allVote(game, 0);
  assert.deepStrictEqual(at(), [1, 2], 'its result too');
  game.skip();
  assert.deepStrictEqual(at(), [2, 2]);
}));

test('nobody answered anything: writing is never shown as ×3', () => withQuips(3, ({ game }) => {
  game.round = 2;
  assert.strictEqual(game.hostGameState().multiplier, 2);
}));

test('Landslide stays open while 2 people vote, though the rival author left', () => withQuips(4, ({ game, room, leave, rig }) => {
  rig([pair(0, 1, ['a', 'b'])]);
  room.players.get('p0').score = 1000;
  leave('p1');
  assert.strictEqual(game.voters().length, 2);
  assert.deepStrictEqual(game.playerView('p0').you.canBet, { win: true, landslide: true });
  leave('p3');
  assert.strictEqual(game.canBet('p0').landslide, false, 'one voter: no');
}));

test('counts on the TV can be reached after someone leaves', () => withQuips(5, ({ game, leave, rig }) => {
  leave('p4'); // wrote nothing: their two answers never come
  let g = game.hostGameState();
  assert.deepStrictEqual([g.submittedCount, g.totalAnswers], [0, 8]);
  const mine = game.remaining('p0')[0].mi;
  game.handleSubmit('p0', { text: 'x', slot: game.playerView('p0').gameState.slot });
  assert.ok(game.matchups[mine].answers.includes('x'));
  leave('p0'); // wrote one: it still counts
  g = game.hostGameState();
  assert.deepStrictEqual([g.submittedCount, g.totalAnswers], [1, 7]);
  rig([pair(1, 2, ['a', 'b'])]);
  game.room.players.set('p5', { id: 'p5', nickname: 'N5', score: 0, connected: true });
  game.room.players.set('p6', { id: 'p6', nickname: 'N6', score: 0, connected: true });
  game.handleSubmit('p3', { choice: 0 });
  leave('p3');
  g = game.hostGameState();
  assert.deepStrictEqual([g.votedCount, g.voterCount], [1, 3], 'a vote cast before leaving stays, as one of the voters');
}));

test('an author who left keeps their name on their answer and in the highlights', (t) => withQuips(5, ({ game, leave, rig }) => {
  /** @type {any[]} */ const seen = [];
  t.mock.method(stats, 'highlight', (/** @type {any} */ _room, /** @type {any} */ h) => { seen.push(h); });
  rig([pair(0, 1, ['a', 'b'])]);
  game.handleSubmit('p2', { choice: 0 });
  leave('p2');
  leave('p0');
  allVote(game, 0);
  assert.strictEqual(game.result.sides[0].nickname, 'N0');
  assert.deepStrictEqual(game.result.sides[0].voters, ['N2', 'N3', 'N4']);
  assert.strictEqual(seen[0].by, 'N0');
}));

test('an answer still on its way when the prompts change never lands under a new prompt', () => withQuips(3, ({ game }) => {
  const old = ['p0', 'p1', 'p2'].map((id) => ({ id, slot: game.playerView(id).gameState.slot }));
  game.skipQuestion();
  for (const { id, slot } of old) assert.strictEqual(game.handleSubmit(id, { text: 'late', slot }), false);
  assert.strictEqual(game.hostGameState().submittedCount, 0);
  const slot = game.playerView('p0').gameState.slot;
  assert.strictEqual(game.handleSubmit('p0', { text: 'new', slot }), true);
}));

test('French phones: the side-bet buttons are translated at every stake', () => {
  const g = /** @type {any} */ (globalThis);
  const was = g.window;
  g.window = { Rumpus: {} };
  g.MutationObserver = g.MutationObserver || class { observe() {} disconnect() {} };
  try {
    require('../../public/i18n.js');
    const { tr } = g.window.Rumpus.i18n;
    for (const x of [1, 2, 3]) {
      assert.strictEqual(tr(`🤞 I'll win · +${100 * x} / −${100 * x}`), `🤞 Je vais gagner · +${100 * x} / −${100 * x}`);
      assert.strictEqual(tr(`🔥 Landslide (75%+) · +${250 * x} / −${150 * x}`), `🔥 Raz-de-marée (75 %+) · +${250 * x} / −${150 * x}`);
    }
  } finally { g.window = was; }
});

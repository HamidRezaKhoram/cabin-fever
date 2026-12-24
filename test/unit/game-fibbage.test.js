// Fish Tales (games/fibbage.js): bugs found in the per-game review. Played in-process, no sockets.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fib-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Game = require('../../games/fibbage');
const { normalize } = require('../../public/answer-text.js');

/** A started game with n players (p0, p1, …) and this truth. */
function withGame(/** @type {number} */ n, /** @type {string} */ truth, /** @type {(g: any, room: any) => void} */ fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  const game = /** @type {any} */ (new Game(room, () => {}));
  try { game.start(); game.answer = normalize(truth); fn(game, room); } finally { game.destroy(); }
}
const optionOf = (/** @type {any} */ g, /** @type {string} */ text) => g.options.findIndex((/** @type {any} */ o) => o.text === text);

/** The phone's own renderer for the original games (public/play.js), run without a browser. */
function phone(/** @type {any} */ g, /** @type {string} */ id) {
  const src = fs.readFileSync(path.join(__dirname, '../../public/play.js'), 'utf8');
  const body = 'function legacyPlayer(' + src.split('function legacyPlayer(')[1].split('\n}\n')[0] + '\n}';
  const render = new Function('esc', 'waiting', body + '\nreturn legacyPlayer;')(String, String);
  const v = g.playerView(id);
  return String(render(g.phase, v.gameState, v.you));
}

test('the truth reworded (article, plural, order, a number in words) is refused as a lie', () => {
  for (const [truth, lies] of /** @type {[string, string[]][]} */ ([
    ['The Netherlands', ['netherlands', 'The Netherlands!', 'thenetherlands', 'a netherlands']],
    ['to change flesh to fish', ['change flesh to fish']],
    ['A worm', ['worm', 'the worms']],
    ['Typhoons', ['typhoon', 'the typhoon']],
    ['Red and Blue', ['blue and red', 'red & blue', 'red, blue']],
    ['8 minutes', ['eight minutes', 'eight minute']],
    ['Three', ['3']],
  ])) withGame(2, truth, (g) => {
    for (const lie of lies) assert.strictEqual(g.handleSubmit('p0', { text: lie }), false, `"${lie}" is "${truth}"`);
    assert.ok(g.playerView('p0').you.collidedWithTruth);
  });
});

test('a different answer that only resembles the truth is still a good lie', () => {
  for (const [truth, lie] of [['The Netherlands', 'the nether'], ['Red and Blue', 'red and green'], ['Red and Blue', 'blue'], ['8 minutes', '9 minutes'],
    ['A', 'the'], ['Glass', 'glas'], ['STS-107', 'sts 170'], ['Volga', 'volta'], ['S', 'a']]) {
    withGame(2, truth, (g) => { assert.notStrictEqual(g.handleSubmit('p0', { text: lie }), false, `"${lie}" is not "${truth}"`); assert.ok(g.bluffs.has('p0')); });
  }
});

test('"the moon" and "moon" are one lie with two authors, and neither author can pick it', () => withGame(3, 'Truthy', (g, room) => {
  g.handleSubmit('p0', { text: 'the moon' }); g.handleSubmit('p1', { text: 'Moon' }); g.handleSubmit('p2', { text: 'mars' });
  assert.strictEqual(g.options.length, 3);
  const moon = g.options.find((/** @type {any} */ o) => /moon/.test(o.text));
  assert.deepStrictEqual([...moon.authorIds], ['p0', 'p1']);
  g.handleSubmit('p1', { choice: moon.index });
  assert.strictEqual(g.picks.has('p1'), false);
  g.handleSubmit('p2', { choice: moon.index });
  g.handleSubmit('p0', { choice: optionOf(g, 'truthy') }); g.handleSubmit('p1', { choice: optionOf(g, 'truthy') });
  assert.deepStrictEqual([...room.players.values()].map((/** @type {any} */ p) => p.score), [1500, 1500, 0]);
}));

test('the phone says what a 👍 is really worth in ×1, ×2 and ×3 rounds', () => {
  for (const [round, each] of [[1, 50], [3, 150]]) withGame(3, 'Truthy', (g, room) => {
    g.round = round;
    ['one fish', 'two fish', 'old boot'].forEach((text, i) => g.handleSubmit('p' + i, { text }));
    g.handleSubmit('p0', { choice: optionOf(g, 'truthy') });
    assert.ok(phone(g, 'p0').includes(`(+${each} each`), `round ${round}: ${phone(g, 'p0')}`);
    g.handleSubmit('p0', { like: optionOf(g, 'two fish') });
    g.finishChoosing();
    assert.strictEqual(room.players.get('p1').score, each, 'what the server pays');
  });
});

test('the reveal only says "Fooled" to somebody who picked a lie', () => withGame(4, 'Truthy', (g) => {
  ['one fish', 'two fish', 'old boot', 'a duck'].forEach((text, i) => g.handleSubmit('p' + i, { text }));
  g.handleSubmit('p0', { choice: optionOf(g, 'truthy') });
  g.handleSubmit('p1', { choice: optionOf(g, 'one fish') });
  g.finishChoosing(); // time's up: p2 and p3 never guessed
  assert.match(phone(g, 'p0'), /You found it/);
  assert.match(phone(g, 'p1'), /Fooled/);
  assert.match(phone(g, 'p2'), /No answer/);
  assert.doesNotMatch(phone(g, 'p2'), /Fooled/);
}));

test('the guess counter leaves out a player who guessed and went home', () => withGame(4, 'Truthy', (g, room) => {
  ['one fish', 'two fish', 'old boot', 'a duck'].forEach((text, i) => g.handleSubmit('p' + i, { text }));
  g.handleSubmit('p0', { choice: optionOf(g, 'truthy') });
  room.players.delete('p0'); g.onPlayerLeft('p0');
  g.handleSubmit('p1', { choice: optionOf(g, 'truthy') }); g.handleSubmit('p2', { choice: optionOf(g, 'truthy') });
  assert.strictEqual(g.phase, 'fib-choose', 'still waiting for p3');
  const s = g.hostGameState();
  assert.deepStrictEqual([s.pickedCount, s.totalPlayers], [2, 3], 'not "3 / 3" while one is missing');
}));

test('no fact gives its own answer away in the question', () => {
  const words = (/** @type {string} */ s) => ` ${normalize(s)} `;
  const bad = require('../../games/library').load('fibbage').all.filter((/** @type {any} */ x) => words(x.q).includes(words(x.answer)));
  assert.deepStrictEqual(bad.map((/** @type {any} */ x) => `${x.q} | ${x.answer}`), []);
});

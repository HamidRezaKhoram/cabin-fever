// Odd Duck Out bugs, one check per fix, played in-process against the real game class (no sockets).
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-imposter-'));
process.env.RUMPUS_CONTENT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-imposter-content-'));
const { test } = require('node:test');
const assert = require('node:assert');
const library = require('../../games/library');
const Game = require('../../games/imposter');

/** A room of n players (p0, p1, …; `away` ones have a sleeping phone) with a running game.
 * @param {number} n @param {(ctx: { game: any, room: any, leave: (id: string) => void, score: (id: string) => number, crew: () => string[] }) => void} fn
 * @param {string[]} [away] */
function play(n, fn, away = []) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: !away.includes('p' + i) }])) });
  /** @type {any} */ const game = new Game(room, () => {});
  room.game = game;
  try {
    game.start();
    fn({ game, room,
      leave: (id) => { room.players.delete(id); game.onPlayerLeft(id); },
      score: (id) => room.players.get(id).score,
      crew: () => game.playerIds().filter((/** @type {string} */ id) => id !== game.imposter) });
  } finally { game.destroy(); }
}
/** Everyone clues, the crew all vote for the Odd Duck: caught, now guessing. @param {any} game @param {string[]} crew */
function catchDuck(game, crew) {
  for (const id of game.playerIds()) game.handleSubmit(id, { text: 'clue' });
  for (const id of crew) game.handleSubmit(id, { target: game.imposter });
  game.handleSubmit(game.imposter, { target: crew[0] });
  assert.strictEqual(game.phase, 'imp-guess');
}

test('the Odd Duck is someone whose phone is awake, any of them, when enough are', () => {
  /** @type {Set<string>} */ const picked = new Set();
  for (let k = 0; k < 120; k++) play(6, ({ game }) => { picked.add(game.imposter); }, ['p1', 'p4']);
  assert.deepStrictEqual([...picked].sort(), ['p0', 'p2', 'p3', 'p5']);
});

test('with fewer than three phones awake the Odd Duck can be anyone (else the one awake would know who it is)', () => {
  /** @type {Set<string>} */ const picked = new Set();
  for (let k = 0; k < 120; k++) play(4, ({ game }) => { picked.add(game.imposter); }, ['p1', 'p2']);
  assert.strictEqual(picked.size, 4);
});

test('the caught Odd Duck leaving while guessing is still named on the reveal (it said "(left) was the imposter")', () => play(5, ({ game, room, leave, crew }) => {
  const duck = game.imposter, name = room.players.get(duck).nickname;
  catchDuck(game, crew());
  leave(duck);
  assert.strictEqual(game.phase, 'imp-reveal');
  assert.strictEqual(game.hostView().result.imposter, name);
  assert.strictEqual(game.hostView().result.accused, name);
}));

test('three players: the caught Odd Duck leaving still pays the catchers, then the game ends', () => play(3, ({ game, leave, score, crew }) => {
  const voters = crew();
  catchDuck(game, voters);
  leave(game.imposter);
  assert.strictEqual(game.phase, 'imp-reveal');
  for (const id of voters) assert.strictEqual(score(id), 100);
  game.skip();
  assert.strictEqual(game.phase, 'gameover', 'two players can\'t play another round');
}));

test('three players: someone else leaving while the Odd Duck guesses doesn\'t cancel the guess', () => play(3, ({ game, leave, score, crew }) => {
  const [a, b] = crew();
  catchDuck(game, [a, b]);
  leave(a);
  assert.strictEqual(game.phase, 'imp-guess');
  game.handleSubmit(game.imposter, { choice: game.options.indexOf(game.word) });
  assert.strictEqual(game.result.outcome, 'stole');
  assert.deepStrictEqual([score(game.imposter), score(b)], [200, 100]);
  game.skip();
  assert.strictEqual(game.phase, 'gameover');
}));

test('house content as content/README.md describes it (category + words, no "word") gets a secret word', () => {
  const was = library.drawOne;
  const words = ['Chips', 'Popcorn', 'Pretzels', 'Nachos', '?!'];
  library.drawOne = () => /** @type {any} */ ({ id: 'c1', category: 'Snacks', words, a: false });
  try {
    /** @type {Set<string>} */ const seen = new Set();
    for (let k = 0; k < 80; k++) {
      play(4, ({ game, crew }) => {
        const { word } = game.playerView(crew()[0]).you;
        assert.ok(word, 'the crew see a word');
        assert.ok(game.options.includes(word), 'and the Odd Duck can guess it');
        seen.add(word);
      });
    }
    assert.deepStrictEqual([...seen].sort(), ['chips', 'nachos', 'popcorn', 'pretzels']);
  } finally { library.drawOne = was; }
});

test('no phone but the crew\'s, and never the TV, is sent the word or the role before the reveal', () => play(5, ({ game, crew }) => {
  const duck = game.imposter, others = crew(), quoted = JSON.stringify(game.word);
  const check = () => {
    assert.ok(!JSON.stringify(game.playerView(duck).you).includes(quoted), `${game.phase}: the Odd Duck's own part`);
    if (game.phase === 'imp-guess') return;
    for (const view of [game.hostGameState(), game.playerView(duck), ...others.map((id) => ({ gameState: game.playerView(id).gameState }))]) {
      const s = JSON.stringify(view);
      assert.ok(!s.includes(quoted), `${game.phase}: the word`);
      assert.ok(!s.includes('"imposter":"N'), `${game.phase}: the name`);
    }
  };
  check();
  for (const id of game.playerIds()) game.handleSubmit(id, { text: 'zzz' });
  check();
  for (const id of others) game.handleSubmit(id, { target: duck });
  game.handleSubmit(duck, { target: others[0] });
  check();
  assert.deepStrictEqual(game.playerView(others[0]).gameState.options, [], 'the choices go to the guesser and the TV only');
}));

// (Measured in a browser: a 30-letter clue ran under the next card, and equal votes drew a longer bar
// on a longer clue.)
test('TV clue cards: a long clue wraps inside its card and every suspicion bar has the same length', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../public/style.css'), 'utf8');
  const rule = (/** @type {string} */ sel) => css.split('\n').find((l) => l.startsWith(sel + ' {')) || '';
  assert.match(rule('.clue-list li > div'), /flex: 1;.*min-width: 0;/);
  assert.match(rule('.clue-list .clue'), /overflow-wrap: anywhere;/);
});

test('a clue on its way while the word is skipped (or the Odd Duck leaves) is not filed under the new word', () => play(5, ({ game, leave }) => {
  const id = () => game.playerIds()[0];
  const sentBefore = () => ({ at: Date.now() - 80 });
  game.skipQuestion();
  assert.strictEqual(game.handleSubmit(id(), { text: 'old clue' }, sentBefore()), false);
  assert.strictEqual(game.clues.size, 0);
  game.skippedAt = 0;
  leave(game.imposter);
  assert.strictEqual(game.handleSubmit(id(), { text: 'old clue' }, sentBefore()), false);
  assert.notStrictEqual(game.handleSubmit(id(), { text: 'new clue' }, { at: game.skippedAt + 1500 }), false);
  assert.strictEqual(game.clues.size, 1);
}));

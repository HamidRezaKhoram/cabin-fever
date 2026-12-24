// Lakeside Quiz bugs, one check per fix, played in-process against the real game class (no sockets).
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-trivia-'));
process.env.RUMPUS_CONTENT_DIR = '/nonexistent';
const { test } = require('node:test');
const assert = require('node:assert');
const TriviaGame = require('../../games/trivia');
const library = require('../../games/library');
const house = require('../../games/house');
const admin = require('../../core/admin');

/** House edits undone, and the question pools read again without them. */
const clean = () => { house._reset(); house.update({}); };
/** A room of n players (p0, p1, …) with a quiz in it; always destroyed after `fn`.
 * @param {number} n @param {(g: { game: any, room: any, again: () => any }) => void} fn */
function withQuiz(n, fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 10, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any[]} */ const games = [];
  const make = () => { const g = /** @type {any} */ (new TriviaGame(room, () => {})); games.push(g); return g; };
  const game = make();
  // The save goes through JSON, as it does on disk (core/rooms.js).
  const again = () => { const g = make(); g.resume(JSON.parse(JSON.stringify(game.save()))); return g; };
  try { fn({ game, room, again }); } finally { games.forEach((g) => g.destroy()); clean(); }
}
const tag = (/** @type {any} */ g) => { const s = g.playerView('p0').gameState; return `${g.phase}.${s.round}.${s.skipSeq}`; };

test('restart in the middle of a question: the Double Down on the lost answer is given back', () => withQuiz(3, ({ game, room, again }) => {
  game.start(); game.pickCategory(0);
  room.players.get('p0').score = 1000; room.players.get('p1').score = 1000;
  game.doubled.add('p1'); // spent on an earlier question
  game.handleSubmit('p0', { choice: 0, double: true });
  const back = again();
  assert.strictEqual(back.question.q, game.question.q, 'the same question is asked again');
  assert.strictEqual(back.playerView('p0').you.answered, false);
  assert.strictEqual(back.playerView('p0').you.canDouble, true, 'the answer is gone, so its Double Down is too');
  assert.strictEqual(back.playerView('p1').you.canDouble, false, 'one spent earlier stays spent');
}));

test('restart on the reveal: a Double Down that was scored stays spent', () => withQuiz(2, ({ game, room, again }) => {
  game.start(); game.pickCategory(0);
  room.players.get('p0').score = 1000;
  game.handleSubmit('p0', { choice: 0, double: true }); game.handleSubmit('p1', { choice: 0 });
  assert.strictEqual(game.phase, 'trivia-reveal');
  assert.ok(again().doubled.has('p0'));
}));

test('a tap meant for a skipped question or the category pick never answers the next question', () => withQuiz(3, ({ game }) => {
  game.start();
  const pick = tag(game);
  game.pickCategory(0, true); // the clock picked just before the chooser's tap arrived
  assert.strictEqual(game.handleSubmit(game.chooserId, { choice: 1, q: pick }), false);
  assert.strictEqual(game.answers.size, 0);
  const old = tag(game);
  game.skipQuestion();
  assert.strictEqual(game.handleSubmit('p0', { choice: 1, q: old }), false);
  assert.strictEqual(game.answers.size, 0, 'the new question is still unanswered');
  assert.notStrictEqual(game.handleSubmit('p0', { choice: 1, q: tag(game) }), false);
  assert.strictEqual(game.answers.size, 1);
  // The phone really sends the tag the server checks.
  const play = fs.readFileSync(path.join(__dirname, '../../public/play.js'), 'utf8');
  const quiz = play.slice(play.indexOf("case 'trivia-category'"), play.indexOf("case 'trivia-reveal'"));
  assert.strictEqual(quiz.split('"q":"${phase}.${g.round}.${g.skipSeq}"').length - 1, 2);
}));

test('an answer that is not counted is refused, not confirmed to the phone as sent', () => withQuiz(2, ({ game }) => {
  game.start();
  const other = game.chooserId === 'p0' ? 'p1' : 'p0';
  assert.strictEqual(game.handleSubmit(other, { choice: 0 }), false, 'not their pick');
  game.pickCategory(0);
  assert.strictEqual(game.handleSubmit('p0', { choice: 9 }), false, 'no such answer');
  assert.notStrictEqual(game.handleSubmit('p0', { choice: 0 }), false);
  assert.strictEqual(game.handleSubmit('p0', { choice: 1 }), false, 'one answer each');
  game.reveal();
  assert.strictEqual(game.handleSubmit('p1', { choice: 0 }), false, 'too late');
}));

/** A small category in the editor's pool. @param {string} cat @param {number} n @returns {string[]} */
const addCat = (cat, n) => Array.from({ length: n }, (_, i) => String(house.addCustom('trivia', { q: `${cat} ${i}?`, choices: ['a', 'b', 'c', 'd'], correct: 0, cat, a: false }).id));

test('no question twice in one game: a small category that runs dry (skips) goes on with others', () => withQuiz(2, ({ game, again }) => {
  addCat('Tiny', 6);
  game.start();
  game.categoryOptions = ['Tiny']; game.pickCategory(0);
  const asked = [game.question.id];
  for (let i = 0; i < 7; i++) { game.skipQuestion(); asked.push(game.question.id); }
  assert.strictEqual(new Set(asked).size, asked.length);
  const back = again(); // …and a restart remembers what was asked
  for (let i = 0; i < 3; i++) { back.skipQuestion(); asked.push(back.question.id); }
  assert.strictEqual(new Set(asked).size, asked.length);
}));

test('a category whose questions are switched off or banned in /admin is not offered', () => withQuiz(2, ({ game }) => {
  const ids = addCat('Offcat', 6);
  addCat('Bannedcat', 6);
  assert.ok(game.availableCategories().includes('Offcat') && game.availableCategories().includes('Bannedcat'));
  for (const id of ids) house.setDisabled('trivia', id, true);
  house.update({ banned: ['bannedcat'] });
  assert.ok(!game.availableCategories().includes('Offcat'));
  assert.ok(!game.availableCategories().includes('Bannedcat'));
}));

test('house questions in a category too small to be offered still come up', () => withQuiz(2, ({ game }) => {
  const [id] = addCat('House questions', 1);
  game.start();
  const cat = game.categoryOptions[0];
  // Everything else in this category has been skipped before (retired), so only the house question is left to draw.
  for (const q of library.load('trivia').all) if (q.cat === cat) library.recordSkip('trivia', q.id);
  game.pickCategory(0);
  assert.strictEqual(game.question.id, id);
  assert.strictEqual(game.hostGameState().category, 'House questions', 'and the banner says where it is from');
}));

test('nobody is "in last place" while everyone is level', () => withQuiz(3, ({ game, room }) => {
  game.start();
  assert.strictEqual(game.hostGameState().level, true);
  assert.strictEqual(game.playerView('p0').gameState.level, true);
  room.players.get('p1').score = 500;
  assert.strictEqual(game.hostGameState().level, false);
}));

test('/admin trivia: the right answer lands on every button equally often; the four answers must differ', () => {
  const form = { q: 'Whose canoe is it?', answer: 'Right', wrong: ['A', 'B', 'C'] };
  const at = [0, 0, 0, 0];
  for (let i = 0; i < 800; i++) {
    const item = admin.addContent('trivia', form).body.item;
    assert.strictEqual(item.choices[item.correct], 'Right');
    at[item.correct]++;
    house.removeCustom('trivia', item.id);
  }
  assert.ok(at.every((n) => n > 130 && n < 270), 'about 200 each: ' + at);
  assert.strictEqual(admin.addContent('trivia', { ...form, wrong: ['A', 'right', 'C'] }).status, 400);
  assert.strictEqual(admin.addContent('trivia', { ...form, wrong: ['A', 'A', 'C'] }).status, 400);
  clean();
});

test('phones never get the right answer before the reveal, and a wrong double never goes below zero', () => withQuiz(2, ({ game, room }) => {
  game.start(); game.pickCategory(0);
  const wrong = (game.question.correct + 1) % 4;
  room.players.get('p0').score = 300;
  game.handleSubmit('p0', { choice: wrong, double: true });
  for (const v of [game.playerView('p0'), game.playerView('p1'), game.hostGameState()]) assert.ok(!/"correct"|wasCorrect/.test(JSON.stringify(v)));
  game.handleSubmit('p1', { choice: game.question.correct });
  assert.strictEqual(room.players.get('p0').score, 0);
}));

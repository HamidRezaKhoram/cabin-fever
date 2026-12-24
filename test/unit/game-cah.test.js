// Rainy Day Cards, one check per bug: played in-process against the real game class (a fake room, no sockets).
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-cah-'));
process.env.RUMPUS_DATA_DIR = path.join(dir, 'data');
// A house deck of exactly 60 answer cards ("replace" mode): 6 players hold 42 of them, so it runs out.
process.env.RUMPUS_CONTENT_DIR = path.join(dir, 'content');
process.env.RUMPUS_CONTENT_MODE = 'replace';
fs.mkdirSync(process.env.RUMPUS_CONTENT_DIR);
fs.writeFileSync(path.join(process.env.RUMPUS_CONTENT_DIR, 'cah-white.json'), JSON.stringify(Array.from({ length: 60 }, (_, i) => `House card ${i}.`)));
const { test } = require('node:test');
const assert = require('node:assert');
const CAH = require('../../games/cah');

/** @param {number} n @param {Record<string, any>} settings @param {(g: { game: any, room: any, leave: (id: string) => void, play: () => void }) => void} fn */
function withGame(n, settings, fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 12, spicy: true, ...settings },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new CAH(room, () => {});
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const play = () => { for (const id of game.playerIds()) if (id !== game.czarId) game.handleSubmit(id, { cardIndex: 0 }); };
  try { fn({ game, room, leave, play }); } finally { game.destroy(); }
}

test('a sleeping phone is not made the Card Czar while others are awake; it gets its turn once back', () => withGame(4, {}, ({ game, room }) => {
  room.players.get('p1').connected = false;
  game.start();
  assert.strictEqual(game.czarId, 'p0');
  game.nextRound();
  assert.strictEqual(game.czarId, 'p2', 'p1 is asleep: the next seat judges');
  room.players.get('p1').connected = true;
  const czars = [];
  for (let i = 0; i < 3; i++) { game.nextRound(); czars.push(game.czarId); }
  assert.deepStrictEqual(czars, ['p3', 'p0', 'p1']);
  for (const p of room.players.values()) p.connected = false;
  game.nextRound();
  assert.strictEqual(game.czarId, 'p2', 'everyone asleep: the table order still holds');
}));

test('a small deck running out never deals a card that is still in someone\'s hand', () => withGame(6, {}, ({ game, play }) => {
  const check = (/** @type {string} */ when) => {
    const held = [...game.hands.values()].flat();
    assert.strictEqual(held.length, 42, when);
    assert.strictEqual(new Set(held).size, 42, `${when}: the same card is in two places`);
    assert.ok(held.every((/** @type {string} */ c) => c.startsWith('House card')), `${when}: only the house's own cards`);
  };
  check('dealt');
  game.start();
  for (let r = 1; r <= 11; r++) {
    play();
    game.handleSubmit(game.czarId, { choice: 0 });
    assert.strictEqual(game.phase, 'cah-reveal');
    check(`round ${r}`);
    game.nextRound();
  }
}));

test('a deck smaller than the table: hands are full and no hand holds the same card twice', () => withGame(12, {}, ({ game }) => {
  for (const hand of game.hands.values()) {
    assert.strictEqual(hand.length, 7);
    assert.strictEqual(new Set(hand).size, 7);
  }
}));

test('votes for a leaver\'s card: the voter picks again and the real favourite still gets its bonus', () => withGame(6, {}, ({ game, room, leave, play }) => {
  game.start(); // p0 judges
  play();
  const at = (/** @type {string} */ id) => game.revealList.findIndex((/** @type {any} */ e) => e.playerId === id);
  game.handleSubmit('p1', { fav: at('p5') });
  game.handleSubmit('p2', { fav: at('p5') });
  game.handleSubmit('p3', { fav: at('p4') });
  leave('p5');
  assert.strictEqual(game.playerView('p1').you.fav, null, 'their pick is gone: p1 may tap again');
  game.handleSubmit('p0', { choice: at('p1') });
  assert.deepStrictEqual(game.favourites.map((/** @type {any} */ f) => f.nickname), ['N4']);
  assert.strictEqual(room.players.get('p4').score, 200);
}));

test('no favourite bonus is promised (or paid) when only two cards are left to like', () => {
  withGame(3, {}, ({ game, play }) => {
    game.start(); play();
    assert.strictEqual(game.playerView('p1').gameState.favBonus, false);
  });
  withGame(4, {}, ({ game, room, leave, play }) => {
    game.start(); play();
    assert.strictEqual(game.playerView('p1').gameState.favBonus, true);
    leave('p3');
    assert.strictEqual(game.playerView('p1').gameState.favBonus, false);
    const at = (/** @type {string} */ id) => game.revealList.findIndex((/** @type {any} */ e) => e.playerId === id);
    game.handleSubmit('p1', { fav: at('p2') });
    game.handleSubmit('p2', { fav: at('p1') });
    game.handleSubmit('p0', { choice: at('p1') });
    assert.deepStrictEqual(game.favourites, []);
    assert.strictEqual(room.players.get('p2').score, 0);
  });
  const src = fs.readFileSync(path.join(__dirname, '../../public/play.js'), 'utf8');
  assert.match(src, /g\.favBonus === false/, 'the phone changes its text');
});

test('18+ off: no sexual or strong-language cards; no prompt card is a whole page', () => {
  const load = (/** @type {string} */ n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../games/data/pools/${n}.json`), 'utf8'));
  const adult = /\b(fuck\w*|bitch\w*|naked|nipples?|boob\w*|fetish|sexy|pubes|pearl necklace|waterboarding)\b/i;
  for (const n of ['cah-white', 'cah-black']) {
    const bad = load(n).filter((/** @type {any} */ x) => !x.a && adult.test(x.text)).map((/** @type {any} */ x) => x.text);
    assert.deepStrictEqual(bad, [], n);
  }
  assert.deepStrictEqual(load('cah-black').filter((/** @type {any} */ x) => x.text.length > 200).map((/** @type {any} */ x) => x.text.slice(0, 60)), []);
});

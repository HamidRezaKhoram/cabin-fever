// Shared server code, Dec 24 2026: sleeping phones, votes, queued phones, finished games, banned words.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-shared-'));
const { test } = require('node:test');
const assert = require('node:assert');
const { startServer, makeHost, makePlayer, makeRoom, until, once, sleep } = require('../helpers');

/** @param {string} id @param {number} n */
function mk(id, n = 4) {
  const Game = require(`../../games/${id}`);
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Game(room, () => {});
  room.game = game;
  return { game, room };
}

test('a phone that went to sleep stops holding the room up after a while', { timeout: 30000 }, async () => {
  const srv = await startServer({ RUMPUS_AWAY_MS: '1500', RUMPUS_ANSWER_MS: '60000' });
  try {
    const { h, ps } = await makeRoom(srv, ['Ann', 'Ben', 'Cat', 'Dan']);
    h.emit('host:startGame', { gameId: 'closest' });
    await until(() => h.state.phase === 'cg-guess', 'question up');
    ps[3].sock.disconnect();
    for (const p of ps.slice(0, 3)) p.sock.emit('player:submit', { payload: { number: '5' } });
    await until(() => h.state.players.some((/** @type {any} */ p) => !p.connected), 'Dan offline');
    await sleep(500);
    assert.strictEqual(h.state.phase, 'cg-guess', 'a short nap is waited for');
    await until(() => h.state.phase === 'cg-reveal', 'the reveal comes without Dan', 5000);
  } finally { await srv.stop(); }
});

test('waitingIds: someone away too long is left out, unless everybody is away', () => {
  const { game, room } = mk('closest', 3);
  try {
    const p = room.players.get('p2');
    p.connected = false; p.awayAt = Date.now();
    assert.deepStrictEqual(game.waitingIds(), ['p0', 'p1', 'p2'], 'just dropped: still waited for');
    p.awayAt = Date.now() - 60000;
    assert.deepStrictEqual(game.waitingIds(), ['p0', 'p1']);
    for (const x of room.players.values()) { x.connected = false; x.awayAt = Date.now() - 60000; }
    assert.strictEqual(game.waitingIds().length, 3, 'nobody here: the clock runs as usual');
  } finally { game.destroy(); }
});

test('a pace vote that has its majority because someone dropped passes', { timeout: 30000 }, async () => {
  const srv = await startServer({ RUMPUS_ANSWER_MS: '60000', RUMPUS_REVEAL_MS: '60000' });
  try {
    const { h, ps } = await makeRoom(srv, ['Ann', 'Ben', 'Cat', 'Dan']);
    h.emit('host:startGame', { gameId: 'closest' });
    await until(() => h.state.phase === 'cg-guess', 'question up');
    for (const p of ps) p.sock.emit('player:submit', { payload: { number: '5' } });
    await until(() => h.state.phase === 'cg-reveal', 'reveal');
    for (const p of ps.slice(0, 2)) p.sock.emit('player:vote', { kind: 'ready' });
    await until(() => h.state.pace.counts.ready === 2, 'two votes of four');
    assert.strictEqual(h.state.phase, 'cg-reveal');
    ps[3].sock.disconnect();
    await until(() => h.state.phase !== 'cg-reveal', 'two of three: next question', 5000);
  } finally { await srv.stop(); }
});

test('a queued phone that reloads keeps its place and its name; another phone can\'t take the name', { timeout: 30000 }, async () => {
  const srv = await startServer();
  try {
    const h = await makeHost(srv);
    for (const n of ['Ann', 'Ben', 'Cat', 'Dan']) await makePlayer(srv, h.code, n);
    h.emit('host:startGame', { gameId: 'storm' });
    await until(() => h.state.phase === 'st-roles', 'started');
    const ask = async (/** @type {string} */ device) => {
      const s = srv.connect();
      await once(s, 'connect');
      const got = Promise.race([once(s, 'player:queued').then(() => 'queued'), once(s, 'player:joinError').then((/** @type {any} */ e) => e.reason)]);
      s.emit('player:joinRoom', { code: h.code, nickname: 'Eve', device });
      return got;
    };
    assert.strictEqual(await ask('eve-phone-0001'), 'queued');
    assert.strictEqual(await ask('eve-phone-0001'), 'queued', 'her old link is still open: the same phone');
    assert.match(String(await ask('other-phone-02')), /taken/);
  } finally { await srv.stop(); }
});

test('a finished game stays finished: no points, no second game over', () => {
  const { game, room } = mk('closest', 2);
  try {
    let pushes = 0;
    game.gameOver();
    game.push = () => { pushes++; };
    assert.strictEqual(game.award('p0', 100), 0);
    assert.strictEqual(room.players.get('p0').score, 0);
    game.gameOver();
    assert.strictEqual(pushes, 0);
  } finally { game.destroy(); }
});

test('Storm Watch: the raccoon leaving on the scores screen changes nothing', { timeout: 60000 }, async () => {
  const srv = await startServer();
  try {
    const { h, ps } = await makeRoom(srv, ['Ann', 'Ben', 'Cat', 'Dan']);
    h.emit('host:startGame', { gameId: 'storm' });
    await until(() => h.state.phase === 'st-roles', 'started');
    for (let i = 0; i < 300 && h.state.phase !== 'gameover'; i++) { h.emit('host:skip'); await sleep(40); }
    assert.strictEqual(h.state.phase, 'gameover');
    const scores = () => JSON.stringify(h.state.gameState.standings.map((/** @type {any} */ x) => [x.nickname, x.score]).sort());
    const before = new Map(h.state.gameState.standings.map((/** @type {any} */ x) => [x.nickname, x.score]));
    for (const p of ps.slice(0, 2)) { p.sock.emit('player:leave'); await sleep(150); assert.strictEqual(h.state.phase, 'gameover'); }
    for (const [n, s] of JSON.parse(scores())) assert.strictEqual(s, before.get(n));
  } finally { await srv.stop(); }
});

test('banning a word matches what people read, not the field names', () => {
  const house = require('../../games/house');
  const lib = require('../../games/library');
  try {
    house.update({ banned: ['answer'] });
    assert.ok(lib.load('closest').all.filter((/** @type {any} */ x) => house.isBanned(x)).length < 5);
    assert.strictEqual(house.isBanned({ id: 'x', q: 'What is the answer?', answer: 1 }), true);
    assert.strictEqual(house.isBanned({ id: 'x', q: 'How many?', choices: ['the answer', 'b'] }), true);
  } finally { house.update({ banned: [] }); }
});

/** p3's phone has been asleep for a minute. @param {any} room */
const doze = (room) => { const p = room.players.get('p3'); p.connected = false; p.awayAt = Date.now() - 60000; };

test('Campfire Quips doesn\'t wait for a sleeping phone, writing or voting', () => {
  const { game, room } = mk('quiplash');
  try {
    game.start(); doze(room);
    for (const id of ['p0', 'p1', 'p2']) for (let k = 0; k < 2; k++) game.handleSubmit(id, { text: `a quip ${id} ${k}` });
    assert.notStrictEqual(game.phase, 'answering');
    while (game.phase === 'results') game.nextMatchup(); // (a matchup the sleeper was in is a forfeit: no vote)
    assert.strictEqual(game.phase, 'voting');
    const m = game.matchups[game.matchIndex];
    for (const id of ['p0', 'p1', 'p2']) if (!m.authors.includes(id)) game.handleSubmit(id, { choice: 0 });
    assert.notStrictEqual(game.phase, 'voting');
  } finally { game.destroy(); }
});

test('Cottage Crush doesn\'t wait for a sleeping phone\'s notes or replies', () => {
  const { game, room } = mk('crush');
  try {
    game.start(); doze(room);
    for (const id of ['p0', 'p1', 'p2']) while (game.phase === 'cr-mingle' && !game.mingleDone(id)) assert.notStrictEqual(game.handleSubmit(id, { to: 'p3', text: 'hello there' }), false);
    assert.strictEqual(game.phase, 'cr-pick', 'all the notes went to the sleeper: nobody here has one to answer');
  } finally { game.destroy(); }
});

test('Storm Watch doesn\'t wait for a sleeping phone\'s accusation', () => {
  const { game, room } = mk('storm', 5);
  try {
    game.start(); doze(room); game.winner = 'raccoon'; game.toAccuse();
    for (const id of ['p0', 'p1', 'p2', 'p4']) game.handleSubmit(id, { accuse: id === 'p0' ? 'p1' : 'p0' });
    assert.strictEqual(game.phase, 'st-final');
  } finally { game.destroy(); }
});

test('Lakeside Quiz doesn\'t wait for a sleeping phone\'s answer', () => {
  const { game, room } = mk('trivia');
  try {
    game.start();
    if (game.phase === 'trivia-category') game.handleSubmit(game.chooserId, { choice: 0 });
    doze(room);
    for (const id of ['p0', 'p1', 'p2']) game.handleSubmit(id, { choice: 0 });
    assert.strictEqual(game.phase, 'trivia-reveal');
  } finally { game.destroy(); }
});

test('Message in a Bottle doesn\'t wait for a sleeping phone\'s favourite or doodle vote', () => {
  const { game, room } = mk('telephone');
  try {
    game.start(); doze(room);
    const pic = 'data:image/png;base64,AAAA';
    game.chains = ['p0', 'p1'].map((by) => ({ entries: [{ type: 'text', content: 'a goose', by: 'p3' }, { type: 'drawing', content: pic, by }] }));
    game.favs = game.chains.map(() => new Map());
    game.phase = 'tel-reveal'; game.revealIndex = 0; game.openFavs();
    for (const id of ['p0', 'p1', 'p2']) game.handleFav(id, { fav: id === 'p0' ? 0 : 1 });
    assert.strictEqual(game.revealIndex, 1, 'the favourites');
    game.beginVote();
    assert.strictEqual(game.phase, 'tel-vote');
    for (const id of ['p0', 'p1', 'p2']) game.handleVote(id, { key: id === 'p0' ? '1:1' : '0:1' });
    assert.notStrictEqual(game.phase, 'tel-vote');
  } finally { game.destroy(); }
});

test('Fish Tales and Rainy Day Cards don\'t wait for a sleeping phone\'s pick or card', () => {
  const f = mk('fibbage');
  try {
    f.game.start();
    f.game.phase = 'fib-choose'; f.game.picks = new Map([['p0', 0], ['p1', 0], ['p2', 1]]);
    f.game.options = [{ text: 'a', authorIds: new Set() }, { text: 'b', authorIds: new Set() }, { text: 'c', authorIds: new Set() }];
    assert.strictEqual(f.game.choosingDone(), false);
    doze(f.room);
    assert.strictEqual(f.game.choosingDone(), true);
  } finally { f.game.destroy(); }
  const c = mk('cah');
  try {
    c.game.start(); doze(c.room);
    assert.strictEqual(c.game.phase, 'cah-submit');
    assert.strictEqual(c.game.cardsIn(), false, 'no card yet');
    for (const id of ['p0', 'p1', 'p2']) if (id !== c.game.czarId) { assert.strictEqual(c.game.phase, 'cah-submit'); c.game.handleSubmit(id, { cardIndex: 0 }); }
    assert.notStrictEqual(c.game.phase, 'cah-submit');
  } finally { c.game.destroy(); }
});

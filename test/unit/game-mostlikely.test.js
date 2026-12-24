// Cabin Superlatives in depth: shy players, leavers, newcomers, ties, a full room, and what the TV and
// phones say about each result.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-ml-'));
const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { startServer, makePlayer, makeRoom, until } = require('../helpers');
const Game = require('../../games/mostlikely');
const flow = require('../../games/flow');

const ROOT = path.join(__dirname, '../..');

/** Play with a room of n (p0, p1, …) in-process. @param {number} n @param {(g: any) => void} fn @param {string[]} [shy] */
function play(n, fn, shy = []) {
  const person = (/** @type {string} */ id) => ({ id, nickname: 'N' + id.slice(1), score: 0, connected: true, shy: shy.includes(id) });
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 5 }, players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, person('p' + i)])) });
  /** @type {any} */ const game = new Game(room, () => {});
  const vote = (/** @type {string} */ id, /** @type {string} */ target) => game.handleSubmit(id, { target });
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const join = (/** @type {string} */ id) => room.players.set(id, person(id));
  const you = (/** @type {string} */ id) => game.playerView(id).you;
  const ballot = (/** @type {string} */ id) => game.playerView(id).gameState.targets.map((/** @type {any} */ t) => t.id);
  try { game.start(); fn({ game, room, vote, leave, join, you, ballot, p: (/** @type {string} */ id) => room.players.get(id) }); } finally { game.destroy(); }
}

/** The real TV / phone markup for this game, and the French dictionary. */
function client() {
  /** @type {Record<string, any>} */ const games = {};
  const esc = (/** @type {unknown} */ s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const Rumpus = /** @type {any} */ ({
    esc, av: () => '', signed: (/** @type {number} */ n) => (n < 0 ? `−${-n}` : `+${n}`), clock: { add() {} },
    register: (/** @type {string} */ id, /** @type {any} */ impl) => { games[id] = impl; },
    scoredList: (/** @type {any[]} */ l) => l.map((x) => `${x.nickname} +${x.gained}`).join(', '),
  });
  const context = vm.createContext({ window: { Rumpus }, document: { getElementsByClassName: () => [] }, MutationObserver: class { observe() {} disconnect() {} } });
  for (const f of ['i18n.js', 'games.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'), context);
  return { ui: games.mostlikely, tr: Rumpus.i18n.tr };
}
const tvState = (/** @type {any} */ game) => ({ phase: game.phase, gameState: game.hostGameState() });
const phoneState = (/** @type {any} */ game, /** @type {string} */ id) => ({ phase: game.phase, ...game.playerView(id) });

test('someone turns shy after a vote for them: it no longer counts, and its voter gets the ballot back', () => play(4, ({ game, vote, you, ballot, p }) => {
  vote('p0', 'p3'); vote('p1', 'p3');
  p('p3').shy = true;
  assert.strictEqual(you('p0').voted, false, 'p0 votes again');
  assert.deepStrictEqual(ballot('p0'), ['p0', 'p1', 'p2']);
  assert.strictEqual(game.hostView().votedCount, 0, 'the TV counts votes that stand');
  vote('p2', 'p1'); vote('p3', 'p1');
  assert.strictEqual(game.phase, 'ml-vote', 'still waiting for the two who must vote again');
  vote('p0', 'p1'); vote('p1', 'p2');
  assert.strictEqual(game.phase, 'ml-reveal');
  assert.deepStrictEqual(game.result.topIds, ['p1']);
}));

test('time runs out with votes for someone now shy: they are not the answer and nobody scores for them', () => play(4, ({ game, vote, p, you }) => {
  vote('p0', 'p3'); vote('p1', 'p3');
  p('p3').shy = true;
  game.skip();
  assert.deepStrictEqual(game.result.tally, []);
  assert.strictEqual(p('p0').score, 0);
  assert.strictEqual(you('p0').picked, false);
}));

test('a newcomer makes two votable players: a shy one voted for until then is off the ballot and out of the result', () => play(3, ({ game, vote, join, ballot, you }) => {
  assert.strictEqual(ballot('p0').length, 3, 'one votable player is no ballot: everybody is on it');
  vote('p0', 'p1'); vote('p2', 'p1');
  join('p3');
  assert.deepStrictEqual(ballot('p0'), ['p0', 'p3']);
  assert.strictEqual(you('p0').voted, false);
  game.skip();
  assert.deepStrictEqual(game.result.topIds, []);
}, ['p1', 'p2']));

test('everyone is shy: everyone is votable and the round counts', () => play(3, ({ game, vote, ballot }) => {
  assert.strictEqual(ballot('p0').length, 3);
  for (const id of ['p0', 'p1', 'p2']) vote(id, 'p2');
  assert.deepStrictEqual(game.result.topIds, ['p2']);
}, ['p0', 'p1', 'p2']));

test('turning shy on the result screen changes nothing about a vote already counted', () => play(3, ({ vote, you, p }) => {
  for (const id of ['p0', 'p1', 'p2']) vote(id, 'p2');
  p('p2').shy = true;
  assert.deepStrictEqual(you('p0'), { withCrowd: true, picked: true, gained: 100 });
}));

test('leavers: their vote goes, a vote for them can be recast, and the last one missing ends the vote', () => play(5, ({ game, vote, leave, you }) => {
  vote('p0', 'p4'); vote('p1', 'p2'); vote('p4', 'p2');
  leave('p4');
  assert.strictEqual(you('p0').voted, false);
  assert.strictEqual(vote('p0', 'p4'), false, 'nobody can vote for someone who left');
  vote('p0', 'p2'); vote('p2', 'p2');
  leave('p3');
  assert.strictEqual(game.phase, 'ml-reveal');
  assert.deepStrictEqual(game.result.tally.map((/** @type {any} */ t) => [t.id, t.votes]), [['p2', 3]]);
}));

test('12 players: six names with two votes each all win and all twelve score; second votes and junk are refused', () => play(12, ({ game, vote, p }) => {
  assert.strictEqual(vote('p0', 'nobody'), false);
  assert.strictEqual(game.handleSubmit('p0', { target: { toString: 1 } }), false);
  for (let i = 0; i < 11; i++) { vote('p' + i, 'p' + (i % 6)); vote('p' + i, 'p11'); }
  vote('p11', 'p5');
  assert.strictEqual(game.result.topIds.length, 6);
  for (let i = 0; i < 12; i++) assert.strictEqual(p('p' + i).score, 100);
}));

test('pace votes: the last question can be skipped and stays the last; a skipped vote starts clean', () => play(3, ({ game, vote, you }) => {
  game.round = 4; game.nextRound();
  vote('p0', 'p1');
  assert.deepStrictEqual(flow.allowedVotes(game), ['hurry', 'skipq']);
  game.skipQuestion();
  assert.deepStrictEqual([game.round, game.mult(), you('p0').voted], [5, 3, false]);
  for (const id of ['p0', 'p1', 'p2']) vote(id, 'p1');
  assert.strictEqual(you('p0').gained, 300);
  game.skip();
  assert.strictEqual(game.phase, 'gameover');
}));

test('a split vote is not "No votes. Cowards.": the TV and phones say nobody agreed, in French too', () => play(3, ({ game, vote }) => {
  const { ui, tr } = client();
  for (const id of ['p0', 'p1', 'p2']) vote(id, id);
  const tv = ui.host(tvState(game)), phone = ui.player(phoneState(game, 'p0'));
  assert.ok(!/No votes/.test(tv) && /No two of you agree!/.test(tv), tv);
  assert.ok(!/Against the grain/.test(phone) && /No two of you agree!/.test(phone), phone);
  assert.ok(tr('No two of you agree!'));
}));

test('nobody voted: the TV says so, and a phone reads "No vote"', () => play(3, ({ game }) => {
  const { ui } = client();
  game.skip();
  assert.match(ui.host(tvState(game)), /No votes\. Cowards\./);
  assert.match(ui.player(phoneState(game, 'p0')), /<h1>No vote<\/h1>/);
}));

test('a full room\'s votes take two columns on the TV (one column of 11 ran off a 720p screen); a few keep one', () => play(12, ({ game, vote }) => {
  const { ui } = client();
  for (let i = 0; i < 12; i++) vote('p' + i, 'p' + (i % 6));
  assert.match(ui.host(tvState(game)), /class="bars bars-many"/);
  game.nextRound();
  for (let i = 0; i < 12; i++) vote('p' + i, 'p' + (i % 5));
  assert.doesNotMatch(ui.host(tvState(game)), /bars-many/);
  const css = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');
  assert.match(css, /body\.host \.bars-many \{ display: grid; grid-template-columns: 1fr 1fr;/);
}));

test('French: the winner line and the ×2 / ×3 gains are translated, not only +100', () => play(3, ({ game, vote }) => {
  const { ui, tr } = client();
  for (const round of [1, 4, 5]) {
    game.round = round - 1; game.nextRound();
    for (const id of ['p0', 'p1', 'p2']) vote(id, 'p1');
    const h1 = /<h1>([^<]+)<\/h1>/.exec(ui.player(phoneState(game, 'p0')));
    assert.ok(h1 && tr(h1[1]) === `Avec la foule ! +${100 * game.mult()}`, `${h1 && h1[1]} → ${h1 && tr(h1[1])}`);
  }
  assert.match(ui.host(tvState(game)), /The group has spoken:/);
  assert.ok(tr('The group has spoken: '));
}));

test('over the wire: a phone that voted for someone who then turns shy gets a new ballot; a newcomer votes at once', async () => {
  const srv = await startServer({ RUMPUS_ML_VOTE_MS: '60000' });
  try {
    const { h, by } = await makeRoom(srv, ['Ann', 'Ben', 'Cat', 'Dan']);
    h.emit('host:startGame', { gameId: 'mostlikely' });
    await until(() => by.Ann.state.phase === 'ml-vote', 'voting');
    by.Ann.submit({ target: by.Cat.id });
    await until(() => by.Ann.state.you.voted && h.state.gameState.votedCount === 1, 'vote in');
    by.Cat.sock.emit('player:prefs', { shy: true });
    await until(() => by.Ann.state.you.voted === false && h.state.gameState.votedCount === 0, 'ballot back');
    const eve = await makePlayer(srv, h.code, 'Eve');
    await until(() => eve.state && eve.state.gameState.targets.length === 4, 'the newcomer has a ballot');
    for (const p of [by.Ann, by.Ben, by.Cat, by.Dan, eve]) p.submit({ target: by.Dan.id });
    await h.phase('ml-reveal');
    assert.deepStrictEqual(h.state.gameState.result.topIds, [by.Dan.id]);
  } finally { await srv.stop(); }
});

test('a vote tapped on a prompt the room just skipped does not answer the next prompt', () => play(3, ({ game }) => {
  const { ui } = client();
  /** What the first button of this phone's ballot sends. */
  const tap = () => JSON.parse((/data-send="([^"]+)"/.exec(ui.player(phoneState(game, 'p0'))) || [])[1].replace(/&quot;/g, '"'));
  const old = tap();
  game.skipQuestion();
  assert.strictEqual(game.handleSubmit('p0', old), false);
  assert.strictEqual(game.votes.size, 0);
  assert.notStrictEqual(game.handleSubmit('p0', tap()), false);
  assert.strictEqual(game.votes.size, 1);
}));

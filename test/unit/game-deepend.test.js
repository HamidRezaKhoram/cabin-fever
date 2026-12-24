'use strict';
/* The Deep End: bugs found in the December 2026 check (matching, the vote when people leave or agree, the
 * TV judge after a restart, the 🤯 label). The game is played in-process here, without a server. */
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const DeepEnd = require('../../games/deepend');
const rarity = require('../../games/rarity');

/** @type {any[]} */
const running = [];
afterEach(() => { for (const g of running.splice(0)) g.destroy(); });

const FRUIT = { id: 't', q: 'Name a fruit', answers: [[0, 'apple'], [1, 'mango'], [2, 'papaya'], [3, 'lychee'], [4, 'durian']] };

/** A game on its first category (always FRUIT). @param {string[]} ids @param {any} [Game] */
function play(ids, Game = DeepEnd) {
  const room = { settings: {}, players: new Map(ids.map((id) => [id, { id, nickname: id.toUpperCase(), score: 0, connected: true }])) };
  const g = new Game(/** @type {any} */ (room), () => {});
  running.push(g);
  g.start();
  g.item = FRUIT;
  g.chart = Game.chartOf(FRUIT);
  return { g, room, leave: (/** @type {string} */ id) => { room.players.delete(id); g.onPlayerLeft(id); } };
}
const rowOf = (/** @type {any} */ g, /** @type {string} */ id) => g.result.rows.find((/** @type {any} */ r) => r.id === id);

test('matching: one of a thing and several of it are the same answer', () => {
  const pairs = [['cookie', 'cookies'], ['brownie', 'brownies'], ['movie', 'movies'], ['shoe', 'shoes'], ['canoe', 'canoes'], ['bus', 'buses'], ['octopus', 'octopuses'],
    ['axe', 'axes'], ['pickaxe', 'pickaxes'], ['headache', 'headaches'], ['berry', 'berries'], ['sky', 'skies'], ['pie', 'pies'], ['potato', 'potatoes'], ['fox', 'foxes'],
    ['peach', 'peaches'], ['glass', 'glasses'], ['knife', 'knives'], ['wolf', 'wolves'], ['loaf', 'loaves'], ['olive', 'olives'], ['glove', 'gloves'], ['mouse', 'mice'],
    ['goose', 'geese'], ['emu', 'emus'], ['house', 'houses'], ['horse', 'horses'], ['cheese', 'cheeses'], ['toe', 'toes']];
  for (const [one, many] of pairs) {
    assert.strictEqual(DeepEnd.keyOf(one), DeepEnd.keyOf(many), `${one} / ${many}`);
    for (const [chart, typed] of [[one, many], [many, one]]) {
      const hit = DeepEnd.lookup(DeepEnd.chartOf({ id: 't', q: 'x', answers: [[2, chart]] }), typed);
      assert.ok(hit && hit.tier === 2, `"${typed}" is "${chart}" on the chart`);
    }
  }
  for (const [a, b] of [['bus', 'bush'], ['olive', 'olaf'], ['pie', 'pig'], ['shoe', 'show']]) assert.notStrictEqual(DeepEnd.keyOf(a), DeepEnd.keyOf(b), `${a} is not ${b}`);
});

test('matching: letters like ł, ø and æ match their plain spelling; other scripts are answers too', () => {
  for (const [a, b] of [['złoty', 'zloty'], ['Smørrebrød', 'smorrebrod'], ['rosół', 'rosol'], ['œuf', 'oeuf'], ['Weißwurst', 'weisswurst'], ['baʿal', 'baal']]) assert.strictEqual(DeepEnd.keyOf(a), DeepEnd.keyOf(b), a);
  const { g } = play(['a', 'b']);
  assert.notStrictEqual(g.handleSubmit('a', { text: 'خربزه' }), false, 'a Persian answer is taken, not refused as empty');
  assert.strictEqual(g.answers.get('a'), 'خربزه');
  assert.notStrictEqual(DeepEnd.keyOf('дыня'), DeepEnd.keyOf('слива'), 'two different answers stay different');
  assert.strictEqual(g.handleSubmit('b', { text: '!!! 🤿' }), false, 'nothing in it: still refused');
});

test('matching: a real word is not a typo of another one (motel is not hotel)', () => {
  const chart = DeepEnd.chartOf({ id: 't', q: 'x', answers: [[1, 'hotel'], [1, 'alder'], [2, 'wrists'], [2, 'krill'], [1, 'melon'], [0, 'yogurt'], [1, 'lily'], [2, 'ratchet']] });
  for (const other of ['motel', 'motels', 'elder', 'waist', 'grill', 'hatchet']) assert.strictEqual(DeepEnd.lookup(chart, other), null, other);
  for (const [typo, name] of [['hotle', null], ['hotell', 'hotel'], ['mellon', 'melon'], ['yoghurt', 'yogurt'], ['lilly', 'lily'], ['ratchett', 'ratchet'], ['krilll', 'krill']]) {
    const hit = DeepEnd.lookup(chart, String(typo));
    assert.strictEqual(hit && hit.name, name, String(typo));
  }
});

test('rarity: a plural is as rare as its singular', () => {
  for (const [one, many] of [['finch', 'finches'], ['canary', 'canaries'], ['leech', 'leeches'], ['beagle', 'beagles']]) assert.strictEqual(rarity.offChartTier(many), rarity.offChartTier(one), many);
});

test('everyone wrote the same off-chart answer: nobody is left to vote, so it counts (one tier up for sharing)', () => {
  const { g } = play(['a', 'b']);
  g.handleSubmit('a', { text: 'cloudberry' });
  g.handleSubmit('b', { text: 'cloudberries' });
  assert.strictEqual(g.phase, 'dd-reveal', 'no vote');
  const alone = DeepEnd.offChartTier('cloudberry');
  for (const id of ['a', 'b']) {
    assert.strictEqual(rowOf(g, id).tier, alone - 1, 'counts, one tier shallower');
    assert.ok(rowOf(g, id).gained > 0);
    assert.doesNotMatch(rowOf(g, id).note, /said no/);
  }
});

test('someone leaves during the vote: their answer leaves it too, and the room is not held up', () => {
  const { g, leave } = play(['a', 'b', 'c']);
  g.handleSubmit('a', { text: 'zorp' });
  g.handleSubmit('b', { text: 'mango' });
  g.handleSubmit('c', { text: 'apple' });
  assert.strictEqual(g.phase, 'dd-judge');
  leave('a');
  assert.strictEqual(g.phase, 'dd-reveal', 'nothing left to judge');
  assert.deepStrictEqual(g.result.rows.map((/** @type {any} */ r) => r.id).sort(), ['b', 'c']);
});

test('someone leaves during the vote: an answer they shared stays on it', () => {
  const { g, leave } = play(['a', 'b', 'c']);
  g.handleSubmit('a', { text: 'zorp' });
  g.handleSubmit('b', { text: 'zorp' });
  g.handleSubmit('c', { text: 'apple' });
  leave('a');
  assert.strictEqual(g.phase, 'dd-judge');
  g.handleSubmit('c', { judge: g.offChart[0].key, ok: false });
  assert.strictEqual(g.phase, 'dd-reveal');
  assert.strictEqual(rowOf(g, 'b').tier, null, 'voted down');
});

test('after a server restart the TV (still open) sees a new question number, not one it already judged', () => {
  const ask = (/** @type {any} */ Game) => {
    const { g } = play(['a', 'b'], Game);
    g.handleSubmit('a', { text: 'zorp' });
    g.handleSubmit('b', { text: 'apple' });
    return g.hostView().askJudge.id;
  };
  const first = ask(DeepEnd);
  const file = require.resolve('../../games/deepend');
  const saved = require.cache[file];
  delete require.cache[file];
  const t0 = Date.now();
  while (Date.now() - t0 < 5) { /* a restart takes longer than this */ }
  try { assert.ok(ask(require('../../games/deepend')) > first, 'a restart does not reuse numbers'); } finally { require.cache[file] = saved; }
});

test('the reveal on a phone is about its owner, also when a newcomer takes the nickname of someone who left', () => {
  const { g, room, leave } = play(['a', 'b', 'c']);
  g.handleSubmit('a', { text: 'durian' }); g.handleSubmit('b', { text: 'apple' }); g.handleSubmit('c', { text: 'mango' });
  leave('a');
  room.players.set('a2', { id: 'a2', nickname: 'A', score: 0, connected: true });
  assert.strictEqual(g.playerOnly('a2').you.row, null, "not the other A's dive");
  assert.strictEqual(g.playerOnly('b').you.row.text, 'apple');
});

test('the phone says what a 🤯 is really worth: 25 × the stakes, as the server pays', () => {
  /** @type {Record<string, any>} */
  const games = {};
  const Rumpus = { esc: (/** @type {unknown} */ s) => String(s), register: (/** @type {string} */ id, /** @type {any} */ r) => { games[id] = r; }, scoredList: () => '', av: () => '', signed: String, clock: { add() {} } };
  const window = { Rumpus, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8'), { window, Rumpus, document: { addEventListener() {}, getElementsByClassName: () => [] }, console, setTimeout, clearTimeout });
  for (const [round, worth] of [[1, 25], [4, 50], [6, 75]]) {
    const { g, room } = play(['a', 'b']);
    g.round = round;
    g.handleSubmit('a', { text: 'mango' }); g.handleSubmit('b', { text: 'apple' });
    const html = games.deepend.player({ phase: g.phase, ...g.playerView('a') });
    assert.match(html, new RegExp(`gives them \\+${worth}<`), `category ${round}`);
    const before = room.players.get('b').score;
    g.handleSubmit('a', { wow: 'b' });
    assert.strictEqual(room.players.get('b').score - before, worth);
  }
});

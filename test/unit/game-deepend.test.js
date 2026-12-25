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

/** The real phone renderer on a fake page: tap(i) presses the i-th button on screen, answer(ok) is the TV's next reply. */
function phone(/** @type {any} */ g, /** @type {string} */ id) {
  /** @type {Record<string, any>} */ const games = {};
  const Rumpus = { esc: (/** @type {unknown} */ s) => String(s).replace(/"/g, '&quot;'), register: (/** @type {string} */ k, /** @type {any} */ r) => { games[k] = r; }, scoredList: () => '', av: () => '', signed: String, haptic() {},
    hit: (/** @type {any} */ t) => t, clock: { add() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8'), { window: { Rumpus, addEventListener() {} }, Rumpus, document: { addEventListener() {}, getElementsByClassName: () => [] }, console, setTimeout, clearTimeout });
  const html = () => String(games.deepend.player({ phase: g.phase, ...g.playerView(id) }));
  const buttons = () => [...html().matchAll(/<button([^>]*)>([^<]*)/g)].map((m) => ({ label: m[2], pressed: / aria-pressed="true"/.test(m[1]), disabled: / disabled/.test(m[1]), send: (/data-send="([^"]*)"/.exec(m[1]) || ['', ''])[1].replace(/&quot;/g, '"') }));
  /** @type {any} */ let onClick = null;
  /** @type {{ payload: any, reply: (ok: boolean) => void }[]} */ const sent = [];
  html();
  assert.ok(games.deepend.bind, 'the phone handles these taps itself: the shared handler locks every button until the TV answers');
  games.deepend.bind({ addEventListener: (/** @type {string} */ _, /** @type {any} */ f) => { onClick = f; }, removeEventListener() {} },
    { rerender: html, onCleanup() {}, send: (/** @type {any} */ payload, /** @type {any} */ reply) => sent.push({ payload: JSON.parse(JSON.stringify(payload)), reply }) });
  const tap = (/** @type {number} */ i) => { const b = buttons()[i]; onClick({ target: { disabled: b.disabled, dataset: { send: b.send } }, stopPropagation() {} }); };
  return { html, buttons, sent, tap };
}

/** c's phone, with three off-chart answers to judge (two votes each). */
function vote() {
  const { g } = play(['a', 'b', 'c', 'd']);
  for (const [id, text] of [['a', 'zorp'], ['b', 'florp'], ['d', 'blarg'], ['c', 'apple']]) g.handleSubmit(id, { text });
  assert.strictEqual(g.phase, 'dd-judge');
  return { g, ph: phone(g, 'c') };
}

test('phone: quick votes on several answers all go, without waiting for the TV to answer each one', () => {
  const { ph } = vote();
  ph.tap(0); ph.tap(3); ph.tap(4);
  assert.deepStrictEqual(ph.buttons().map((b) => b.pressed), [true, false, false, true, true, false], 'each shows at once');
  assert.match(ph.html(), /Your votes are in/);
  assert.strictEqual(ph.sent.length, 1, 'one after the other: a second send would call off one waiting for the link');
  ph.sent[0].reply(true); ph.sent[1].reply(true); ph.sent[2].reply(true);
  assert.deepStrictEqual(ph.sent.map((x) => [x.payload.judge, x.payload.ok]), [['zorp', true], ['florp', false], ['blarg', true]]);
  ph.tap(1); ph.tap(0); // changed their mind, twice
  ph.sent[3].reply(false); // (an older tap failing doesn't undo the newer one)
  assert.deepStrictEqual(ph.buttons().slice(0, 2).map((b) => b.pressed), [true, false]);
  ph.sent[4].reply(false);
  assert.deepStrictEqual(ph.buttons().slice(0, 2).map((b) => b.pressed), [false, false], 'it never reached the TV: not shown as voted');
});

test('phone: the TV judge\'s verdict moves nothing: a settled answer keeps its place, its buttons off', () => {
  const { g, ph } = vote();
  const before = ph.buttons(), lines = ph.html().split('<p').length;
  assert.ok(g.onJudge({ id: g.askId, scores: { zorp: 1, florp: 0 } }));
  assert.deepStrictEqual(ph.buttons().map((b) => b.send), before.map((b) => b.send), 'the same buttons in the same places');
  assert.deepStrictEqual(ph.buttons().map((b) => b.disabled), [true, true, false, false, false, false]);
  assert.strictEqual(ph.html().split('<p').length, lines, 'the hint has its line from the start');
  assert.match(ph.html(), /fits: it counts/);
});

test('phone: quick 🤯 on several answers all go', () => {
  const { g } = vote();
  g.reveal();
  const ph = phone(g, 'c');
  ph.tap(0); ph.tap(1); ph.tap(2);
  assert.ok(ph.buttons().every((b) => b.disabled), 'one each');
  ph.sent[0].reply(true); ph.sent[1].reply(false); ph.sent[2].reply(true);
  assert.strictEqual(new Set(ph.sent.map((x) => x.payload.wow)).size, 3);
  assert.deepStrictEqual(ph.buttons().map((b) => b.disabled), [true, false, true], 'the one that didn\'t go can be tapped again');
});

test('phone: the vote you gave looks chosen', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../public/style.css'), 'utf8');
  assert.match(css, /\.dd-vote \.vote-btn\[aria-pressed="true"\] \{[^}]*background/);
});

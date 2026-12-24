// Campfire Consensus in depth: leavers, ties, even rooms, empty rounds, predictions, and what the TV and
// phones print. Played in-process on the real game class; the screens are the real public/games.js.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-majority-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Majority = require('../../games/majority');

/** Play `fn` with a started game of `n` players (p0…, nicknames N0…); its timers never outlive the test.
 * @param {number} n @param {(g: any) => void} fn */
function play(n, fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 6, spicy: false },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Majority(room, () => {});
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const say = (/** @type {string[]} */ texts) => texts.forEach((text, i) => assert.notStrictEqual(game.handleSubmit('p' + i, { text }), false));
  const bet = (/** @type {number[]} */ bets) => bets.forEach((b, i) => assert.notStrictEqual(game.handleSubmit('p' + i, { bet: b }), false));
  /** Each player's herd call, by answer. */
  const herd = (/** @type {string[][]} */ calls) => calls.forEach((c, i) => game.handleSubmit('p' + i, { herd: c.map((a) => game.groups.findIndex((/** @type {any} */ g) => g.label === a)) }));
  const scores = () => [...room.players.values()].map((p) => p.score);
  try { game.start(); fn({ game, room, leave, say, bet, herd, scores }); } finally { game.destroy(); }
}

/** @type {{ host: (s: any) => string, player: (s: any) => string, bind: (root: any, api: any) => void }} the real screens */
const screens = (() => {
  /** @type {Record<string, any>} */ const games = {};
  const Rumpus = { esc: String, av: () => '', signed: (/** @type {number} */ n) => '+' + n, clock: { add() {} }, hit: (/** @type {any} */ el) => el, haptic() {},
    scoredList: (/** @type {any[]} */ l) => l.map((x) => x.nickname).join(), register: (/** @type {string} */ id, /** @type {any} */ g) => { games[id] = g; } };
  const src = fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8');
  vm.runInNewContext(src, { window: { Rumpus, addEventListener() {} }, document: { addEventListener() {}, getElementsByClassName: () => [] }, console, setInterval, clearInterval });
  return games.majority;
})();
const tv = (/** @type {any} */ game) => screens.host({ phase: game.phase, gameState: game.hostGameState() });
const phone = (/** @type {any} */ game, /** @type {string} */ id) => screens.player({ phase: game.phase, ...game.playerView(id) });

test('a leaver\'s answer and bet leave the counts ("3 / 2 answers in")', () => play(3, ({ game, leave }) => {
  game.handleSubmit('p0', { text: 'moose' });
  game.handleSubmit('p0', { bet: 0 });
  leave('p0');
  const v = game.hostGameState();
  assert.deepStrictEqual([v.submittedCount, v.betCount, v.totalPlayers], [0, 0, 2]);
}));

test('leaving while answering: no herd call over an answer nobody here gave', () => play(3, ({ game, leave, say, bet, scores }) => {
  say(['moose', 'moose', 'goose']);
  bet([1, 1]);
  leave('p2');
  assert.strictEqual(game.phase, 'mr-reveal', 'the two left agree: nothing to judge');
  assert.deepStrictEqual(game.result.groups.map((/** @type {any} */ g) => [g.label, g.count]), [['moose', 2]]);
  assert.deepStrictEqual(scores(), [350, 350]);
}));

test('leaving during the herd call: their vote, bet and answer go, the other cards keep their numbers', () => play(4, ({ game, leave, say, bet, herd, scores }) => {
  say(['ant', 'bee', 'bug', 'cow']);
  bet([0, 1, 1, 3]);
  assert.strictEqual(game.phase, 'mr-herd');
  const before = game.playerView('p1').gameState.answers;
  herd([['ant']]);
  leave('p0'); // had the first card, a vote in, and a bet on "nobody" (which paid "(left)" +50)
  assert.deepStrictEqual(game.playerView('p1').gameState.answers, before, 'a half-made call on a phone still means the same cards');
  assert.deepStrictEqual([game.hostGameState().judgedCount, game.hostGameState().totalPlayers], [0, 3]);
  for (const id of ['p1', 'p2', 'p3']) game.handleSubmit(id, { herd: [1, 2] });
  assert.strictEqual(game.phase, 'mr-reveal');
  assert.deepStrictEqual(game.result.groups.map((/** @type {any} */ g) => [g.label, g.count]), [['bee = bug', 2], ['cow', 1]], 'no "ant ×0" row');
  assert.ok(!JSON.stringify(game.result).includes('(left)'), JSON.stringify(game.result));
  assert.deepStrictEqual(scores(), [350, 350, 0]);
}));

test('a herd that still includes a leaver\'s answer drops it, and can be the leaver\'s answer alone', () => play(4, ({ game, leave, say, bet, scores }) => {
  say(['ant', 'bee', 'bug', 'cow']);
  bet([0, 0, 0, 0]);
  leave('p0');
  for (const id of ['p1', 'p2', 'p3']) game.handleSubmit(id, { herd: [0] });
  assert.deepStrictEqual(game.result.groups.map((/** @type {any} */ g) => [g.label, g.count, g.herd]), [['bee', 1, false], ['bug', 1, false], ['cow', 1, false]]);
  assert.deepStrictEqual(scores(), [50, 50, 50], 'all alone, as each of them called');
}));

test('the last voter everyone waits for leaves: the round is scored', () => play(4, ({ game, leave, say, bet, herd }) => {
  say(['ant', 'bee', 'bug', 'cow']);
  bet([0, 0, 0, 0]);
  herd([['ant'], ['bee'], ['bug']]);
  assert.strictEqual(game.phase, 'mr-herd');
  leave('p3');
  assert.strictEqual(game.phase, 'mr-reveal');
}));

test('even rooms: 2–2 merges nothing, 3–1 merges; tied biggest herds all get the bonus', () => {
  play(4, ({ game, say, bet, herd, scores }) => {
    say(['cat', 'kitty', 'dog', 'puppy']); bet([1, 1, 1, 0]);
    herd([['cat', 'kitty'], ['cat', 'kitty'], ['dog', 'puppy'], ['dog', 'puppy']]);
    assert.deepStrictEqual(game.result.groups.map((/** @type {any} */ g) => g.count), [1, 1, 1, 1]);
    assert.deepStrictEqual(scores(), [0, 0, 0, 50], 'only the "nobody" call was right');
  });
  play(4, ({ say, bet, herd, scores }) => {
    say(['cat', 'kitty', 'dog', 'puppy']); bet([1, 1, 1, 0]);
    herd([['cat', 'kitty'], ['cat', 'kitty'], ['cat', 'kitty'], ['dog']]);
    assert.deepStrictEqual(scores(), [350, 350, 0, 50]);
  });
  play(4, ({ game, say, bet, herd, scores }) => {
    say(['cat', 'cat', 'dog', 'dogs']); bet([1, 0, 2, 1]);
    herd([['cat'], ['cat'], ['dog'], ['dog']]);
    assert.deepStrictEqual(game.result.groups.map((/** @type {any} */ g) => [g.count, g.top]), [[2, true], [2, true]]);
    assert.deepStrictEqual(scores(), [350, 200, 200, 350]);
  });
});

test('one answer, one bet and one herd call each; junk is turned down', () => play(3, ({ game, say }) => {
  assert.strictEqual(game.handleSubmit('p0', { bet: 1 }), false, 'no bet before an answer');
  say(['ant', 'bee', 'cow']);
  game.handleSubmit('p0', { text: 'changed' });
  assert.strictEqual(game.answers.get('p0'), 'ant');
  for (const b of [-1, 3, 1.5, '1', null, true]) assert.strictEqual(game.handleSubmit('p0', { bet: b }), false, `bet ${b}`);
  game.handleSubmit('p0', { bet: 2 }); game.handleSubmit('p0', { bet: 0 });
  assert.strictEqual(game.bets.get('p0'), 2);
  game.reveal();
  for (const h of [[], [9], [-1], ['0'], 'x', null]) assert.strictEqual(game.handleSubmit('p0', { herd: h }), false);
  game.handleSubmit('p0', { herd: [1, 1, 1] }); game.handleSubmit('p0', { herd: [0] });
  assert.deepStrictEqual(game.herdVotes.get('p0'), [1]);
}));

test('nobody answers: nobody scores, the TV says so instead of an empty list, phones don\'t say "All alone"', () => play(3, ({ game, scores }) => {
  game.skip();
  assert.strictEqual(game.phase, 'mr-reveal');
  assert.deepStrictEqual(scores(), [0, 0, 0]);
  assert.match(tv(game), /No answers/);
  assert.match(phone(game, 'p0'), /No answer ⏱/);
  assert.doesNotMatch(phone(game, 'p0'), /All alone/);
}));

test('the bet screen offers what a right call really pays (×1, ×2, ×3)', () => play(3, ({ game }) => {
  for (const [round, exact, nobody] of [[1, 150, 50], [4, 300, 100], [6, 450, 150]]) {
    game.round = round - 1;
    game.nextRound();
    game.handleSubmit('p0', { text: 'ant' });
    const html = phone(game, 'p0');
    assert.ok(html.includes(`+${exact} `) && html.includes(`+${nobody})`), `round ${round}: ${html}`);
    const before = game.room.players.get('p0').score;
    game.handleSubmit('p0', { bet: 0 });
    game.reveal();
    assert.strictEqual(game.room.players.get('p0').score - before, nobody);
  }
}));

// ---- "the buttons to select the matching words don't work" (Dec 24)

test('the clock runs out before "Lock in": the matching words already tapped still count', () => play(4, ({ game, say, bet, scores }) => {
  say(['couch', 'sofa', 'lamp', 'rug']); bet([1, 1, 0, 0]);
  const at = (/** @type {string} */ a) => game.groups.findIndex((/** @type {any} */ g) => g.label === a);
  const both = [at('couch'), at('sofa')];
  assert.strictEqual(game.handleSubmit('p0', { herd: both, draft: 20 }), true);
  game.handleSubmit('p0', { herd: [both[0]], draft: 10 }); // an older one, late
  game.handleSubmit('p1', { herd: both, draft: 5 });
  game.handleSubmit('p2', { herd: [at('lamp')], draft: 5 }); // never finished
  assert.deepStrictEqual([game.phase, game.herdVotes.size], ['mr-herd', 0], 'a tap is not a locked call');
  assert.deepStrictEqual(game.playerView('p0').you.draft, both, 'a reloaded phone gets its taps back');
  assert.deepStrictEqual(game.playerView('p1').you.herdVoted, false);
  game.skip();
  assert.deepStrictEqual(game.result.groups[0].count, 2);
  assert.deepStrictEqual(scores(), [350, 350, 50, 50]);
  assert.match(phone(game, 'p0'), /The room matched: couch = sofa/);
}));

test('"None of them match" is a call of its own; a locked call beats the taps before it; a leaver\'s taps go', () => {
  play(4, ({ game, say, bet }) => {
    say(['ant', 'bee', 'cow', 'dog']); bet([0, 0, 0, 0]);
    game.handleSubmit('p0', { herd: [0, 1], draft: 1 });
    for (const id of ['p0', 'p1', 'p2']) assert.notStrictEqual(game.handleSubmit(id, { none: true }), false);
    assert.strictEqual(game.phase, 'mr-herd');
    game.handleSubmit('p3', { herd: [0, 1] });
    assert.strictEqual(game.phase, 'mr-reveal');
    assert.deepStrictEqual(game.result.groups.map((/** @type {any} */ g) => g.count), [1, 1, 1, 1]);
    assert.match(phone(game, 'p0'), /didn't agree on a match/);
  });
  play(4, ({ game, say, bet, leave }) => {
    say(['ant', 'bee', 'cow', 'dog']); bet([0, 0, 0, 0]);
    game.handleSubmit('p0', { herd: [1, 2], draft: 1 });
    leave('p0');
    game.skip();
    assert.strictEqual(game.result.matched, null);
  });
});

/** The herd call's buttons, just enough of a page to press them. @param {any} state */
function herdPage(state) {
  const el = (/** @type {Record<string, string>} */ dataset) => {
    /** @type {Set<string>} */ const cls = new Set();
    /** @type {Record<string, string>} */ const attrs = {};
    return { dataset, attrs, disabled: false, textContent: '', setAttribute: (/** @type {string} */ k, /** @type {string} */ v) => { attrs[k] = v; },
      classList: { contains: (/** @type {string} */ c) => cls.has(c), toggle: (/** @type {string} */ c, /** @type {boolean} */ on) => { if (on) cls.add(c); else cls.delete(c); } } };
  };
  const opts = state.gameState.answers.map((/** @type {string} */ _, /** @type {number} */ i) => el({ herd: String(i) }));
  const lock = el({});
  /** @type {((e: any) => void)[]} */ let on = [];
  /** @type {(() => void)[]} */ const cleanups = [];
  /** @type {any[]} */ const sent = [];
  const root = {
    querySelector: (/** @type {string} */ q) => (q === '.herd-lock' || lock.classList.contains('sent') ? lock : null),
    querySelectorAll: () => opts,
    addEventListener: (/** @type {string} */ _, /** @type {any} */ fn) => on.push(fn),
    removeEventListener: (/** @type {string} */ _, /** @type {any} */ fn) => { on = on.filter((x) => x !== fn); },
  };
  screens.bind(root, { state, send: () => {}, sendFast: (/** @type {any} */ p) => sent.push(p), onCleanup: (/** @type {() => void} */ fn) => cleanups.push(fn) });
  return { lock, sent, tap: (/** @type {number} */ i) => on.forEach((fn) => fn({ target: opts[i] })), on: () => opts.map((/** @type {any} */ o) => o.classList.contains('on')), close: () => cleanups.forEach((fn) => fn()) };
}

test('the herd call\'s buttons: on, off, what Lock in says and sends, and a redraw or reload keeps the taps', () => {
  const state = (/** @type {number[]} */ draft, round = 1) => ({ code: 'TEST', phase: 'mr-herd', gameState: { round, prompt: 'q', answers: ['a', 'b', 'c'] }, you: { mine: 0, draft } });
  /** @type {ReturnType<typeof herdPage>[]} */ const pages = [];
  const open = (/** @type {any} */ s) => { const p = herdPage(s); pages.push(p); return p; };
  try {
    const p = open(state([]));
    assert.deepStrictEqual([p.lock.disabled, p.lock.dataset.send, p.lock.textContent], [false, '{"none":true}', 'None of them match']);
    p.tap(0);
    assert.deepStrictEqual([p.lock.disabled, p.lock.textContent], [true, 'Now tap what matches it']);
    p.tap(2);
    assert.deepStrictEqual([p.lock.disabled, p.lock.dataset.send], [false, '{"herd":[0,2]}']);
    p.tap(0); p.tap(1);
    assert.deepStrictEqual(p.on(), [false, true, true]);
    assert.deepStrictEqual([...p.sent[p.sent.length - 1].herd], [2, 1], 'the TV hears every tap');
    p.lock.classList.toggle('sent', true);
    p.tap(0);
    assert.deepStrictEqual(p.on(), [false, true, true], 'on its way: no more changes');
    p.close();
    const again = open(state([0])); // drawn again: this phone knows better than the TV's older copy
    assert.deepStrictEqual(again.on(), [false, true, true]);
    assert.strictEqual(again.lock.dataset.send, '{"herd":[2,1]}');
    assert.deepStrictEqual(open(state([0, 1], 2)).on(), [true, true, false], 'a page that just loaded takes the TV\'s copy');
    assert.deepStrictEqual(open(state([], 3)).on(), [false, false, false], 'a new round starts clean');
  } finally { pages.forEach((x) => x.close()); }
});

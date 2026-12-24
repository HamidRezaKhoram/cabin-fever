// Message in a Bottle, in depth: trips, leavers, blanks and what each phone is told (real game class,
// fake room, no sockets), and the phone renderer's own state between trips and games.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-bottle-'));
const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const Bottle = require('../../games/telephone');

const IMG = 'data:image/png;base64,QUJD';

function mk(n = 4, trips = 1) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { spicy: true, perGame: { telephone: { rounds: trips } } },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Bottle(room, () => {});
  room.game = game;
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  return { game, room, leave };
}
async function withGame(/** @type {number} */ n, /** @type {number} */ trips, /** @type {(g: ReturnType<typeof mk>) => any} */ fn) {
  const g = mk(n, trips);
  try { g.game.start(); await fn(g); } finally { g.game.destroy(); }
}
/** Everyone here does this step. @param {any} game @param {string[]} [skip] */
function step(game, skip = []) {
  const draw = game.phase === 'tel-draw';
  for (const id of game.playerIds()) if (!skip.includes(id)) game.handleSubmit(id, draw ? { image: IMG } : { text: `${game.phase} by ${id}` });
}
/** From the reveal to the next trip (or game over), everyone voting. @param {any} game */
function finishTrip(game) {
  while (/^tel-(write|draw|describe)$/.test(game.phase)) step(game);
  while (game.phase === 'tel-reveal') game.advanceReveal();
  for (const id of game.playerIds()) {
    if (game.phase !== 'tel-vote') break;
    game.handleSubmit(id, { key: game.drawingList.find((/** @type {any} */ d) => d.by !== id).key });
  }
}

/** The phone's renderer for this game, with a drawing pad that records the key it was opened with. */
function phone() {
  /** @type {Record<string, any>} */ const games = {};
  /** @type {string[]} */ const padKeys = [];
  /** @type {any} */ let now = 0;
  /** @type {(() => void)[]} */ const ticks = [];
  /** @type {any} */ let live = null;
  const Rumpus = {
    esc: (/** @type {any} */ s) => String(s == null ? '' : s), av: () => '', scoredList: () => '', signed: String,
    register: (/** @type {string} */ id, /** @type {any} */ r) => { games[id] = r; },
    drawPad: (/** @type {any} */ _el, /** @type {string} */ key) => { padKeys.push(key); return { isEmpty: () => false, toDataURL: () => IMG }; },
    answerText: require('../../public/answer-text.js'), time: { now: () => now }, clock: { add() {}, on() {} }, getState: () => live, haptic() {},
  };
  const ctx = vm.createContext({ window: { Rumpus }, document: { addEventListener() {}, getElementsByClassName: () => [] }, console, confirm: () => true,
    setInterval: (/** @type {() => void} */ fn) => { ticks.push(fn); return ticks.length; }, clearInterval() {}, setTimeout() {}, clearTimeout() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8'), ctx);
  /** Show a screen: bind it. Returns what it sends when time runs out. @param {any} state @param {string} [typed] */
  const show = (state, typed = '') => {
    live = state;
    ticks.length = 0;
    const el = { addEventListener() {} };
    const draw = state.phase === 'tel-draw';
    const root = { addEventListener() {}, querySelectorAll: () => [],
      querySelector: (/** @type {string} */ sel) => (draw && (sel === '#pad' || sel === '#draw-done') ? el : !draw && sel === '.text-form input' ? { value: typed, form: el } : null) };
    /** @type {any[]} */ const sent = [];
    games.telephone.bind(root, { state, send: (/** @type {any} */ p) => sent.push(p), onCleanup() {} });
    return { timeUp() { now = state.gameState.endsAt; for (const f of ticks) f(); return JSON.parse(JSON.stringify(sent)); } };
  };
  return { show, padKeys, html: (/** @type {any} */ s) => String(games.telephone.player(s)) };
}
const screen = (/** @type {any} */ game, /** @type {string} */ id) => ({ phase: game.phase, ...game.playerView(id) });

test('Bottle phone: every drawing gets its own page — trip 2 and the next game never open on an old drawing', async () => {
  const ph = phone();
  for (let g = 0; g < 2; g++) {
    await withGame(3, 2, ({ game }) => {
      for (let trip = 1; trip <= 2; trip++) {
        assert.strictEqual(game.trip, trip);
        step(game);
        assert.strictEqual(game.phase, 'tel-draw');
        ph.show(screen(game, 'p0'));
        ph.show(screen(game, 'p0')); // the same screen rebuilt: the same page, strokes and all
        finishTrip(game);
      }
      assert.strictEqual(game.phase, 'gameover');
    });
  }
  assert.strictEqual(ph.padKeys.length, 8);
  assert.ok(ph.padKeys.every((k, i) => i % 2 === 0 || k === ph.padKeys[i - 1]), 'a rebuilt screen keeps its drawing');
  assert.strictEqual(new Set(ph.padKeys).size, 4, `one page per drawing step: ${ph.padKeys.join(', ')}`);
});

test('Bottle phone: "Passed it on" never shows what was sent in an earlier trip', async () => {
  const ph = phone();
  await withGame(3, 2, ({ game }) => {
    ph.show(screen(game, 'p0'), 'my old phrase').timeUp();
    assert.match(ph.html({ phase: game.phase, ...(() => { game.handleSubmit('p0', { text: 'my old phrase' }); return game.playerView('p0'); })() }), /my old phrase/);
    finishTrip(game);
    game.handleSubmit('p0', { text: 'a fresh one' }); // (the "Use this idea" button: the phone keeps no copy)
    assert.doesNotMatch(ph.html(screen(game, 'p0')), /my old phrase/);
  });
});

test('Bottle: a phone waking on an old screen cannot send its draft into another step', async () => {
  await withGame(4, 2, ({ game }) => {
    const ph = phone();
    const asleep = ph.show(screen(game, 'p0'), 'half a phrase');
    step(game, ['p0']); game.finishStep(); // write: p0 slept through it
    step(game); // draw
    assert.strictEqual(game.phase, 'tel-describe');
    const late = asleep.timeUp()[0];
    assert.strictEqual(late.text, 'half a phrase');
    assert.strictEqual(game.handleSubmit('p0', late), false, 'turned down: it was written for another step');
    assert.strictEqual(game.done.has('p0'), false);
    const now = ph.show(screen(game, 'p0'), 'a real guess').timeUp()[0];
    game.handleSubmit('p0', now);
    assert.strictEqual(game.done.has('p0'), true, 'the draft of the step on screen is taken');
    step(game);
    assert.strictEqual(game.phase, 'tel-draw');
    const page = ph.show(screen(game, 'p0')).timeUp()[0];
    finishTrip(game); step(game);
    assert.strictEqual(game.phase, 'tel-draw');
    assert.strictEqual(game.handleSubmit('p0', page), false, 'nor a drawing from the trip before');
  });
});

test('Bottle phone: the same step of another trip is a new screen (rebuilt, not patched)', async () => {
  // play.js rebuilds a screen when a control's attributes change (controlsOf): the pad / answer box carry the page id.
  await withGame(3, 2, ({ game }) => {
    const ph = phone();
    /** @type {Record<string, string[]>} */ const ids = {};
    for (let trip = 0; trip < 2; trip++) {
      for (let k = 0; k < 3; k++) {
        const m = /<(?:div id="pad"|form)[^>]* data-key="([^"]+)"/.exec(ph.html(screen(game, 'p0')));
        assert.ok(m, `${game.phase} names its page`);
        (ids[game.phase] = ids[game.phase] || []).push(m[1]);
        step(game);
      }
      finishTrip(game);
    }
    for (const [phase, two] of Object.entries(ids)) assert.notStrictEqual(two[0], two[1], phase);
  });
});

test('Bottle: after a missed guess the next one draws the chain\'s last real phrase, not "(no guess)"', async () => {
  await withGame(4, 1, ({ game }) => {
    step(game); step(game);
    assert.strictEqual(game.phase, 'tel-describe');
    step(game, ['p1']); game.finishStep(); // p1 never answers
    assert.strictEqual(game.phase, 'tel-draw');
    const missed = game.chains.find((/** @type {any} */ c) => c.entries[2].by === 'p1');
    const drawer = game.order.find((/** @type {string} */ id) => game.chains[game.chainFor(id)] === missed);
    assert.strictEqual(game.playerView(drawer).gameState.prev.content, missed.entries[0].content);
    for (const id of game.order) if (id !== drawer) assert.match(game.playerView(id).gameState.prev.content, /^tel describe by /);
    step(game);
    assert.strictEqual(game.hostGameState().chain.entries.length, 4);
  });
  // Nobody wrote anything at all: the chain's idea is still a real phrase to draw.
  await withGame(4, 1, ({ game }) => {
    game.finishStep(); game.finishStep(); game.finishStep();
    assert.strictEqual(game.phase, 'tel-draw');
    for (const id of game.order) assert.strictEqual(game.playerView(id).gameState.prev.content, game.chains[game.chainFor(id)].entries[0].content);
  });
});

test('Bottle TV: the counters only count people who are here and can answer', async () => {
  await withGame(5, 1, ({ game, leave }) => {
    game.handleSubmit('p0', { text: 'one' });
    game.handleSubmit('p1', { text: 'two' });
    leave('p0');
    const s = game.hostGameState();
    assert.deepStrictEqual([s.submittedCount, s.totalPlayers, s.waitingOn.length], [1, 4, 3]);
  });
  await withGame(4, 1, ({ game, leave }) => {
    // One player drew the only two doodles: they have nothing to vote for.
    game.chains.forEach((/** @type {any} */ c, /** @type {number} */ i) => { c.entries = [{ type: 'text', by: 'p' + i, content: 't' }, { type: 'drawing', by: 'p0', content: i < 2 ? IMG : null }]; });
    game.beginVote();
    assert.strictEqual(game.hostGameState().totalPlayers, 3, 'three can vote');
    game.handleSubmit('p1', { key: game.drawingList[0].key });
    leave('p1');
    assert.deepStrictEqual([game.hostGameState().votedCount, game.hostGameState().totalPlayers], [0, 2]);
  });
  await withGame(4, 1, ({ game, leave }) => {
    while (game.phase !== 'tel-reveal') step(game);
    game.openFavs();
    const pick = (/** @type {string} */ id) => game.handleSubmit(id, { fav: game.chains[0].entries.findIndex((/** @type {any} */ e) => e.by !== id) });
    pick('p0');
    leave('p0');
    assert.deepStrictEqual([game.hostGameState().favCount, game.hostGameState().favNeeded], [0, 3]);
  });
});

test('Bottle: 3 to 12 players, 3 trips, someone leaving in each: every chain is whole and nobody works on their own last step', async () => {
  for (let n = 3; n <= 12; n++) {
    await withGame(n, 3, ({ game, leave }) => {
      for (let trip = 1; trip <= 3 && game.phase !== 'gameover'; trip++) {
        let k = 0;
        while (/^tel-(write|draw|describe)$/.test(game.phase)) {
          assert.strictEqual(new Set(game.order.map((/** @type {string} */ id) => game.chainFor(id))).size, game.order.length, 'one bottle each');
          if (k++ === 1 && game.playerIds().length > 2) leave(game.playerIds()[0]);
          step(game);
          if (/^tel-(draw|describe)$/.test(game.phase) && game.done.size) game.finishStep();
        }
        for (const c of game.chains) {
          assert.strictEqual(c.entries.length, game.steps);
          assert.strictEqual(new Set(c.entries.map((/** @type {any} */ e) => e.by)).size, game.steps, 'a different person at every step');
          c.entries.forEach((/** @type {any} */ e, /** @type {number} */ i) => assert.strictEqual(e.type, i % 2 ? 'drawing' : 'text'));
        }
        finishTrip(game);
      }
      assert.strictEqual(game.phase, 'gameover', `${n} players`);
    });
  }
});

test('Bottle phone: after "Draw something first" the doodle button says "Float it" again once they draw', () => {
  /** @type {Record<string, any>} */ const games = {};
  let empty = true;
  const Rumpus = { esc: String, av: () => '', scoredList: () => '', signed: String, haptic() {}, clock: { add() {}, on() {} }, register: (/** @type {string} */ id, /** @type {any} */ r) => { games[id] = r; },
    drawPad: () => ({ isEmpty: () => empty, toDataURL: () => IMG, clear() {} }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8'), { window: { Rumpus }, document: { addEventListener() {}, getElementsByClassName: () => [] }, console, setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {} });
  const el = () => ({ textContent: 'Float it', disabled: false, /** @type {Record<string, any>} */ on: {}, addEventListener(/** @type {string} */ t, /** @type {any} */ f) { this.on[t] = f; } });
  const pad = el(), btn = el();
  games.telephone.bind({ querySelector: (/** @type {string} */ s) => (s === '#scribble-pad' ? pad : s === '#scribble-send' ? btn : null) }, { state: { gameState: {} }, send() {}, onCleanup() {} });
  btn.on.click();
  assert.match(btn.textContent, /Draw something first/);
  empty = false;
  if (pad.on.pointerdown) pad.on.pointerdown();
  assert.strictEqual(btn.textContent, 'Float it');
});

test('Bottle phone: the emoji bar leaves while drawing (it covered the colours and brushes on a small phone)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../public/style.css'), 'utf8');
  assert.match(css, /body\.play:has\(#pad\) \.react-bar \{ visibility: hidden; \}/);
});

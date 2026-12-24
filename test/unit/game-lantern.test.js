// Lantern Lake, checked in depth (Dec 2026): the phone's steering pad and tilt (public/games.js run in
// a small fake page), the lake's edges, points for sleeping phones, leavers and the French text.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const Lantern = require('../../games/lantern');

const PUBLIC = path.join(__dirname, '../../public');
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');

/** `n` players on scene `scene`, playing (ticks are called by hand). @param {string} scene @param {number} n @param {number} [seed] */
function lake(scene, n, seed) {
  const ids = Array.from({ length: n }, (_, i) => 'p' + i);
  const room = { players: new Map(ids.map((id) => [id, { id, nickname: 'N' + id, score: 0, connected: true }])), settings: {} };
  const g = new Lantern(/** @type {any} */ (room), () => {});
  if (seed) g.rng = require('../../games/rng').makeRng(seed);
  g.scenes = [/** @type {any} */ (scene)];
  g.nextRound();
  g.clearTimer();
  g.phase = 'll-play';
  return { g, room, ids };
}

/** Lantern Lake's phone screen: games.js in a fake page. */
function phone({ angle = 0, permission = /** @type {string | null} */ (null) } = {}) {
  /** @type {Record<string, any>} */ const games = {};
  /** @type {any[]} */ const sent = [];
  let now = 1000000;
  const target = () => {
    /** @type {Record<string, ((e: any) => void)[]>} */ const on = {};
    return {
      addEventListener: (/** @type {string} */ k, /** @type {any} */ f) => { (on[k] = on[k] || []).push(f); },
      removeEventListener: (/** @type {string} */ k, /** @type {any} */ f) => { on[k] = (on[k] || []).filter((x) => x !== f); },
      fire: (/** @type {string} */ k, /** @type {any} */ e = {}) => Promise.all((on[k] || []).map((f) => f({ preventDefault() {}, ...e }))),
    };
  };
  const DeviceOrientationEvent = permission === null ? {} : { requestPermission: async () => permission };
  const stub = new Proxy(function () {}, { get: () => stub, apply: () => stub });
  const Rumpus = /** @type {any} */ ({
    esc: String, av: () => '', signed: String, scoredList: () => '', register: (/** @type {string} */ id, /** @type {any} */ g) => { games[id] = g; },
    clock: { add() {}, frame: () => 0 }, store: () => null, sfx: stub, avUrl: () => '',
  });
  const win = Object.assign(target(), { Rumpus, isSecureContext: true, DeviceOrientationEvent, setTimeout: () => 1 });
  class FakeDate extends Date { static now() { return now; } }
  vm.runInNewContext(read('games.js'), {
    window: win, Date: FakeDate, screen: { orientation: { angle } }, location: { hostname: 'x' }, console,
    document: { getElementsByClassName: () => [], querySelector: () => null, addEventListener() {}, body: { classList: { contains: () => false } } },
    fetch: () => Promise.reject(new Error('offline')), setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
  });
  /** A screen with the pad on it, bound like play.js does. */
  const screen = () => {
    const knob = { style: {} };
    /** @type {Set<number>} */ const captured = new Set();
    const pad = Object.assign(target(), {
      querySelector: () => knob, captured,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }),
      setPointerCapture: (/** @type {number} */ id) => { captured.add(id); }, hasPointerCapture: (/** @type {number} */ id) => captured.has(id),
    });
    const btn = Object.assign(target(), { textContent: '' });
    const hint = { textContent: '' };
    /** @type {(() => void)[]} */ const cleanups = [];
    now += 1000;
    games.lantern.bind({ querySelector: (/** @type {string} */ q) => (q === '.ll-pad' ? pad : q === '.hint' || q === '.ll-modes .hint' ? hint : btn) },
      { send: (/** @type {any} */ p) => sent.push(p), sendFast: (/** @type {any} */ p) => { sent.push(p); }, onCleanup: (/** @type {any} */ f) => cleanups.push(f) });
    return { pad, btn, hint, knob, leave: () => cleanups.forEach((f) => f()) };
  };
  const state = { phase: 'll-play', gameState: { sceneName: 'Moonbeam', world: [320, 180] }, you: { colour: 0, gained: 0 } };
  return { screen, sent, win, html: () => games.lantern.player(state), games, wait: (/** @type {number} */ ms) => { now += ms; }, last: () => Array.from(sent[sent.length - 1].tilt) };
}

test('phone: a finger still on the pad when a scene ends does not steer the next scene by itself', async () => {
  const p = phone();
  const one = p.screen();
  await one.pad.fire('pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
  assert.deepStrictEqual(p.last(), [1, 0]);
  one.leave(); // the result screen: the pad is gone, and with it the finger's pointerup
  const n = p.sent.length;
  const two = p.screen();
  assert.match(String(/** @type {any} */ (two.knob.style).transform), /translate\(0%, 0%\)/, 'the knob is back in the middle');
  // Another finger-less event must not send the old direction either.
  await two.pad.fire('pointerup', { pointerId: 9 });
  assert.ok(p.sent.length > n);
  assert.deepStrictEqual(p.last(), [0, 0]);
});

test('phone: a finger held down across scenes is caught by the new pad (lifting it anywhere stops the boat)', async () => {
  const p = phone();
  const pad = p.screen().pad;
  await pad.fire('pointermove', { pointerId: 3, pointerType: 'touch', buttons: 1, clientX: 200, clientY: 100 });
  assert.ok(pad.captured.has(3));
});

test('phone: tilt steers the way the screen leans, in all four orientations', async () => {
  // The phone's right edge goes down (gamma) or its top comes up (beta): where does that point on the screen?
  /** @type {[number, { beta?: number, gamma?: number }, number[]][]} */
  const cases = [[0, { gamma: 25 }, [1, 0]], [0, { beta: 25 }, [0, 1]], [90, { beta: 25 }, [1, 0]], [90, { gamma: 25 }, [0, -1]],
    [270, { beta: 25 }, [-1, 0]], [270, { gamma: 25 }, [0, 1]], [180, { gamma: 25 }, [-1, 0]], [180, { beta: 25 }, [0, -1]]];
  for (const [angle, lean, want] of cases) {
    const p = phone({ angle });
    const s = p.screen();
    await s.btn.fire('click');
    await p.win.fire('deviceorientation', { beta: 0, gamma: 0 });
    p.wait(500);
    await p.win.fire('deviceorientation', { beta: 0, gamma: 0, ...lean });
    assert.deepStrictEqual(p.last().map((v) => v + 0 || 0), want, `${angle}° ${JSON.stringify(lean)}`);
  }
});

test('phone: tilt turned down (iPhone) says so, and the pad still steers', async () => {
  const p = phone({ permission: 'denied' });
  const s = p.screen();
  await s.btn.fire('click');
  assert.match(s.hint.textContent, /tilt/i, 'the tap is answered');
  assert.ok(p.html().includes(s.hint.textContent), 'and the next update keeps the message');
  await s.pad.fire('pointerdown', { pointerId: 1, clientX: 100, clientY: 200 });
  assert.deepStrictEqual(p.last(), [0, 1]);
});

test('boats bumped at the shore stay on the lake, and never sit on the very same spot', () => {
  const { g, ids } = lake('moonbeam', 12);
  try {
    for (let t = 0; t < 300; t++) {
      for (const id of ids) g.handleSubmit(id, { tilt: [-1, -1] });
      g.tick();
      for (const [x, y] of g.frameData().boats.filter((b) => b !== null)) assert.ok(x >= 7 && y >= 7 && x <= 313 && y <= 173, `tick ${t}: a boat at ${x},${y}`);
    }
  } finally { g.destroy(); }
  const herd = lake('herd', 1).g;
  try {
    Object.assign(herd.ducks[0], { x: 5, y: 90 });
    Object.assign(herd.boats.get('p0') || {}, { x: 9, y: 90, vx: -4, vy: 0 });
    herd.tick();
    assert.ok(herd.frameData().ducks[0][0] >= 19, `a duckling pushed into the shore: ${herd.frameData().ducks[0]}`);
  } finally { herd.destroy(); }
  const a = { x: 7, y: 7, vx: 0, vy: 0 }, b = { x: 7, y: 7, vx: 0, vy: 0 };
  assert.ok(Lantern.collide(a, b, 7), 'exactly on top of each other is touching');
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 13.9, 'and they part');
});

test('Duckling Herding: following the phone\'s arrow brings ducklings home, however many boats there are', () => {
  const bot = require('../../games/bot-brain');
  // 12 fixed games each. Ducklings used to end up pinned to the shore, where no boat fits behind them:
  // 2 boats brought 8 home in all 12 games, 8 boats 20. Now 29 and 94.
  for (const [n, least] of [[2, 20], [8, 60]]) {
    let home = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const { g, room, ids } = lake('herd', n, seed);
      try {
        for (let t = 0; t < 1200; t++) { // 40 s, a new look at the arrow three times a second
          if (t % 10 === 0) for (const id of ids) { const d = bot.decide({ phase: 'll-play', ...g.playerView(id) }, () => g.rng.next()); if (d) g.handleSubmit(id, d.payload); }
          g.tick();
        }
        home += ids.reduce((sum, id) => sum + room.players.get(id).score, 0) / 40;
      } finally { g.destroy(); }
    }
    assert.ok(home >= least, `${n} boats: ${home} ducklings home in 12 games`);
  }
});

test('a duckling at the shore, even in a corner, always leaves room for a boat behind it', () => {
  const { g } = lake('herd', 1);
  try {
    for (let i = 0; i < 200; i++) {
      const d = g.duckAtShore();
      assert.ok(Math.min(d.x, 320 - d.x) >= 19 && Math.min(d.y, 180 - d.y) >= 19, `${d.x},${d.y}`);
    }
    Object.assign(g.ducks[0], { x: 1, y: 1 });
    g.tick();
    const you = g.playerOnly('p0').you;
    assert.ok(g.ducks[0].x >= 19 && g.ducks[0].y >= 19 && you.target);
  } finally { g.destroy(); }
});

test('the first scene\'s rule stays up after the title card (4 s); later scenes keep the short intro', () => {
  const { g } = lake('tag', 2);
  try {
    g.round = 0;
    g.nextRound();
    assert.ok(Number(g.endsAt) - Date.now() > 7000, 'first scene');
    g.nextRound();
    assert.ok(Number(g.endsAt) - Date.now() <= 4000, 'second scene');
  } finally { g.destroy(); }
});

test('Moonbeam: a sleeping phone\'s boat earns nothing while the moon passes over it', () => {
  const { g, room, ids } = lake('moonbeam', 2);
  try {
    room.players.get(ids[1]).connected = false;
    for (let t = 0; t < 60; t++) {
      g.handleSubmit('p0', { tilt: [0, 0] });
      g.tickNo++;
      g.tickMoon();
      Object.assign(g.boats.get('p0') || {}, { x: g.moon.x - 8, y: g.moon.y });
      Object.assign(g.boats.get('p1') || {}, { x: g.moon.x + 8, y: g.moon.y });
    }
    assert.ok(room.players.get('p0').score > 0, 'a boat held still in the moon scores');
    assert.strictEqual(room.players.get('p1').score, 0);
  } finally { g.destroy(); }
});

test('TV: a player who left is not listed as "(left) 0" under the lake; the others keep their colours', () => {
  const { g, room } = lake('tag', 3);
  try {
    const p = phone();
    const html = () => p.games.lantern.host({ phase: 'll-play', gameState: { ...g.hostGameState() } });
    const colour = (/** @type {string} */ h) => (/--c:(#\w+)">\s*Np2/.exec(h) || [])[1];
    const before = colour(html());
    room.players.delete('p1');
    g.onPlayerLeft('p1');
    assert.ok(before);
    assert.ok(!html().includes('(left)'));
    assert.strictEqual(colour(html()), before);
  } finally { g.destroy(); }
});

test('French: every scene name, rule and phone line of the game is translated', () => {
  const w = /** @type {any} */ ({ Rumpus: {} });
  vm.runInNewContext(read('i18n.js'), { window: w, MutationObserver: class { observe() {} disconnect() {} }, document: {} });
  const { tr } = w.Rumpus.i18n;
  const lines = ['⛵ Your boat ·', '💦 SPLASH! You fell off the pad — cheer the others on', '🔴 You\'re IT! Bump someone to pass it on',
    '📱 Use tilt instead', '📱 Tilt on — tap to re-centre', '📱 Use tilt (opens the secure link)', 'Your phone turned tilt down. Drag on the circle to steer.',
    'Scene 2 of 4', '🏮 The raft caught 1 lantern!', '🏮 The raft caught 12 lanterns!', '+40 points'];
  for (const scene of ['fireflies', 'moonbeam', 'raft', 'tag', 'sumo', 'herd']) {
    const { g } = lake(scene, 2);
    lines.push(g.sceneView().sceneName, g.sceneView().rule);
    g.destroy();
  }
  assert.deepStrictEqual(lines.filter((l) => !tr(l)), []);
});

test('the rules don\'t promise four scenes: the TV menu offers two to six', () => {
  const line = (/lantern: \['Tilt[^\n]*/.exec(read('host.js')) || [''])[0];
  assert.ok(line && !/\bfour\b/i.test(line), line);
});

test('phone: "You\'re IT" and "SPLASH" never move the pad (the patched screen got a new pad nobody listened to)', () => {
  const p = phone();
  const html = (/** @type {any} */ you) => String(p.games.lantern.player({ phase: 'll-play', gameState: { sceneName: 'Tag', world: [320, 180] }, you: { colour: 0, gained: 0, ...you } }));
  // Patches match nodes by position: what stands before and after the pad must be the same nodes every time.
  const nodes = (/** @type {string} */ h) => h.replace(/<p class="ll-status[^>]*>[^<]*<\/p>/, '<status>').replace(/>[^<]*[^<\s][^<]*</g, '>x<');
  const plain = nodes(html({}));
  assert.strictEqual(nodes(html({ it: true })), plain);
  assert.strictEqual(nodes(html({ out: true })), plain);
  assert.match(html({ it: true }), /ll-pad[\s\S]*IT! Bump/, 'said under the pad');
});

test('phone: a second finger lifting off the pad doesn\'t stop the boat', async () => {
  const p = phone(), s = p.screen();
  await s.pad.fire('pointerdown', { pointerId: 2, clientX: 100, clientY: 100 });
  p.wait(300);
  await s.pad.fire('pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
  p.wait(300);
  await s.pad.fire('pointerup', { pointerId: 2 });
  assert.deepStrictEqual(p.last(), [1, 0]);
  p.wait(300);
  await s.pad.fire('pointerup', { pointerId: 1 });
  assert.deepStrictEqual(p.last(), [0, 0]);
});

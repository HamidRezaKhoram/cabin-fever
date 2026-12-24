// Storm Watch bug hunt (Dec 2026): one check per bug, plus a sweep of whole games at every player
// count and length (sizes, win conditions, secrecy). Each bug check failed on the old code.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-storm-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Storm = require('../../games/storm');

/** A game with players p0, p1, … Timers are real: `withGame` destroys it after. */
function mk(/** @type {number} */ n, settings = {}) {
  const room = /** @type {any} */ ({ code: 'TEST', settings, players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Storm(room, () => {});
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const ids = (/** @type {string} */ side) => game.playerIds().filter((/** @type {string} */ id) => game.side(id) === side);
  return { game, room, leave, ids };
}
function withGame(/** @type {number} */ n, /** @type {any} */ settings, /** @type {(g: ReturnType<typeof mk>) => void} */ fn) {
  const g = mk(n, settings);
  try { fn(g); } finally { g.game.destroy(); }
}
/** Send this crew to work on a chore with this event, up to the card screen. */
function toCrew(/** @type {any} */ game, /** @type {string[]} */ crew, event = 'calm') {
  if (game.phase !== 'st-talk') game.nextChore();
  game.event = event;
  game.crew = crew;
  game.phase = 'st-vote';
  game.countVotes();
  game.toCrew();
}
const phone = (/** @type {any} */ game, /** @type {string} */ id) => game.playerView(id);
const flipAll = (/** @type {any} */ game) => { game.flipAt = Date.now() - 1; game.applyFate(); };

/** The Storm Watch renderer from public/games.js, without a browser. */
function renderer() {
  /** @type {Record<string, any>} */ const games = {};
  const Rumpus = { esc: (/** @type {any} */ x) => String(x), av: () => '', signed: String, scoredList: () => '', register: (/** @type {string} */ id, /** @type {any} */ g) => { games[id] = g; }, clock: { add() {}, frame: () => 0 }, sfx: {}, haptic() {} };
  const document = { getElementsByClassName: () => [], addEventListener() {}, body: { classList: { contains: () => false } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8'), { window: { Rumpus, addEventListener() {} }, document, console, setTimeout, setInterval, navigator: {}, location: { search: '' } });
  return games.storm;
}

test('phones learn nothing before the cards flip: the bonfire\'s card and the Snoop wait for the last one', () => withGame(6, {}, ({ game, ids }) => {
  game.start(); game.nextChore();
  const leader = game.leader(), snoop = [...game.roles].find(([, r]) => r === 'snoop')[0];
  const raccoon = ids('raccoon').find((/** @type {string} */ id) => id !== leader);
  const crew = [raccoon, ids('cottage').find((/** @type {string} */ id) => id !== leader && id !== snoop)];
  toCrew(game, crew, 'bonfire');
  for (const id of crew) game.handleSubmit(id, { card: 'sabotage' });
  assert.strictEqual(game.phase, 'st-reveal');
  assert.strictEqual(phone(game, leader).you.peek, null, 'the leader\'s bonfire card waits');
  assert.deepStrictEqual(phone(game, snoop).you.canSnoop, [], 'no snooping yet');
  game.handleSubmit(snoop, { snoop: raccoon });
  assert.ok(!game.used.has(snoop), 'a crafted early snoop is not taken');
  flipAll(game);
  assert.match(phone(game, leader).you.peek, /bonfire you saw N\d play (HELP|SABOTAGE)/);
  assert.strictEqual(phone(game, snoop).you.canSnoop.length, 2);
  game.handleSubmit(snoop, { snoop: raccoon });
  assert.match(phone(game, snoop).you.peek, /snooped: N\d played SABOTAGE/);
}));

test('the board points at the chore being revealed, and at none once the game is decided', () => withGame(5, {}, ({ game }) => {
  game.start();
  toCrew(game, game.playerIds().slice(0, 2));
  game.playChore();
  assert.strictEqual(game.hostView().choreIndex, 0, 'not the next chore');
  flipAll(game);
  game.passLeader();
  assert.strictEqual(game.hostView().choreIndex, 1);
  game.winner = 'cottage';
  game.toAccuse();
  assert.strictEqual(game.hostView().choreIndex, -1, 'no chore is up after the end');
}));

test('Second Wind: the TV says the storm holds off, not that it creeps closer', () => withGame(5, {}, ({ game }) => {
  const r = renderer();
  const reject = () => { game.phase = 'st-vote'; game.votes = new Map(game.playerIds().map((/** @type {string} */ id) => [id, false])); game.countVotes(); return r.host({ phase: game.phase, gameState: game.hostGameState() }); };
  game.start(); game.nextChore();
  game.event = 'wind';
  const spared = reject();
  assert.match(spared, /holds off… \(0\/3\)/);
  assert.doesNotMatch(spared, /creeps closer/);
  assert.match(reject(), /creeps closer… \(1\/3\)/, 'only once per chore');
}));

test('Bear Sighting that can\'t bar the last crew (too few others) says anyone may go', () => withGame(4, {}, ({ game }) => {
  game.start(); game.nextChore();
  game.event = 'bear';
  game.lastCrew = game.playerIds().slice(0, 2);
  assert.strictEqual(game.allowed().length, 2);
  assert.match(game.hostView().event.desc, /^Nobody from the last crew/);
  game.lastCrew = game.playerIds().slice(0, 3); // one rested guest, a crew of two
  assert.strictEqual(game.allowed().length, 4);
  assert.match(game.hostView().event.desc, /anyone may go/);
  assert.match(phone(game, game.leader()).gameState.event.desc, /anyone may go/);
}));

test('the Lookout left: the raccoons aren\'t asked to name somebody who is not on their list', () => withGame(6, {}, ({ game, leave, ids }) => {
  game.start(); game.nextChore();
  leave(game.lookoutId);
  game.winner = 'cottage';
  game.toAccuse();
  assert.strictEqual(game.hostView().hunt, false);
  for (const id of ids('raccoon')) assert.strictEqual(phone(game, id).you.hunting, false);
}));

test('a Lookout who leaves after being named is still named in the ending; no "(left)" on the end screen or the crew', () => withGame(6, {}, ({ game, leave, ids }) => {
  game.start(); game.nextChore();
  const name = game.nick(game.lookoutId);
  const other = ids('cottage').find((/** @type {string} */ id) => id !== game.lookoutId && id !== game.leader());
  if (other) game.handleSubmit(other, { hunch: game.lookoutId });
  game.crew = [game.lookoutId, ids('raccoon')[0]];
  game.phase = 'st-crew';
  game.winner = 'cottage';
  game.toAccuse();
  for (const id of ids('raccoon')) game.handleSubmit(id, { accuse: game.lookoutId });
  leave(game.lookoutId);
  assert.ok(game.hostView().crew.includes(name));
  game.final();
  assert.strictEqual(game.winner, 'raccoon');
  assert.ok(game.winReason.includes(name), game.winReason);
  assert.ok(!JSON.stringify(game.hostView()).includes('(left)'));
}));

test('the whole crew leaves during the vote: the chore resolves at once instead of an empty 20 s wait', () => withGame(6, {}, ({ game, leave, ids }) => {
  game.start(); game.nextChore();
  const crew = ids('cottage').slice(0, 2);
  game.event = 'calm';
  game.crew = crew;
  game.phase = 'st-vote';
  for (const id of crew) leave(id);
  game.countVotes();
  game.skip(); // the vote count is over
  assert.strictEqual(game.phase, 'st-reveal');
  assert.strictEqual(game.chores[0], true);
}));

test('a refused crew or accusation is turned down (the phone showed it as sent)', () => withGame(6, {}, ({ game, leave }) => {
  game.start(); game.nextChore();
  const leader = game.leader();
  assert.strictEqual(game.handleSubmit(leader, { crew: ['p0'] }), false, 'wrong size');
  assert.notStrictEqual(game.handleSubmit(leader, { crew: game.allowed().slice(0, game.crewSize()) }), false);
  assert.strictEqual(game.phase, 'st-vote');
  game.winner = 'raccoon';
  game.toAccuse();
  const [a, b, c] = game.playerIds();
  leave(b);
  assert.strictEqual(game.handleSubmit(a, { accuse: b }), false, 'just left');
  assert.notStrictEqual(game.handleSubmit(a, { accuse: c }), false);
}));

test('the leader\'s phone starts each game with an empty crew (same chore, same leader kept the last game\'s picks)', () => {
  const r = renderer();
  const cand = ['a', 'b', 'c', 'd'].map((id) => ({ id, nickname: id }));
  const role = { id: 'cottager', name: 'Cottager', side: 'cottage', desc: '' };
  const talk = { phase: 'st-talk', gameState: { choreIndex: 0, leader: 'Ann', crewSize: 2, choreNames: ['x'], event: { name: '', desc: '' }, crew: [] }, you: { role, isLeader: true, candidates: cand } };
  assert.match(r.player(talk), /Send this crew \(0\/2\)/);
  // Tap two names through the real bind().
  /** @type {any[]} */ const picks = ['a', 'b'].map((id) => ({ dataset: { stPick: id }, setAttribute() {}, addEventListener(/** @type {string} */ _e, /** @type {() => void} */ fn) { this.tap = fn; } }));
  r.bind({ querySelectorAll: (/** @type {string} */ q) => (q === '[data-st-pick]' ? picks : []), querySelector: () => null }, { state: talk, send() {} });
  for (const b of picks) b.tap();
  assert.match(r.player(talk), /Send this crew \(2\/2\)/, 'kept across redraws of the same screen');
  r.player({ ...talk, phase: 'st-roles' }); // the next game
  assert.match(r.player(talk), /Send this crew \(0\/2\)/);
});

// ---------------------------------------------------------------- whole games
for (const chores of [3, 5, 7]) {
  test(`best of ${chores}, 4–12 players: legal crews, the right number wins, scores add up, no role leaks`, () => {
    for (let n = 4; n <= 12; n++) {
      for (let k = 0; k < 6; k++) {
        withGame(n, { perGame: { storm: { rounds: chores } } }, ({ game, room, ids }) => {
          const need = (chores + 1) / 2, raccoons = ids('raccoon');
          assert.ok(raccoons.length >= 1 && raccoons.length < n / 2, `${n} players: raccoons are a minority`);
          game.start();
          let guard = 0;
          while (game.phase !== 'st-final') {
            assert.ok(++guard < 200, 'ends');
            const tv = game.hostView();
            assert.strictEqual(tv.roles, null);
            assert.doesNotMatch(JSON.stringify({ ...tv, event: null }), /Lookout|Handyman|Snoop|Sly/);
            for (const id of game.playerIds()) {
              const v = phone(game, id), bad = raccoons.includes(id);
              assert.deepStrictEqual(v.you.allies.length, bad ? raccoons.length - 1 : 0);
              assert.strictEqual(v.you.sighting.length, game.roles.get(id) === 'lookout' ? 2 : 0);
              assert.strictEqual(v.gameState.roles, undefined);
              assert.ok(!v.gameState.reveal || !('cards' in v.gameState.reveal), 'who played what stays off the phones');
            }
            if (game.phase === 'st-roles') for (const id of game.playerIds()) game.handleSubmit(id, { ready: true });
            else if (game.phase === 'st-talk') { assert.ok(game.crewSize() >= 2 && game.crewSize() < n); game.skip(); assert.strictEqual(game.phase, 'st-vote'); }
            else if (game.phase === 'st-vote') for (const [i, id] of game.playerIds().entries()) game.handleSubmit(id, { vote: (i + guard) % 3 > 0 });
            else if (game.phase === 'st-crew') for (const id of [...game.crew]) game.handleSubmit(id, { card: k % 2 ? 'sabotage' : 'help', double: true, fix: true });
            else if (game.phase === 'st-accuse') {
              const done = game.chores.filter((/** @type {any} */ c) => c === true).length, ruined = game.chores.filter((/** @type {any} */ c) => c === false).length;
              if (game.winner === 'cottage') assert.strictEqual(done, need);
              else assert.ok(ruined === need || game.storm >= 3, 'ruined enough, or the storm hit');
              for (const id of game.playerIds()) game.handleSubmit(id, { accuse: game.playerIds().find((/** @type {string} */ x) => x !== id) });
            } else game.skip();
          }
          for (const x of game.hostView().roles) {
            const p = [...room.players.values()].find((/** @type {any} */ q) => q.nickname === x.nickname);
            assert.strictEqual(x.gained, p.score, 'the end screen adds up to the score');
            assert.ok(p.score >= (x.side === game.winner ? 500 : 0));
          }
        });
      }
    }
  });
}

test('someone (leader, crew, raccoon or anyone) leaves at any point: the game always goes on to an ending', () => {
  for (let k = 0; k < 150; k++) {
    withGame(5 + (k % 4), {}, ({ game, leave }) => {
      game.start();
      let guard = 0;
      while (game.phase !== 'st-final') {
        assert.ok(++guard < 200, 'ends');
        assert.ok(game.timerFn, `${game.phase} has a timer`);
        const here = game.playerIds();
        if (guard % 3 === k % 3 && here.length > 2) leave(k % 2 ? game.leader() : here[(k * 7 + guard) % here.length]);
        if (game.phase === 'st-final') break;
        assert.ok(game.phase !== 'st-talk' || game.room.players.has(game.leader()), 'a leader who is here');
        for (const id of game.playerIds()) { phone(game, id); game.handleSubmit(id, { card: 'sabotage', vote: true, ready: true }); }
        game.hostView();
        game.skip();
      }
      assert.ok(['cottage', 'raccoon'].includes(game.winner));
    });
  }
});

test('the leader taps one name too many: the phone says the crew is full (the tap looked dead)', () => {
  const r = renderer();
  const talk = { phase: 'st-talk', gameState: { choreIndex: 0, leader: 'Bo', crewSize: 2, choreNames: ['x'], event: { name: '', desc: '' }, crew: [] },
    you: { role: { id: 'cottager', name: 'Cottager', side: 'cottage', desc: '' }, isLeader: true, candidates: ['a', 'b', 'c'].map((id) => ({ id, nickname: id })) } };
  assert.match(r.player(talk), /data-st-hint>Tap the names/);
  const hint = { textContent: '' };
  /** @type {any[]} */ const picks = ['a', 'b', 'c'].map((id) => ({ dataset: { stPick: id }, shaken: false, pressed: '', classList: { remove() {}, add() { picks.find((x) => x.dataset.stPick === id).shaken = true; } }, setAttribute(/** @type {string} */ _k, /** @type {string} */ v) { this.pressed = v; }, addEventListener(/** @type {string} */ _e, /** @type {() => void} */ fn) { this.tap = fn; } }));
  r.bind({ querySelectorAll: (/** @type {string} */ q) => (q === '[data-st-pick]' ? picks : []), querySelector: (/** @type {string} */ q) => (q === '[data-st-hint]' ? hint : null) }, { state: talk, send() {} });
  for (const b of picks) b.tap();
  assert.match(hint.textContent, /crew is full/);
  assert.deepStrictEqual(picks.map((b) => [b.pressed, b.shaken]), [['true', false], ['true', false], ['false', true]]);
  picks[0].tap(); picks[2].tap();
  assert.match(hint.textContent, /Tap the names/);
  assert.deepStrictEqual(picks.map((b) => b.pressed), ['false', 'true', 'true']);
});

test('a snoop that comes after the crew was sent is turned down, and the power is kept', () => withGame(6, {}, ({ game }) => {
  game.start(); game.nextChore();
  const snoop = [...game.roles].find(([, r]) => r === 'snoop')[0];
  const crew = game.playerIds().filter((/** @type {string} */ id) => id !== snoop).slice(0, 2);
  toCrew(game, crew);
  game.playChore(); flipAll(game); game.phase = 'st-vote';
  assert.strictEqual(game.handleSubmit(snoop, { snoop: crew[0] }), false);
  assert.ok(!game.used.has(snoop));
}));

test('phone buttons: no blanket minimum height beats the big ones (the 46vh TAP button was 65 px)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../public/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blanket = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel, body]) => /#game-view (button|select)\s*(,|$)/.test(sel.trim()) && /min-height/.test(body));
  assert.deepStrictEqual(blanket.map((m) => m[1].trim()), []);
  for (const c of ['mg-big', 'storm-rolecard', 'spot-btn']) assert.match(css, new RegExp(`body\\.play \\.${c} \\{ min-height`), c);
  assert.match(css, /body\.play \.vote-btn\[aria-pressed="true"\] \{ background/, 'a picked hunch looks picked');
});

'use strict';
/* Network/state-churn slice 1: payload shapes, static game list omission/resume, no-op client renders.
 * Focused checks for the wire payloads + the countdown/status/pace/morph guards. */
const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, makeHost, makePlayer, once, until, sleep } = require('../helpers');

const ROOT = path.join(__dirname, '../..');

/** Run a slice of public/common.js with fake timers/elements (countdown no-op checks). */
function countdownSpy() {
  /** @type {Map<number, () => void>} */ const intervals = new Map();
  const counts = { created: 0, cleared: 0 };
  let next = 0;
  const element = { textContent: '', classList: { toggle() {} } };
  const context = vm.createContext({
    window: {}, Date,
    document: { querySelectorAll: () => [element] },
    setInterval: (fn) => { counts.created++; intervals.set(++next, fn); return next; },
    clearInterval: (id) => { if (intervals.delete(id)) counts.cleared++; },
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/common.js'), 'utf8'), context);
  return { countdown: context.window.Rumpus.countdown, intervals, counts, element };
}

test('countdown is a no-op for the same endsAt + selector (no new interval, no reset)', () => {
  const { countdown, intervals, counts, element } = countdownSpy();
  const endsAt = Date.now() + 60000;
  let ticks = 0;
  countdown(endsAt, '#timer', () => { ticks++; });
  assert.equal(counts.created, 1);
  assert.equal(counts.cleared, 0);
  assert.equal(intervals.size, 1);
  countdown(endsAt, '#timer', () => { ticks++; });
  assert.equal(counts.created, 1, 'same clock/selector does not create another interval');
  assert.equal(counts.cleared, 0, 'and does not clear the live one');
  assert.equal(intervals.size, 1);
  assert.equal(ticks, 1, 'onTick is not re-fired on an unchanged countdown');
  assert.equal(element.textContent, '60s');
  // A different clock replaces the interval; no clock clears it.
  countdown(endsAt + 1000, '#timer');
  assert.equal(counts.created, 2);
  assert.equal(counts.cleared, 1);
  assert.equal(intervals.size, 1);
  countdown(null, '#timer');
  assert.equal(counts.cleared, 2);
  assert.equal(intervals.size, 0);
  assert.equal(element.textContent, '');
});

test('an already-expired countdown creates no interval at all', () => {
  const { countdown, intervals, counts, element } = countdownSpy();
  const old = Date.now() - 1000;
  countdown(old, '#timer');
  countdown(old, '#timer');
  assert.equal(counts.created, 0);
  assert.equal(intervals.size, 0);
  assert.equal(element.textContent, '0s');
});

test('phone render slices: cached meTag/status HTML, unchanged status timer, paced morph no-op, old-roster score fallback', () => {
  const play = fs.readFileSync(path.join(ROOT, 'public/play.js'), 'utf8');
  // myScore(): new payloads use you.score; old snapshots keep score on the player roster.
  const scoreSlice = play.slice(play.indexOf('function myScore()'), play.indexOf('const waiting ='));
  const scoreCtx = vm.createContext({ state: null, me: { playerId: 'p0' } });
  vm.runInContext(scoreSlice, scoreCtx);
  scoreCtx.state = { you: { score: 300 }, players: [{ id: 'p0', score: 999 }] };
  assert.equal(vm.runInContext('myScore()', scoreCtx), 300);
  scoreCtx.state = { you: { playerId: 'p0' }, players: [{ id: 'p0', score: 250 }] };
  assert.equal(vm.runInContext('myScore()', scoreCtx), 250);
  scoreCtx.state = null;
  assert.equal(vm.runInContext('myScore()', scoreCtx), 0);

  // renderStatus(): unchanged updates don't touch innerHTML or reset the pending timer.
  const statusSlice = play.slice(play.indexOf('// One line under the header'), play.indexOf('// Majority-vote pace buttons'));
  const statusLine = { hidden: true, dataset: {}, _html: '', sets: 0 };
  Object.defineProperty(statusLine, 'innerHTML', { get() { return this._html; }, set(v) { this._html = v; this.sets++; } });
  const timers = [];
  const cleared = [];
  const now = 1000000;
  const statusCtx = vm.createContext({
    document: { getElementById: (/** @type {string} */ id) => (id === 'status-line' ? statusLine : null) },
    window: {
      Rumpus: { time: { now: () => now } },
      setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { timers.push({ fn, ms }); return timers.length; },
    },
    clearTimeout: (/** @type {number} */ id) => cleared.push(id),
    esc: (/** @type {unknown} */ s) => String(s == null ? '' : s),
    gameView: { querySelector: () => null },
    state: { phase: 'answering', hostConnected: true, players: [{ id: 'p0' }], gameState: { endsAt: now + 60000 } },
    me: { playerId: 'p0' },
    ended: false,
  });
  vm.runInContext(statusSlice, statusCtx);
  vm.runInContext('renderStatus()', statusCtx);
  assert.equal(statusLine.sets, 1);
  assert.equal(timers.length, 1);
  assert.equal(cleared.length, 0);
  vm.runInContext('renderStatus()', statusCtx);
  assert.equal(statusLine.sets, 1, 'unchanged status HTML is not rewritten');
  assert.equal(timers.length, 1, 'unchanged status does not schedule another timer');
  assert.equal(cleared.length, 0, 'unchanged status does not clear the pending timer');
  statusCtx.state = { phase: 'answering', hostConnected: true, players: [{ id: 'p0' }], gameState: { endsAt: now + 30000 } };
  vm.runInContext('renderStatus()', statusCtx);
  assert.equal(cleared.length, 1);
  assert.equal(timers.length, 2);
  assert.equal(statusLine.sets, 1, 'same text still doesn\'t rewrite the line');

  // renderPace(): identical HTML doesn't morph; counts changes do.
  const paceSlice = play.slice(play.indexOf('// Majority-vote pace buttons'), play.indexOf('function bind('));
  const morphed = [];
  const paceBar = { hidden: true, addEventListener() {}, innerHTML: '' };
  const paceCtx = vm.createContext({
    document: { getElementById: (/** @type {string} */ id) => (id === 'pace-bar' ? paceBar : null) },
    morph: (/** @type {Element} */ _el, /** @type {string} */ html) => morphed.push(html),
    hit: () => null,
    gameView: { querySelector: () => null },
    state: { pace: { allowed: ['hurry'], need: 2, counts: { hurry: 0 } }, you: { paceVotes: [] } },
    ended: false,
  });
  vm.runInContext(paceSlice, paceCtx);
  vm.runInContext('renderPace()', paceCtx);
  assert.equal(morphed.length, 1);
  assert.match(morphed[0], /0\/2/);
  vm.runInContext('renderPace()', paceCtx);
  assert.equal(morphed.length, 1, 'unchanged pace buttons are not re-morphed');
  paceCtx.state = { pace: { allowed: ['hurry'], need: 2, counts: { hurry: 1 } }, you: { paceVotes: [] } };
  vm.runInContext('renderPace()', paceCtx);
  assert.equal(morphed.length, 2);
  assert.match(morphed[1], /1\/2/);
  paceCtx.state = { pace: { allowed: [], need: 0, counts: {} }, you: { paceVotes: [] } };
  vm.runInContext('renderPace()', paceCtx);
  assert.equal(paceBar.hidden, true);
  assert.equal(morphed.length, 2);

  // Source guards: meTag cache + host sidebar/phase HTML caches + countdown-before-fit ordering.
  assert.match(play, /if \(tagHtml !== lastMeTag\)/);
  assert.match(play, /if \(html !== lastPaceHtml\)/);
  assert.match(play, /endsAt !== statusTimerEndsAt/);
  const host = fs.readFileSync(path.join(ROOT, 'public/host.js'), 'utf8');
  assert.match(host, /function gameList\(\)/);
  assert.match(host, /if \(teamHtml !== teamBarHtml\)/);
  assert.match(host, /listHtml !== playerListHtml/);
  assert.match(host, /const phaseHtmlChanged = html !== lastPhaseHtml/);
  assert.match(host, /if \(phaseHtmlChanged\) layoutStage\(\)/);
  const morphedHost = host.slice(host.indexOf('morph(phaseView, html);'), host.indexOf('updateTimerBar(inGame'));
  assert.ok(morphedHost.indexOf('countdown(') >= 0 && morphedHost.indexOf('countdown(') < morphedHost.indexOf('layoutStage()'), 'unchanged-safe update still fills countdown before fit');
});

test('TV gets availableGames in lobby/gameover and once on attach/resume; gameplay updates omit it', { timeout: 30000 }, async () => {
  const srv = await startServer({ RUMPUS_CG_GUESS_MS: '60000' });
  try {
    const h = await makeHost(srv);
    await until(() => h.state && h.state.phase === 'lobby' && Array.isArray(h.state.availableGames), 'lobby list');
    await makePlayer(srv, h.code, 'Ann');
    await makePlayer(srv, h.code, 'Ben');
    await until(() => h.state.players.length === 2, 'joined');
    assert.ok(Array.isArray(h.state.availableGames), 'lobby updates include the static list');
    /** @type {any[]} */
    const hostUpdates = [];
    h.sock.on('room:stateUpdate', (s) => hostUpdates.push(s));
    h.emit('host:startGame', { gameId: 'closest' });
    await h.phase('cg-guess');
    await until(() => hostUpdates.some((s) => s.phase === 'cg-guess'), 'game update seen');
    assert.ok(hostUpdates.filter((s) => s.phase !== 'lobby' && s.phase !== 'gameover').every((s) => !('availableGames' in s)), 'gameplay updates omit the static list');
    const before = hostUpdates.length;
    h.emit('host:settings', { rounds: 5 });
    await until(() => hostUpdates.slice(before).some((s) => s.settings && s.settings.rounds === 5), 'settings update');
    assert.ok(hostUpdates.slice(before).every((s) => !('availableGames' in s)), 'still omitted during the game');

    // A TV that comes back (refresh / browser-build resume) gets the list once, then omits it again.
    const h2 = srv.connect();
    /** @type {any[]} */
    const resumed = [];
    h2.on('room:stateUpdate', (s) => resumed.push(s));
    await once(h2, 'connect');
    h2.emit('host:resume', { code: h.code, hostToken: h.hostToken });
    await once(h2, 'host:roomCreated');
    await until(() => resumed.length >= 1 && resumed[0].phase === 'cg-guess', 'resumed TV gets the current game screen');
    assert.ok(Array.isArray(resumed[0].availableGames), 'first payload on TV resume includes the game list');
    h2.emit('host:settings', { rounds: 8 });
    await until(() => resumed.some((s) => s.settings && s.settings.rounds === 8), 'settings after resume');
    const afterResume = resumed[resumed.length - 1];
    assert.ok(afterResume.settings.rounds === 8 && !('availableGames' in afterResume), 'later gameplay updates omit it again');
    h2.emit('host:endGame');
    await until(() => { const last = resumed[resumed.length - 1]; return last && last.phase === 'lobby' && Array.isArray(last.availableGames); }, 'lobby/gameover brings the list back');
  } finally { await srv.stop(); }
});

test('phone payload: slim roster, own score/team in you, host keeps the full roster, smaller payload', { timeout: 30000 }, async () => {
  const srv = await startServer({ RUMPUS_CG_GUESS_MS: '60000' });
  try {
    const h = await makeHost(srv);
    const a = await makePlayer(srv, h.code, 'Ann');
    const b = await makePlayer(srv, h.code, 'Ben');
    await until(() => h.state.players.length === 2 && a.state && a.state.players.length === 2, 'joined');
    h.emit('host:settings', { teams: true });
    await until(() => h.state.settings.teams && a.state.settings && a.state.settings.teams && a.state.you && a.state.you.team, 'teams on phone');
    const gameList = h.state.availableGames;
    assert.ok(Array.isArray(gameList) && gameList.length, 'host lobby state still has the full game list');
    assert.strictEqual(a.state.you.team, h.state.players.find((/** @type {any} */ p) => p.nickname === 'Ann').team);
    assert.ok(!('availableGames' in a.state), 'no game list on phones');
    for (const p of a.state.players) assert.deepStrictEqual(Object.keys(p).sort(), ['avatar', 'id', 'look', 'nickname'], 'phone roster carries only id/nickname/avatar/look');
    const hp = h.state.players.find((/** @type {any} */ p) => p.nickname === 'Ann');
    for (const k of ['score', 'connected', 'team', 'look', 'shy', 'bot']) assert.ok(k in hp, `host roster keeps ${k}`);
    h.emit('host:startGame', { gameId: 'closest' });
    await a.phase('cg-guess');
    assert.strictEqual(a.state.you.score, 0);
    a.submit({ number: 42 });
    b.submit({ number: 42 });
    await until(() => a.state.phase === 'cg-reveal' && a.state.you.score > 0, 'own score updated on phone', 10000);
    await until(() => h.state.phase === 'cg-reveal' && h.state.players.find((/** @type {any} */ p) => p.nickname === 'Ann').score > 0, 'host score updated', 10000);
    const hostScore = h.state.players.find((/** @type {any} */ p) => p.nickname === 'Ann').score;
    assert.strictEqual(a.state.you.score, hostScore, 'own score matches the host view');
    assert.ok(!('score' in a.state.players.find((/** @type {any} */ p) => p.id === a.id)), 'roster entries do not repeat scores');
    const phoneBytes = Buffer.byteLength(JSON.stringify(a.state));
    const oldPhoneBytes = Buffer.byteLength(JSON.stringify({ ...a.state, players: h.state.players, availableGames: gameList }));
    assert.ok(phoneBytes < oldPhoneBytes - 500, `slim phone payload ${phoneBytes} B is much smaller than the old shape (${oldPhoneBytes} B)`);
  } finally { await srv.stop(); }
});

test('host-only player changes send no phone update when no pace UI is shown (lobby)', { timeout: 30000 }, async () => {
  const srv = await startServer();
  try {
    const h = await makeHost(srv);
    const a = await makePlayer(srv, h.code, 'Ann');
    const b = await makePlayer(srv, h.code, 'Ben');
    await until(() => h.state.players.length === 2 && a.state && a.state.players.length === 2, 'joined');
    assert.deepStrictEqual(a.state.pace.allowed, [], 'lobby has no pace UI');
    assert.strictEqual(a.state.pace.need, 0, 'pace need is normalized away when there is no pace UI');
    let updates = 0;
    a.sock.on('room:stateUpdate', () => { updates++; });
    // Another player's shy flag is host-only (own shy is in `you`; the roster has no shy field).
    b.sock.emit('player:prefs', { shy: true });
    await until(() => h.state.players.find((/** @type {any} */ p) => p.nickname === 'Ben').shy === true, 'host saw shy');
    await sleep(120);
    assert.strictEqual(updates, 0, 'Ann\'s phone got no update for Ben\'s shy change');
    // Another player going offline is host-only too in the lobby (no pace UI to update).
    b.sock.disconnect();
    await until(() => h.state.players.find((/** @type {any} */ p) => p.nickname === 'Ben').connected === false, 'host saw Ben offline');
    await sleep(120);
    assert.strictEqual(updates, 0, 'Ann\'s phone got no update for Ben going offline');
  } finally { await srv.stop(); }
});

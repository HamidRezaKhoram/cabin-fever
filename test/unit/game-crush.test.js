// Cottage Crush: people leaving or turning 🙈 shy in the middle of an evening, what the TV gives away
// about who wrote to whom, and the phone screen after a restart. In-process, no sockets.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-crush-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Crush = require('../../games/crush');

/** @param {number} n @param {(g: { game: any, room: any, leave: (id: string) => void, shy: (id: string, on?: boolean) => void }) => void} fn */
function play(n, fn) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
  /** @type {any} */ const game = new Crush(room, () => {});
  const leave = (/** @type {string} */ id) => { room.players.delete(id); game.onPlayerLeft(id); };
  const shy = (/** @type {string} */ id, on = true) => { room.players.get(id).shy = on; };
  try { game.start(); fn({ game, room, leave, shy }); } finally { game.destroy(); }
}
const tv = (/** @type {any} */ g) => g.hostGameState();
const phone = (/** @type {any} */ g, /** @type {string} */ id) => g.playerView(id).you;

test('someone leaves while mingling: no "(left) has 2 admirers", no notes over the maximum, the note comes back to a writer', () => play(4, ({ game, leave }) => {
  game.handleSubmit('p0', { to: 'p3', text: 'hi' });
  game.handleSubmit('p1', { to: 'p3', text: 'hi' });
  for (let i = 0; i < 3; i++) game.handleSubmit('p3', { to: 'p2', text: 'n' + i });
  leave('p3');
  assert.ok(!JSON.stringify(tv(game)).includes('(left)'), JSON.stringify(tv(game).admirers));
  for (const id of ['p0', 'p1', 'p2']) assert.ok(!JSON.stringify(game.playerView(id)).includes('(left)'), id);
  assert.strictEqual(tv(game).notesSent, 0, 'their notes, and the ones to them, are gone');
  assert.strictEqual(phone(game, 'p0').notesLeft, 3, 'p0 can write to someone else instead');
}));

test('someone leaves while mingling: a player who was done stays done (the TV naming them again would tell who they wrote to)', () => play(4, ({ game, leave }) => {
  for (let i = 0; i < 3; i++) game.handleSubmit('p0', { to: 'p3', text: 'n' + i });
  leave('p3');
  assert.deepStrictEqual(tv(game).waitingOn, ['N1', 'N2']);
  assert.strictEqual(phone(game, 'p0').notesLeft, 0);
}));

test('someone leaves during the replies: nobody waits for an answer to a person who is gone', () => play(4, ({ game, leave }) => {
  game.handleSubmit('p3', { to: 'p0', text: 'from the leaver' });
  game.handleSubmit('p1', { to: 'p2', text: 'still here' });
  game.toReply();
  game.handleSubmit('p2', { reply: phone(game, 'p2').inbox[0].id, text: '😍' });
  assert.strictEqual(game.phase, 'cr-reply', 'p0 has one to answer');
  leave('p3');
  assert.strictEqual(game.phase, 'cr-pick', 'only the leaver\'s note was open: on to the dates');
  assert.strictEqual(phone(game, 'p0').inbox.length, 0);
}));

test('the date you picked leaves: you get your ballot back, and the TV doesn\'t say whose it was', () => play(4, ({ game, room, leave }) => {
  game.toPick();
  game.handleSubmit('p0', { pick: 'p3' });
  game.handleSubmit('p1', { pick: 'p0' });
  game.handleSubmit('p2', { pick: null });
  leave('p3');
  assert.strictEqual(game.phase, 'cr-pick', 'p0 picks again first');
  assert.strictEqual(phone(game, 'p0').picked, false);
  assert.strictEqual(tv(game).pickedCount, 2);
  assert.deepStrictEqual(tv(game).waitingOn, [], 'naming p0 would tell the room who they had picked');
  game.handleSubmit('p0', { pick: 'p1' });
  assert.strictEqual(game.phase, 'cr-reveal');
  assert.strictEqual(room.players.get('p0').score, 200, 'the second pick is a mutual date');
}));

test('🙈 turned on after being picked: no date with them on the TV, and the asker picks again', () => play(4, ({ game, room, shy }) => {
  game.toPick();
  game.handleSubmit('p0', { pick: 'p3' });
  shy('p3');
  assert.strictEqual(phone(game, 'p0').picked, false);
  game.handleSubmit('p3', { pick: 'p0' });
  game.handleSubmit('p1', { pick: null }); game.handleSubmit('p2', { pick: null });
  assert.strictEqual(game.phase, 'cr-pick', 'waiting for p0');
  game.reveal(); // the clock ran out
  assert.ok(!tv(game).pairs.some((/** @type {any} */ p) => p.b === 'N3' || p.mutual), JSON.stringify(tv(game).pairs));
  assert.strictEqual(room.players.get('p3').score, 0);
}));

test('🙈 turned on while mingling: the TV stops listing their admirers', () => play(4, ({ game, shy }) => {
  game.handleSubmit('p0', { to: 'p3', text: 'hi' });
  assert.deepStrictEqual(tv(game).admirers, [{ nickname: 'N3', count: 1 }]);
  shy('p3');
  assert.deepStrictEqual(tv(game).admirers, []);
}));

test('three notes from one person are one admirer', () => play(5, ({ game }) => {
  game.handleSubmit('p0', { to: 'p3', text: 'a' });
  game.handleSubmit('p0', { to: 'p3', text: 'b' });
  assert.deepStrictEqual(tv(game).admirers, [{ nickname: 'N3', count: 1 }]);
  game.handleSubmit('p1', { to: 'p3', text: 'c' });
  assert.deepStrictEqual(tv(game).admirers, [{ nickname: 'N3', count: 2 }]);
}));

test('the TV never gives a writer away by timing: a last note, or a note when few still write, adds no admirer', () => play(4, ({ game }) => {
  game.handleSubmit('p0', { to: 'p1', text: 'a' }); game.handleSubmit('p0', { to: 'p1', text: 'b' });
  const before = JSON.stringify(tv(game).admirers);
  game.handleSubmit('p0', { to: 'p3', text: 'my last one' }); // p0 drops off the "still writing" row now
  assert.ok(!tv(game).waitingOn.includes('N0'));
  assert.strictEqual(JSON.stringify(tv(game).admirers), before, 'and N3 gains no admirer at that moment');
  game.handleSubmit('p1', { done: true }); game.handleSubmit('p2', { done: true });
  game.handleSubmit('p3', { to: 'p2', text: 'only I am writing' });
  assert.strictEqual(JSON.stringify(tv(game).admirers), before, 'the only writer left is not given away');
  assert.strictEqual(phone(game, 'p2').inbox.length, 1, 'the note itself arrives');
}));

test('someone leaves during the dock reveal: the dates keep their names', () => play(5, ({ game, leave }) => {
  game.toPick();
  game.handleSubmit('p0', { pick: 'p4' }); game.handleSubmit('p4', { pick: 'p0' });
  for (const id of ['p1', 'p2', 'p3']) game.handleSubmit(id, { pick: null });
  const before = JSON.stringify(tv(game).pairs);
  leave('p4');
  assert.strictEqual(JSON.stringify(tv(game).pairs), before);
  assert.strictEqual(phone(game, 'p0').date.with, 'N4');
}));

test('phone: ending the game and starting it again forgets who the last note was for', () => {
  /** @type {Record<string, any>} */ const reg = {};
  const src = fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8');
  const start = src.indexOf('  /** Cottage Crush phone: who the next note goes to'), end = src.indexOf('Loon Call (rhythm)');
  assert.ok(start > 0 && end > start, 'the Crush part of games.js');
  const esc = (/** @type {any} */ x) => String(x);
  vm.runInNewContext(src.slice(start, src.lastIndexOf('\n', end)), {
    register: (/** @type {string} */ id, /** @type {any} */ r) => { reg[id] = r; },
    esc, av: () => '', T: '', count: () => '', waitingRow: () => '', sendBtn: () => '',
    window: { Rumpus: { hit: (/** @type {any} */ t, /** @type {string} */ sel) => (sel === '[data-cr-to]' ? t : null), haptic() {} } },
  });
  const state = (/** @type {string[]} */ cards) => ({ phase: 'cr-mingle', gameState: { evening: 1, targets: [{ id: 'b', nickname: 'Ben' }] },
    you: { notesLeft: 3, notesMax: 3, cards, inbox: [], outbox: [] } });
  const first = state(['one', 'two']);
  reg.crush.player(first);
  /** @type {Record<string, any>} */ const on = {};
  reg.crush.bind({ addEventListener: (/** @type {string} */ e, /** @type {any} */ f) => { on[e] = f; } }, { state: first, rerender() {}, onCleanup() {} });
  on.click({ target: { dataset: { crTo: 'b' } } });
  assert.match(reg.crush.player(first), /crush-to-line/, 'writing to Ben');
  assert.match(reg.crush.player(state(['three', 'four'])), /Tap who gets a note/, 'a new game starts at the list of people');
});

/** The real phone screen on a fake page. click() goes through the listeners in the browser's order (capture first). */
function screen(/** @type {any} */ state) {
  /** @type {Record<string, any>} */ const reg = {};
  const src = fs.readFileSync(path.join(__dirname, '../../public/games.js'), 'utf8');
  const start = src.indexOf('  /** Cottage Crush phone: who the next note goes to'), end = src.indexOf('Loon Call (rhythm)');
  const clock = { now: 10000 };
  vm.runInNewContext(src.slice(start, src.lastIndexOf('\n', end)), {
    register: (/** @type {string} */ id, /** @type {any} */ r) => { reg[id] = r; }, Date: { now: () => clock.now },
    esc: String, av: () => '', T: '', count: () => '', waitingRow: () => '', sendBtn: () => '',
    window: { Rumpus: { hit: (/** @type {any} */ t, /** @type {string} */ sel) => (sel.split(', ').includes(t.is) ? t : null), haptic() {} } },
  });
  /** @type {{ type: string, f: any, capture: boolean }[]} */ const on = [];
  /** @type {any[]} */ const sent = [];
  const html = () => String(reg.crush.player(state));
  html();
  reg.crush.bind({ addEventListener: (/** @type {string} */ type, /** @type {any} */ f, capture = false) => { on.push({ type, f, capture }); }, removeEventListener() {} },
    { state, rerender: html, onCleanup() {}, formSent() {}, send: (/** @type {any} */ p, /** @type {any} */ reply) => sent.push({ ...p, reply }) });
  /** @returns {boolean} whether it got past the capture listeners (to play.js, for a data-send button) */
  const click = (/** @type {any} */ target) => {
    let stopped = false;
    const e = { clientX: target.x || 100, clientY: 300, target: { classList: { add() {}, remove() {} }, ...target }, stopPropagation() { stopped = true; } };
    for (const capture of [true, false]) if (!stopped) for (const l of on) if (l.type === 'click' && l.capture === capture) l.f(e);
    return !stopped;
  };
  const submit = (/** @type {string} */ cls, /** @type {string} */ value) => {
    const input = { value };
    let shaken = false;
    const form = { dataset: { reply: '1' }, matches: (/** @type {string} */ s) => s === cls, querySelector: (/** @type {string} */ s) => (s === 'input' ? input : null), reportValidity() { shaken = !input.value; } };
    for (const l of on) if (l.type === 'submit') l.f({ target: form, preventDefault() {} });
    return shaken;
  };
  return { html, click, submit, sent, clock };
}
const MINGLE = { phase: 'cr-mingle', gameState: { evening: 1, targets: [{ id: 'b', nickname: 'Ben' }] }, you: { notesLeft: 3, notesMax: 3, cards: ['one'], inbox: [], outbox: [] } };
const REPLY = () => ({ phase: 'cr-reply', gameState: { evening: 1, targets: [] }, you: { cards: [], replyEmoji: ['😍'], replyCards: ['ok'], replyMax: 60, outbox: [], inbox: [{ id: 1, from: 'Ben', text: 'hi', reply: null }, { id: 2, from: 'Cat', text: 'yo', reply: null }] } });
const BEN = { is: '[data-cr-to]', dataset: { crTo: 'b' } }, LINE = { is: '.crush-card', dataset: { text: 'one' } }, EMOJI = { is: '.crush-emo', dataset: {} };

test('phone: a double tap on a person doesn\'t send them the line that comes up under the finger', () => {
  const p = screen(MINGLE);
  p.click(BEN);
  p.clock.now += 180; p.click(LINE);
  assert.deepStrictEqual(p.sent, []);
  p.click({ is: '[data-cr-to=""]', dataset: { crTo: '' } });
  assert.match(p.html(), /crush-to-line/, 'nor does it hit "← change" and close the page it just opened');
  p.clock.now += 400; p.click(LINE);
  assert.strictEqual(p.sent.length, 1, 'a line tapped on purpose goes');
  const q = screen(MINGLE);
  q.click(BEN);
  q.clock.now += 180; q.click({ ...LINE, x: 220 });
  assert.strictEqual(q.sent.length, 1, 'so does a quick tap somewhere else (it did nothing)');
});

test('phone: a double tap on one emoji answers one note, not the next one too', () => {
  const state = REPLY(), p = screen(state);
  p.clock.now += 2000;
  assert.strictEqual(p.click(EMOJI), true);
  state.you.inbox[0].reply = /** @type {any} */ ('😍'); p.html(); // the TV took it: Cat's note is up
  p.clock.now += 180;
  assert.strictEqual(p.click(EMOJI), false, 'the second half of the double tap');
  p.html(); // (an unrelated redraw doesn't start the wait again)
  p.clock.now += 200;
  assert.strictEqual(p.click(EMOJI), true);
});

test('phone: a note or reply of only spaces is shaken back, not ignored', () => {
  const p = screen(MINGLE);
  p.click(BEN);
  assert.strictEqual(p.submit('.crush-form', '   '), true);
  assert.strictEqual(screen(REPLY()).submit('.crush-reply-form', '  '), true);
  assert.deepStrictEqual(p.sent, []);
});

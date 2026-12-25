'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

// Execute the actual send handler with controlled transport replies and screen changes.
function phone(onResult) {
  const source = fs.readFileSync('public/play.js', 'utf8');
  let reply;
  let slow;
  /** @type {(() => void) | undefined} */ let again;
  let now = 1000;
  /** @type {any[]} */ const sent = [];
  const classes = new Set();
  const button = { disabled: true, classList: { remove: () => {} } };
  const context = vm.createContext({
    state: { gameState: { skipSeq: 2 } }, lastScreenKey: 'question-1', ended: false, __onResult: onResult,
    window: { setTimeout: (fn, ms) => { if (ms === 250 && !slow) slow = fn; else again = fn; return 1; } },
    Date: { now: () => now },
    clearTimeout: () => {}, setTimeout: () => {},
    document: { body: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } } },
    socket: { connected: true, timeout: () => ({ emit: (ev, data, cb) => { sent.push(data); reply = cb; } }) }, DEVICE: 'd',
    gameView: { querySelectorAll: () => [button] }, banner: { hidden: true },
  });
  vm.runInContext(source.slice(source.indexOf('let sendSeq = 0;'), source.indexOf('/** Newest-wins input')), context);
  vm.runInContext('seated = true; send({ answer: 1 }' + (onResult ? ', __onResult' : '') + ')', context);
  return { context, classes, button, reply: (...args) => reply(...args), slow: () => slow(), sent, later: () => again && again(), pass: (ms) => { now += ms; } };
}

test('failed answer restores controls on the current question', () => {
  const p = phone();
  p.slow();
  assert.ok(p.classes.has('sending'));
  p.pass(16000);
  p.reply(new Error('timeout'));
  assert.equal(p.button.disabled, false);
  assert.equal(p.context.banner.hidden, false);
  assert.equal(p.classes.has('sending'), false);
});

test('a lost confirmation or a dropped link: the same answer goes again by itself, with the same id', () => {
  const p = phone();
  p.reply(new Error('timeout'));
  assert.equal(p.sent.length, 2);
  assert.equal(p.sent[1].sid, p.sent[0].sid, 'the TV takes it once');
  assert.equal(p.sent[1].skip, 2, 'and says which question it was made for');
  assert.equal(p.button.disabled, true, 'still on its way');
  vm.runInContext('seated = false', p.context);
  p.reply(new Error('timeout'));
  assert.equal(p.sent.length, 2, 'nothing goes out without a seat');
  p.later();
  assert.equal(p.sent.length, 2);
  vm.runInContext('seated = true', p.context);
  p.later();
  assert.equal(p.sent.length, 3);
  p.reply(null, { ok: true });
  p.context.lastScreenKey = 'question-2';
  p.later();
  assert.equal(p.sent.length, 3);
});

test('late answer failure cannot unlock a later question or show a stale error', () => {
  const p = phone();
  p.context.lastScreenKey = 'question-2';
  p.slow();
  assert.equal(p.classes.has('sending'), false);
  p.reply(new Error('timeout'));
  assert.equal(p.button.disabled, true);
  assert.equal(p.context.banner.hidden, true);
});

test('successful answer leaves controls locked until the next server view', () => {
  const p = phone();
  p.reply(null, { ok: true });
  assert.equal(p.button.disabled, true);
  assert.equal(p.context.banner.hidden, true);
});

test('send result callback reports failure and success, even when the screen changed before the ack', () => {
  /** @type {boolean[]} */ const results = [];
  const failed = phone((/** @type {boolean} */ ok) => results.push(ok));
  failed.pass(16000);
  failed.reply(new Error('timeout'));
  assert.deepEqual(results, [false], 'a timed-out send lets its game keep/retry the draft');
  const accepted = phone((/** @type {boolean} */ ok) => results.push(ok));
  accepted.context.lastScreenKey = 'question-2';
  accepted.reply(null, { ok: true });
  assert.deepEqual(results, [false, true], 'a successful late ack still reports true');
  const rejected = phone((/** @type {boolean} */ ok) => results.push(ok));
  rejected.reply(null, { ok: false, rejected: true });
  assert.strictEqual(results[2], false, 'a rejected answer reports false');
});

function joinPhone(connected) {
  const source = fs.readFileSync('public/play.js', 'utf8');
  let submit;
  let timeout;
  let emissions = 0;
  const button = { disabled: false, textContent: 'Join' };
  const form = {
    addEventListener: (ev, fn) => { submit = fn; },
    querySelector: () => button, setAttribute: () => {},
  };
  const context = vm.createContext({
    joinForm: form, joinError: { textContent: '', addEventListener() {} },
    codeInput: { value: 'ABCD' }, nickInput: { value: 'Sam' },
    socket: { connected, emit: () => { emissions++; } },
    store: () => {}, DEVICE: 'device', myAvatar: 0, avatarMode: 'pick',
    window: { setTimeout: (fn) => { timeout = fn; return 1; } },
    clearTimeout: () => {}, keepAwake: () => {},
  });
  vm.runInContext(source.slice(source.indexOf("function askToJoin("), source.indexOf("leaveBtn.addEventListener('click'")), context);
  return { context, button, submit: () => submit({ preventDefault() {} }), timeout: () => timeout(), emissions: () => emissions };
}

test('browser-hosted rooms can start connecting from the first join request', () => {
  const p = joinPhone(false);
  p.submit();
  assert.equal(p.emissions(), 1);
  assert.equal(p.button.disabled, true);
  p.timeout();
  assert.equal(p.button.disabled, false);
});

test('joining prevents duplicates and recovers when the TV never replies', () => {
  const p = joinPhone(true);
  p.submit();
  p.submit();
  assert.equal(p.emissions(), 1);
  assert.equal(p.button.disabled, true);
  p.timeout();
  assert.equal(p.button.disabled, false);
  assert.equal(p.button.textContent, 'Join ▶', 'the page\'s own label');
  assert.match(p.context.joinError.textContent, /did not respond/);
});

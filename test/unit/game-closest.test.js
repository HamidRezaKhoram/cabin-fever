// Closest Cast, one check per bug found in the per-game review (Dec 2026): in-process, a fake room.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-closest-'));
const { test } = require('node:test');
const assert = require('node:assert');
const Closest = require('../../games/closest');
const ROOT = path.join(__dirname, '../..');

/** A game with `n` players on `score` points each. @param {number} n @param {number} [score] */
function mk(n, score = 0) {
  const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 5, spicy: true },
    players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score, connected: true }])) });
  /** @type {any} */ const game = new Closest(room, () => {});
  return { game, room };
}

/** The game's own part of public/games.js (nothing on a page: only the HTML it returns).
 * @param {any} [page] a fake page for bind(): document, visualViewport @param {number[]} [scrolled] gets each scroll @returns {any} */
function renderer(page = {}, scrolled = []) {
  const src = fs.readFileSync(path.join(ROOT, 'public/games.js'), 'utf8');
  const from = src.indexOf('const fmt ='), to = src.indexOf('// -----', from);
  assert.ok(from > 0 && to > from, 'Closest Cast is in games.js');
  /** @type {Record<string, any>} */ const reg = {};
  vm.runInNewContext(src.slice(from, to), {
    window: { Rumpus: { answerText: require('../../public/answer-text.js') }, visualViewport: page.visualViewport, scrollBy: (/** @type {number} */ _x, /** @type {number} */ y) => scrolled.push(y) },
    document: page.document || {},
    esc: String, av: () => '', roundTag: () => '', count: () => '', waiting: String, T: '',
    signed: (/** @type {number} */ n) => (n > 0 ? '+' + n : String(n)),
    register: (/** @type {string} */ id, /** @type {any} */ impl) => { reg[id] = impl; },
  });
  return reg.closest;
}

test('a restart in the middle of a question gives back the Double Down played on it; a scored one stays spent', () => {
  const a = mk(2, 1000), b = mk(2, 1000), c = mk(2, 1000);
  try {
    a.game.start();
    a.game.handleSubmit('p0', { number: 5, double: true });
    b.game.resume(JSON.parse(JSON.stringify(a.game.save())));
    assert.strictEqual(b.game.phase, 'cg-guess');
    assert.strictEqual(b.game.q.q, a.game.q.q, 'the same question is asked again');
    assert.strictEqual(b.game.playerView('p0').you.canDouble, true, 'the bet was never settled: it is still open');
    a.game.handleSubmit('p1', { number: 6 });
    assert.strictEqual(a.game.phase, 'cg-reveal');
    c.game.resume(JSON.parse(JSON.stringify(a.game.save())));
    assert.strictEqual(c.game.playerView('p0').you.canDouble, false, 'settled at the reveal: used up');
  } finally { a.game.destroy(); b.game.destroy(); c.game.destroy(); }
});

test('"guesses in" counts the people still here, not a leaver\'s guess', () => {
  const { game, room } = mk(4);
  try {
    game.start();
    game.handleSubmit('p0', { number: 5 }); game.handleSubmit('p1', { number: 6 });
    room.players.delete('p1'); game.onPlayerLeft('p1');
    const v = game.hostGameState();
    assert.deepStrictEqual([v.submittedCount, v.totalPlayers], [1, 3]);
  } finally { game.destroy(); }
});

test('a comma after a leading zero, or after more than 3 digits, is a decimal in English too', () => {
  const { parseGuess } = Closest;
  assert.strictEqual(parseGuess('0,785', 'en'), 0.785, 'was 785');
  assert.strictEqual(parseGuess(',785', 'en'), 0.785, 'was 785');
  assert.strictEqual(parseGuess('1234,567', 'en'), 1234.567, 'was 1234567');
  assert.strictEqual(parseGuess('-3,785', 'en'), -3785);
  assert.strictEqual(parseGuess('384,400', 'en'), 384400);
  assert.strictEqual(parseGuess('\u221240', 'en'), -40, 'a typographic minus');
  assert.strictEqual(parseGuess('3\u2019785', 'fr'), 3785, 'the apostrophe an iPhone types');
});

test('the phone lets through every number the TV can read, and stops what it can\'t', () => {
  const { player } = renderer();
  const html = player({ phase: 'cg-guess', gameState: { question: 'x', unit: 'm' }, you: {} });
  const m = /pattern="([^"]+)"/.exec(html);
  assert.ok(m, 'the box has a pattern');
  const re = new RegExp(`^(?:${m[1]})$`, 'v'); // how a browser compiles it
  for (const ok of ['5', '-40', '+5', '3.785', '42,195', '384 400', "3'785", '3\u2019785', '\u221240', '10\u202f080']) {
    assert.ok(re.test(ok), `${ok} can be sent`);
    assert.ok(Number.isFinite(Closest.parseGuess(ok, 'en')), `${ok} is read`);
  }
  for (const no of ['', '-', 'lots', '1e9', '5-3']) assert.ok(!re.test(no), `${no} is stopped on the phone`);
});

test('temperatures (and sub-zero answers) can be typed on an iPhone: a + / − button, without giving the answer away', () => {
  const { game } = mk(2);
  const cg = renderer();
  try {
    game.start();
    const html = (/** @type {any} */ q) => { game.q = q; return cg.player({ phase: 'cg-guess', ...game.playerView('p0') }); };
    assert.match(html({ q: 'At what temperature are °C and °F equal?', answer: -40, unit: '' }), /data-cg-sign/);
    assert.match(html({ q: 'What is the boiling point of water at sea level, in °F?', answer: 212, unit: '°F' }), /data-cg-sign/, 'a positive one too');
    assert.match(html({ q: 'How far below the sea is the lake?', answer: -430, unit: 'm' }), /data-cg-sign/, 'a house question');
    assert.doesNotMatch(html({ q: 'How many keys are on a standard piano?', answer: 88 }), /data-cg-sign/);
  } finally { game.destroy(); }
  // The button flips the sign of what is typed.
  /** @type {Record<string, any>} */ const on = {};
  const input = { value: '40', focus() {}, addEventListener() {} };
  const sign = { addEventListener: (/** @type {string} */ t, /** @type {any} */ fn) => { on[t] = fn; } };
  cg.bind({ querySelector: (/** @type {string} */ s) => (s === '[data-cg-sign]' ? sign : input) });
  on.click(); assert.strictEqual(input.value, '-40');
  on.click(); assert.strictEqual(input.value, '40');
  input.value = ''; on.click(); assert.strictEqual(input.value, '-', 'before typing works as well');
});

test('the reveal shows the winner with time to look, however many play', () => {
  const { host } = renderer();
  for (const n of [1, 2, 6, 12]) {
    const list = Array.from({ length: n }, (_, i) => ({ nickname: 'N' + i, guess: i, off: i, rank: i, exact: !i, gained: 0, double: false }));
    const html = host({ phase: 'cg-reveal', gameState: { question: 'x', result: { answer: 0, unit: '', list } } });
    const delays = [...html.matchAll(/animation-delay:([\d.]+)s/g)].map((m) => +m[1]);
    assert.strictEqual(delays.length, n);
    assert.ok(delays.every((d, i) => !i || d < delays[i - 1]), 'last place first, the winner last');
    assert.ok(delays[0] <= 4, `${n} players: the winner appears ${delays[0]} s into an 8 s screen`);
  }
});

test('facts: no known wrong answers, and no fact asked twice in other words', () => {
  /** @type {any[]} */ const pool = JSON.parse(fs.readFileSync(path.join(ROOT, 'games/data/pools/closest.json'), 'utf8'));
  const only = (/** @type {RegExp} */ re, /** @type {number} */ answer) => {
    assert.deepStrictEqual(pool.filter((q) => re.test(q.q)).map((q) => q.answer), [answer], String(re));
  };
  only(/tall is Taipei 101/, 508);
  only(/tall is Petronas/, 452); // it was in feet
  only(/tall is Trump Tower/, 202); // feet again
  only(/tall is Chrysler/, 319);
  only(/tall is Zifeng/, 450);
  only(/tall is (the )?Empire State/, 443);
  only(/(members of|member states are in) the United Nations/, 193);
  only(/chromosomes are in your/, 46);
  only(/^How many planets.*Solar System/i, 8);
  only(/time ?zones.*Russia/, 11);
  only(/(First World War|World War I) begin/, 1914);
  only(/(World War II) end/, 1945);
  only(/Titanic sink/, 1912);
  only(/iPhone released/, 2007);
  assert.ok(!pool.some((q) => /river thames river/i.test(q.q)));
  assert.ok(!pool.some((q) => /^When was the first official international game played/.test(q.q)), 'which sport?');
});

/** The phone's guess screen, for bind(): the number box, a Double Down button and what the keyboard leaves.
 * @param {string} value */
function numberBox(value) {
  /** @type {Record<string, any>} */ const on = {};
  const listen = (/** @type {string} */ who) => (/** @type {string} */ t, /** @type {any} */ fn) => { on[`${who}.${t}`] = fn; };
  const input = { value, selectionStart: value.length, selectionEnd: value.length, focus() {}, addEventListener: listen('input'),
    setSelectionRange(/** @type {number} */ a, /** @type {number} */ b) { this.selectionStart = a; this.selectionEnd = b; } };
  const dd = { addEventListener: listen('dd') };
  const lock = { getBoundingClientRect: () => ({ bottom: 400 }) };
  const root = { querySelector: (/** @type {string} */ s) => (s === '[data-cg-sign]' ? null : s === '[data-dd]' ? dd : /submit/.test(s) ? lock : input) };
  const page = { document: { activeElement: /** @type {any} */ (input) },
    visualViewport: { offsetTop: 0, height: 640, addEventListener: listen('vv'), removeEventListener() {} } };
  return { input, on, root, page };
}

test('digits from a Persian, Arabic or full-width keyboard count: the box turns them into 0–9, and the TV reads them', () => {
  const { parseGuess } = Closest;
  assert.strictEqual(parseGuess('۴۲', 'en'), 42);
  assert.strictEqual(parseGuess('٣٨٤٬٤٠٠', 'en'), 384400);
  assert.strictEqual(parseGuess('-۳٫۵', 'en'), -3.5);
  assert.strictEqual(parseGuess('４２', 'en'), 42);
  // The phone: its pattern and Send's own check only know 0–9, so the box has to change them as they are typed.
  const { input, on, root, page } = numberBox('۱۲٣٫۵４');
  renderer(page).bind(root, { onCleanup() {} });
  input.selectionStart = input.selectionEnd = 2;
  on['input.input']();
  assert.strictEqual(input.value, '123.54');
  assert.strictEqual(input.selectionStart, 2, 'the caret stays where it was');
});

test('a guess on its way while the room skips the question is not counted on the next one', () => {
  const { game } = mk(3);
  try {
    game.start();
    game.skipQuestion();
    assert.strictEqual(game.handleSubmit('p0', { number: '1912' }, { at: Date.now() - 80 }), false);
    assert.strictEqual(game.guesses.size, 0, 'the new question is still open for them');
    assert.notStrictEqual(game.handleSubmit('p0', { number: '7' }, { at: game.skippedAt + 1500 }), false);
    assert.strictEqual(game.guesses.get('p0'), 7);
  } finally { game.destroy(); }
});

// (Measured on a 360 px phone with the keyboard up and Double Down on offer: "Lock it in" was entirely under it.)
test('typing a guess: "Lock it in" is scrolled out from under the keyboard, and Double Down keeps the keyboard open', () => {
  const { on, root, page } = numberBox('42');
  /** @type {number[]} */ const scrolled = [];
  renderer(page, scrolled).bind(root, { onCleanup() {} });
  on['vv.resize']();
  assert.deepStrictEqual(scrolled, [], 'no keyboard: nothing moves');
  page.visualViewport.height = 340;
  on['vv.resize']();
  assert.deepStrictEqual(scrolled, [72]);
  let kept = 0;
  const press = { preventDefault: () => { kept++; } };
  on['dd.pointerdown'](press);
  assert.strictEqual(kept, 1, 'the box keeps the focus');
  page.document.activeElement = null;
  on['dd.pointerdown'](press); on['vv.resize']();
  assert.strictEqual(kept, 1, 'not typing: an ordinary press');
  assert.strictEqual(scrolled.length, 1);
});

'use strict';
/* One look for every written answer (public/answer-text.js): the normalizer, every game that takes a
 * written answer, and the answer pools shown beside them. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { normalize, typing, keepsMeaning } = require('../../public/answer-text.js');
const library = require('../../games/library');
const house = require('../../games/house');
const deepend = /** @type {any} */ (require('../../games/deepend'));

const load = (/** @type {string} */ n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../games/data/pools', n + '.json'), 'utf8'));
/** What every shown answer looks like. */
const PLAIN = /^[\p{L}\p{M}\p{N}]+( [\p{L}\p{M}\p{N}]+)*$/u;

/** A game with fake players and no timers. @param {string} id @param {number} n @param {(game: any) => void} fn @param {Record<string, any>} [settings] */
function withGame(id, n, fn, settings = {}) {
  const Game = /** @type {any} */ (require('../../games/' + id));
  const players = new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'P' + i, score: 0, connected: true }]));
  const game = new Game({ code: 'TEST', players, settings, highlights: [] }, () => {});
  try { game.start(); fn(game); } finally { game.destroy(); }
}

test('normalize: lower case, no punctuation or emoji, single spaces, accents kept', () => {
  for (const [from, to] of /** @type {[unknown, string][]} */ ([
    ['Don\'t PANIC!!', 'dont panic'], ['don’t', 'dont'], ['  a   big\tmoose \n', 'a big moose'],
    ['New-York/Paris', 'new york paris'], ['wait,what...now', 'wait what now'],
    ['Crème Brûlée', 'crème brûlée'], ['L\'ÉCUREUIL', 'lécureuil'], ['Cre\u0300me', 'crème'],
    ['🍌 banana 👍🏽', 'banana'], ['👩‍👩‍👧', ''], ['1️⃣ beer', '1 beer'], ['!!!', ''], ['', ''], [null, ''], [42, '42'],
    ['Кот!', 'кот'], ['猫。', '猫'], ['गर्मी', 'गर्मी'], ['Salt & Pepper', 'salt and pepper'], ['50%', '50 percent'],
    ['The dock at 3 a.m.', 'the dock at 3 am'], ['U.S.A', 'usa'], ['J. K. Rowling', 'j k rowling'], ['1,776 ft', '1776 ft'], ['1,2,3', '1 2 3'],
    ['New\u200bYork', 'newyork'], ['m²', 'm2'], ['snake_case', 'snake case'], ['R2-D2', 'r2 d2'],
  ])) {
    assert.strictEqual(normalize(from), to, JSON.stringify(from));
    assert.strictEqual(normalize(to), to, `twice is the same: ${to}`);
  }
  assert.strictEqual(normalize('abc def', 4), 'abc', 'cut to length, no space left at the end');
  assert.ok(normalize('a' + '\u0301\u0316\u0317\u0318\u0319\u031c'.repeat(9)).length <= 5, 'no towers of accents');
});

test('typing: the answer box keeps the caret and the space being typed', () => {
  /** Type one character at a time, as a keyboard would. @param {string} s */
  const keys = (s) => { let b = { value: '', caret: 0 }; for (const c of s) b = typing(b.value.slice(0, b.caret) + c + b.value.slice(b.caret), b.caret + c.length, 60); return b.value.trim(); }; // (a space at the end goes when it is sent)
  assert.strictEqual(keys('Don\'t stop, now'), 'dont stop now');
  assert.strictEqual(keys('3 a.m. at the U.S.A.'), '3 am at the usa');
  assert.strictEqual(keys('1,000 geese!!'), '1000 geese');
  assert.strictEqual(keys('well-known  fact'), 'well known fact');
  assert.deepStrictEqual(typing('big ', 4), { value: 'big ', caret: 4 }, 'the space just typed stays');
  assert.deepStrictEqual(typing(' ', 1), { value: '', caret: 0 }, 'nothing starts with a space');
  assert.deepStrictEqual(typing('big! moose', 4), { value: 'big moose', caret: 4 }, 'typed in the middle: the caret stays there');
  assert.deepStrictEqual(typing('biG moose', 3), { value: 'big moose', caret: 3 });
  assert.deepStrictEqual(typing('“Hello, World!” 🌍', 17), { value: 'hello world ', caret: 12 }, 'a paste');
  assert.ok(typing('a%b%c%d%', 8, 10).value.length <= 10, 'never longer than the box allows');
});

for (const [id, phase, get] of /** @type {[string, string, (g: any) => unknown][]} */ ([
  ['quiplash', 'answering', (g) => g.matchups.flatMap((/** @type {any} */ m) => m.answers).find(Boolean)],
  ['fibbage', 'fib-bluff', (g) => g.bluffs.get('p0')],
  ['majority', 'mr-answer', (g) => g.answers.get('p0')],
  ['deepend', 'dd-answer', (g) => g.answers.get('p0')],
  ['imposter', 'imp-clue', (g) => g.clues.get('p0')],
  ['twotruths', 'tt-write', (g) => g.answers.get('p0').text],
  ['telephone', 'tel-write', (g) => g.chains[g.chainFor('p0')].entries[0].content],
])) {
  test(`${id}: a written answer is stored normalized; one with nothing left is refused`, () => withGame(id, 4, (g) => {
    assert.strictEqual(g.phase, phase);
    const before = JSON.stringify(g.playerView('p0').you);
    for (const junk of ['?!…', '🍌🍌', '  ', '']) {
      const r = g.handleSubmit('p0', { text: junk });
      if (id !== 'twotruths') assert.strictEqual(r, false, `${JSON.stringify(junk)} is turned down`);
      assert.strictEqual(JSON.stringify(g.playerView('p0').you), before, 'still to answer');
    }
    g.handleSubmit('p0', { text: '  My UNCLE\'s  Zorb-Ball! 🎉' });
    assert.strictEqual(get(g), 'my uncles zorb ball');
  }));
}

test('Cottage Crush notes are private messages: they keep their punctuation', () => withGame('crush', 4, (g) => {
  g.handleSubmit('p0', { to: 'p1', text: 'Hey, you! 😍' });
  assert.ok(JSON.stringify(g.playerView('p1')).includes('Hey, you! 😍') || JSON.stringify([...(g.notes || [])]).includes('Hey, you! 😍'));
}));

test('Fish Tales: the truth is written like the lies, and a lie that says the same thing is caught', () => withGame('fibbage', 3, (g) => {
  assert.match(g.answer, PLAIN, 'the drawn truth');
  g.answer = normalize('Antoine de Saint-Exupéry');
  for (const same of ['antoine de saint exupery', 'ANTOINE DE SAINT-EXUPÉRY!', 'antoinede saintexupéry']) assert.strictEqual(g.handleSubmit('p0', { text: same }), false, same);
  g.handleSubmit('p0', { text: 'Jules Verne!' }); g.handleSubmit('p1', { text: 'jules  verne' }); g.handleSubmit('p2', { text: 'Victor Hugo' });
  assert.deepStrictEqual(g.options.map((/** @type {any} */ o) => o.text).sort(), ['antoine de saint exupéry', 'jules verne', 'victor hugo']);
}));

test('Fish Tales never draws a truth that normalizing would make wrong (your own facts included)', () => {
  for (const bad of ['3.5', '-40', '8-12 years', '2/2', '$5', 'C++', '212°F', 'f***', '7:30', '.5', '½ cup', 'x_y', '???', '']) assert.strictEqual(keepsMeaning(bad), false, bad);
  for (const ok of ['1,776 ft', 'July 1, 1863', 'STS-107', 'Salt-N-Pepa', 'Hydrogen & Helium', '100%', 'D-Day', '13', 'Pelé', 'St. Helena']) assert.strictEqual(keepsMeaning(ok), true, ok);
  const seen = /** @type {any[]} */ ([]);
  const real = library.drawOne;
  try {
    library.drawOne = /** @type {any} */ ((/** @type {string} */ name, /** @type {any} */ opts) => { seen.push(opts.filter({ answer: '3.5' }), opts.filter({ answer: 'moose' })); return null; });
    withGame('fibbage', 3, (g) => assert.match(g.answer, PLAIN, 'the built-in facts stand in'));
  } finally { library.drawOne = real; }
  assert.deepStrictEqual(seen, [false, true]);
});

test('/admin: a Fish Tales fact whose answer needs its punctuation is refused, with the way to write it', () => {
  const r = require('../../core/admin').addContent('fibbage', { q: 'Pi is about ____.', answer: '3.14' });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /in words/);
});

test('every real answer shown beside a written one survives normalizing', () => {
  /** @type {string[]} */ const bad = [];
  for (const q of load('fibbage')) if (!keepsMeaning(q.answer) || !PLAIN.test(normalize(q.answer))) bad.push('fibbage: ' + q.answer);
  // Odd Duck Out: the secret word stays one of its choices, and no two choices become the same.
  for (const it of load('imposter')) {
    const words = it.words.map((/** @type {string} */ w) => normalize(w));
    if (!words.every((/** @type {string} */ w) => PLAIN.test(w)) || !words.includes(normalize(it.word)) || new Set(words).size !== it.words.length) bad.push(`imposter: ${it.category}: ${it.words}`);
  }
  for (const it of load('telephone')) if (!PLAIN.test(normalize(it.text))) bad.push('telephone: ' + it.text);
  // The Deep End: an answer written the normalized way lands on the same spot of the chart.
  for (const it of load('deepend')) {
    const chart = deepend.chartOf(it);
    it.answers.forEach((/** @type {any[]} */ row, /** @type {number} */ n) => {
      const hit = deepend.lookup(chart, normalize(row[1])), was = deepend.lookup(chart, row[1]);
      if (!PLAIN.test(normalize(row[1])) || !hit || !was || hit.n !== was.n) bad.push(`deepend: ${it.q}: ${row[1]} (${n})`);
    });
  }
  assert.deepStrictEqual(bad, []);
});

test('house rules: a banned word with punctuation is still masked in a normalized answer', () => {
  house._reset();
  try {
    house.get().banned = ['f-word', 'l\'amour'];
    assert.match(house.mask(normalize('the F-Word!')), /^the f★+d$/);
    assert.match(house.mask(normalize('L\'amour toujours')), /^l★+r toujours$/);
  } finally { house._reset(); }
});

test('the phone page loads the rules, and every written-answer box asks for them (notes and numbers do not)', () => {
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(__dirname, '../../public', f), 'utf8');
  const html = read('play.html');
  assert.ok(html.indexOf('/answer-text.js') > html.indexOf('/common.js') && html.indexOf('/answer-text.js') < html.indexOf('/play.js'));
  const boxes = (read('games.js') + read('play.js')).match(/<input name="[^>]*>/g) || [];
  for (const b of boxes) {
    const form = /maxlength="\$\{max\}"|convincing lie/.test(b);
    assert.strictEqual(/ data-answer /.test(b), form, b);
  }
  assert.strictEqual(boxes.filter((b) => / data-answer /.test(b)).length, 2);
});

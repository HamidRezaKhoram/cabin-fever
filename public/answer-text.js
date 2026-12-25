/*
 * One look for every written answer: lower case, letters, numbers and single spaces only. Shared by the
 * games on the server (games/base.js answerText, Fish Tales' truths) and the phone's answer box
 * (public/play.js), so what you type, what is sent and what the TV shows agree. AGPLv3 — see LICENSE.
 */
'use strict';

(function () {
  /** Characters nobody sees (soft hyphen, zero-width marks, emoji variation selectors) and enclosing marks. */
  const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]|[\ufe00-\ufe0f]|\p{Me}/gu;
  /** Apostrophes vanish, so "don't" stays one word (the letter look-alikes phones type are here too). */
  const APOSTROPHES = /['\u2018\u2019\u201b\u02bb\u02bc\u2032`\u00b4\uff07]/g;

  /** Everything but the trimming: other punctuation becomes a space, so words never fuse.
   * @param {string} s */
  function flatten(s) {
    return s.normalize('NFC')
      .replace(INVISIBLE, '').replace(APOSTROPHES, '')
      .replace(/&/g, ' and ').replace(/%/g, ' percent ')
      .replace(/[\p{No}\p{Nl}]/gu, (c) => c.normalize('NFKC')) // m² → m2
      .replace(/(\d),(?=\d{3}(?!\d))/g, '$1') // 1,776 → 1776
      .replace(/(^|[^\p{L}\p{N}.])((?:\p{L}\.){2,}\p{L}?)(?![\p{L}\p{N}])/gu, (_, a, b) => a + b.replace(/\./g, '')) // 3 a.m. → 3 am
      .toLowerCase().normalize('NFC')
      // Accents that don't combine into one letter stay on their letter (a few: no "zalgo" towers).
      .replace(/(\p{L}\p{M}{0,3})\p{M}*/gu, '$1').replace(/(^|[^\p{L}\p{M}])\p{M}+/gu, '$1')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ');
  }

  /** An answer as every screen shows it. '' when there is nothing in it. @param {unknown} s @param {number} [max] */
  function normalize(s, max = Infinity) {
    const t = flatten(String(s == null ? '' : s)).trim();
    return t.length <= max ? t : t.slice(0, max).replace(/[\ud800-\udbff]$/, '').trim();
  }

  /** The answer box while typing: the same rules, but the space just typed stays, and a full stop typed
   * after a letter (or a comma after a digit) simply doesn't appear ("u.s.a." → "usa", "1,000" → "1000").
   * @param {string} value @param {number} caret @param {number} [max] @returns {{ value: string, caret: number }} */
  function typing(value, caret, max = Infinity) {
    const before = flatten(value.slice(0, caret).replace(/(\p{L})\.$/u, '$1').replace(/(\d),$/, '$1')).replace(/^ /, '');
    let after = flatten(value.slice(caret));
    if (!before || before.endsWith(' ')) after = after.replace(/^ /, '');
    const out = (before + after).slice(0, max).replace(/[\ud800-\udbff]$/, '');
    return { value: out, caret: Math.min(before.length, out.length) };
  }

  /** Does a real answer still say the same thing once normalized? Not when the punctuation is part of the
   * fact: 3.5, -40, 8-12, 2/2, $5, C++, 212°F, f***. Fish Tales skips those (write them out instead:
   * "8 to 12 years"). @param {unknown} s */
  function keepsMeaning(s) {
    const t = String(s == null ? '' : s).normalize('NFC');
    if (!normalize(t)) return false;
    if (/[\p{Sc}\p{No}+=*×÷±<>^~°#@√∞|\\[\]{}_]/u.test(t)) return false;
    if (/(^|[\s(])[-\u2212\u2013]\s?\d/.test(t)) return false; // -40
    if (/\d\s*[-\u2212\u2013\u2014/:]\s*\d/.test(t)) return false; // 8-12, 2/2, 3:30
    return !/\d[.,]\d|(^|\s)\.\d/.test(t.replace(/(\d),(?=\d{3}(?!\d))/g, '$1')); // 3.5 (1,776 is fine)
  }

  /** A number typed on a Persian, Arabic, Hindi, Bengali or full-width keyboard, in 0–9 and . , (same length,
   * so a caret keeps its place). @param {string} s */
  function digits(s) {
    return s.replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef\uff10-\uff19]/g, (c) => c.normalize('NFKC').replace(/[^0-9]/, (d) => {
      const n = d.charCodeAt(0);
      return String(n - [0x9e6, 0x966, 0x6f0, 0x660].filter((z) => z <= n)[0]);
    })).replace(/[\u066b\uff0e]/g, '.').replace(/[\u066c\uff0c]/g, ',').replace(/\uff0d/g, '-');
  }

  const api = { normalize, typing, keepsMeaning, digits };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).Rumpus.answerText = api; // (after common.js)
})();

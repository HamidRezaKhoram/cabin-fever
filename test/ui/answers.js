/*
 * Browser checks for written answers: they fill the space they are given (TV and phone), and the phone's
 * answer box takes letters, numbers and spaces only. Part of run.js; on its own against a running server:
 *   BASE_URL=http://localhost:18012 node test/ui/answers.js
 * AGPLv3 — see LICENSE.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DIR = process.env.SNAP_DIR || path.join(__dirname, 'snapshots');
/** A recorded screen, to put made-up answers on. @param {string} game @param {'host' | 'player'} kind @param {string} phase @param {(s: any) => boolean} [ok] */
const recorded = (game, kind, phase, ok = () => true) => {
  const sn = JSON.parse(fs.readFileSync(`${DIR}/${game}.json`, 'utf8')).find((/** @type {any} */ x) => x.kind === kind && x.state.phase === phase && ok(x.state));
  assert.ok(sn, `a recorded ${game} ${kind} ${phase} screen`);
  return sn.state;
};
const SHORT = 'a goose';
const LONG = 'forgetting that the group chat still has my mother in it and also the entire hockey team from years';

/** Draw a state on a page as if the TV had sent it. @param {any} page @param {any} state @param {boolean} [phone] */
async function show(page, state, phone = false) {
  await page.evaluate((/** @type {[any, boolean]} */ [st, isPhone]) => {
    // The pages' top-level `socket` / `me` live in the global lexical scope of classic scripts.
    const sock = new Function('return socket')();
    if (isPhone) {
      new Function('v', 'me = v')({ playerId: st.you.playerId });
      /** @type {HTMLElement} */ (document.getElementById('join-view')).hidden = true;
      /** @type {HTMLElement} */ (document.getElementById('game-view')).hidden = false;
      /** @type {HTMLElement} */ (document.getElementById('react-bar')).hidden = false;
    }
    sock.listeners('room:stateUpdate').forEach((/** @type {(s: any) => void} */ fn) => fn(st));
  }, [state, phone]);
  if (!phone) await page.waitForFunction(() => /** @type {any} */ (window).cfLayoutIdle(), null, { timeout: 10000, polling: 20 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
}
/** Font size (as seen, stage zoom included) and box of each match. @param {any} page @param {string} sel */
const sizes = (page, sel) => page.evaluate((/** @type {string} */ s) => {
  const pv = document.getElementById('phase-view');
  const z = pv ? Number(pv.style.getPropertyValue('--shrink') || 1) : 1;
  return [...document.querySelectorAll(s)].map((e) => ({ px: parseFloat(getComputedStyle(e).fontSize) * z, h: /** @type {HTMLElement} */ (e).offsetHeight, wide: e.scrollWidth - e.clientWidth, tall: e.scrollHeight - e.clientHeight }));
}, sel);
const overflow = (/** @type {any} */ page) => page.evaluate(() => {
  const st = document.getElementById('stage');
  return { x: document.documentElement.scrollWidth - innerWidth, y: st ? st.scrollHeight - st.clientHeight : 0 };
});

// (The pages stay open: run.js reads their code coverage at the end.)
/** @param {{ check: (name: string, fn: () => Promise<void>) => Promise<void>, browser: any, watch: (page: any, who: string) => Promise<any>, BASE: string }} env */
async function answerChecks({ check, browser, watch, BASE }) {
  await check('TV: answers fill their cards and lists (short ones huge, long ones readable), nothing overflows', async () => {
    for (const [width, height] of [[1920, 1080], [1280, 720]]) {
      const tv = await browser.newPage({ viewport: { width, height } });
      await watch(tv, `answers-tv-${height}`);
      await tv.goto(`${BASE}/host`);
      await tv.waitForSelector('.game-menu'); // the page's own room is up: no lobby update can land on the screens below
      const at = `${width}x${height}`;
      const vote = recorded('quiplash', 'host', 'voting');
      vote.gameState.answers = [{ text: SHORT }, { text: LONG }];
      // A prompt that takes two lines (it was one pixel too tall at 720p), then the usual one: the sizes below are for it.
      vote.gameState.prompt = 'What the GPS lady says when you ignore her too many times';
      await show(tv, vote);
      assert.deepStrictEqual(await overflow(tv), { x: 0, y: 0 }, `${at}: a two-line prompt`);
      assert.ok((await sizes(tv, '.vs-text'))[0].px >= height * 0.12, `${at}: a short quip is still huge under it`);
      vote.gameState.prompt = "The worst opening act for a concert";
      await show(tv, vote);
      const [short, long] = await sizes(tv, '.vs-text');
      assert.ok(short.px >= height * 0.13, `${at}: a short quip is huge (${short.px}px)`);
      assert.ok(long.px >= height * 0.055, `${at}: a 100-letter one still reads (${long.px}px)`);
      assert.ok(short.wide <= 1 && long.wide <= 1, `${at}: inside the card`);
      assert.deepStrictEqual(await overflow(tv), { x: 0, y: 0 }, at);
      // A vote coming in patches the screen: the answers keep their size, untouched.
      const touched = await tv.evaluate((/** @type {any} */ st) => {
        const seen = new MutationObserver(() => {});
        document.querySelectorAll('.vs-text').forEach((e) => seen.observe(e, { attributes: true, attributeFilter: ['style'] }));
        new Function('return socket')().listeners('room:stateUpdate').forEach((/** @type {(s: any) => void} */ fn) => fn(st));
        return seen.takeRecords().length;
      }, { ...vote, gameState: { ...vote.gameState, votedCount: 1 } });
      assert.strictEqual(touched, 0, `${at}: a vote doesn't resize the answers`);
      const fish = recorded('fibbage', 'host', 'fib-choose');
      for (const n of [3, 9]) {
        fish.gameState.options = Array.from({ length: n }, (_, i) => ({ index: i, text: ['archery', 'canoe racing', 'goose wrestling'][i % 3] }));
        fish.gameState.round = n; // a new screen
        await show(tv, fish);
        const list = await sizes(tv, 'ol.answers > li');
        assert.ok(list.every((/** @type {any} */ x) => x.px === list[0].px), 'one size for the whole list: the truth doesn\'t stand out');
        assert.ok(list[0].px >= height * 0.05, `${at}: ${n} answers are bigger than the old 4.2% (${list[0].px}px)`);
        assert.deepStrictEqual(await overflow(tv), { x: 0, y: 0 }, `${at}: ${n} answers`);
      }
    }
  });

  await check('phone: answers fill their buttons, the buttons fill the screen, no sideways scroll; an update keeps the sizes', async () => {
    for (const [width, height] of [[390, 760], [360, 640]]) {
      const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
      const p = await ctx.newPage();
      await watch(p, `answers-phone-${width}`);
      await p.goto(`${BASE}/play`);
      const at = `${width}x${height}`;
      const vote = recorded('quiplash', 'player', 'voting', (s) => !s.you.isAuthor && !s.you.voted);
      vote.gameState.prompt = 'The worst first date';
      vote.gameState.answers = [{ text: SHORT }, { text: LONG }];
      await show(p, vote, true);
      const [short, long] = await sizes(p, '.vote-list.fill .vote-btn');
      const base = Math.min(32, Math.max(22, width * 0.064));
      assert.ok(short.px >= base * 1.6, `${at}: a short answer is big (${short.px}px, was ${base}px)`);
      assert.ok(long.px >= Math.floor(base), `${at}: a long one is never smaller than before (${long.px}px)`);
      for (const b of [short, long]) assert.ok(b.h >= 56 && b.wide <= 1 && b.tall <= 1, `${at}: fits its button ${JSON.stringify(b)}`);
      assert.ok((await overflow(p)).x <= 0, `${at}: no sideways scroll`);
      const same = await p.evaluate((/** @type {any} */ st) => {
        const b = [...document.querySelectorAll('.vote-list.fill .vote-btn')];
        const was = b.map((e) => /** @type {HTMLElement} */ (e).style.fontSize);
        st.players = st.players.map((/** @type {any} */ x) => ({ ...x, score: 5 }));
        new Function('return socket')().listeners('room:stateUpdate').forEach((/** @type {(s: any) => void} */ fn) => fn(st));
        return b.every((e, i) => e.isConnected && /** @type {HTMLElement} */ (e).style.fontSize === was[i] && was[i] !== '');
      }, vote);
      assert.ok(same, `${at}: an update keeps the same buttons at the same size`);
    }
  });

  await check('phone: the answer box takes letters, numbers and spaces only (typing, pasting, mid-word, composing)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    await watch(p, 'answers-input');
    await p.goto(`${BASE}/play`);
    await show(p, recorded('quiplash', 'player', 'answering', (s) => !s.you.submitted), true);
    const box = p.locator('.text-form input');
    const now = () => box.evaluate((/** @type {HTMLInputElement} */ e) => [e.value, e.selectionStart]);
    await box.focus();
    await p.keyboard.type('Don\'t PANIC, it\'s 3 a.m.');
    assert.deepStrictEqual(await now(), ['dont panic its 3 am', 19]);
    // In the middle: the caret stays where the player types.
    for (let i = 0; i < 9; i++) await p.keyboard.press('ArrowLeft');
    await p.keyboard.type('!X?');
    assert.deepStrictEqual(await now(), ['dont panic x its 3 am', 13]);
    // A paste / a keyboard suggestion arrives in one go.
    await box.evaluate((/** @type {HTMLInputElement} */ e) => e.select());
    await p.keyboard.insertText('“Crème Brûlée” & 🍌 — 50%!');
    assert.deepStrictEqual((await now())[0].trim(), 'crème brûlée and 50 percent');
    // A keyboard composing a word is left alone until the word is done.
    await box.fill('');
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Input.imeSetComposition', { text: 'Don\'t', selectionStart: 5, selectionEnd: 5 });
    assert.strictEqual((await now())[0], 'Don\'t', 'not rewritten under the keyboard');
    assert.strictEqual(await box.evaluate((/** @type {Element} */ e) => getComputedStyle(e).textTransform), 'lowercase', '(shown in lower case meanwhile)');
    await cdp.send('Input.insertText', { text: 'Don\'t' });
    assert.strictEqual((await now())[0], 'dont');
    // Nothing left: not sent (the form shakes).
    await box.fill('');
    await p.keyboard.type('?!🍌');
    await p.click('.text-form button');
    assert.strictEqual(await p.locator('.text-form button.sent').count(), 0);
  });
}

module.exports = { answerChecks };

if (require.main === module) {
  void (async () => {
    const { chromium } = require('playwright');
    const { suite } = require('../kit/browser');
    const t = suite({ name: 'Answers', shots: process.env.SHOTS || null });
    const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
    await answerChecks({ check: t.check, browser, watch: async (page, who) => t.watch(page, who), BASE: process.env.BASE_URL || 'http://localhost:18012' });
    await t.done();
    await browser.close();
  })();
}

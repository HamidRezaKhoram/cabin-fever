/* The TV page's own bugs from the Dec 24 2026 hunt, on a room of its own with test bots: title cards that
 * outlived their screen, a lost lineup, the wrong game in the description box, a reload mid-question, CLUTCH,
 * the remote on the final scores. Called by run.js. AGPLv3 — see LICENSE. */
'use strict';
const assert = require('node:assert');

/** @param {any} browser @param {string} base @param {(name: string, fn: () => Promise<void>) => Promise<void>} check @param {(p: any, who: string) => any} watch */
module.exports = async function tvPage(browser, base, check, watch) {
  /** A TV with its own room and `bots` players. @param {number} bots @param {any} [settings] */
  const room = async (bots, settings) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const p = await ctx.newPage();
    await watch(p, 'tv-page');
    await p.goto(base + '/host?bots=1');
    await p.waitForSelector('.game-menu');
    await p.evaluate(([/** @type {number} */ n, /** @type {any} */ s]) => {
      const w = /** @type {any} */ (window);
      /** @type {HTMLElement} */ (document.getElementById('start-overlay')).hidden = true;
      w.G = (/** @type {string} */ x) => new Function('return ' + x)();
      const k = w.G('socket');
      if (s) k.emit('host:settings', s);
      k.emit('host:addBots', { count: n, speed: 1 });
    }, [bots, settings]);
    await p.waitForFunction((/** @type {number} */ n) => /** @type {any} */ (window).G('state').players.length === n, bots, { timeout: 15000 });
    return {
      p, close: () => ctx.close(),
      emit: (/** @type {string} */ ev, /** @type {any} */ data) => p.evaluate(([e, d]) => /** @type {any} */ (window).G('socket').emit(e, d), [ev, data]),
      phase: (/** @type {string} */ ph) => p.waitForFunction((/** @type {string} */ x) => /** @type {any} */ (window).G('state').phase === x, ph, { timeout: 15000 }),
    };
  };

  await check('Skip under a title card takes the card away: it never covers the event that is running', async () => {
    const r = await room(3, { tutorial: false });
    try {
      await r.emit('host:startGame', { gameId: 'minigames' });
      await r.p.waitForSelector('.intro-card');
      await r.emit('host:skip');
      await r.phase('mg-play');
      await r.p.waitForFunction(() => !document.querySelector('.intro-card'), null, { timeout: 1000 });
    } finally { await r.close(); }
  });

  await check('End during Storm Watch\'s entrance: no storm and no title card over the menu', async () => {
    const r = await room(5);
    try {
      await r.emit('host:startGame', { gameId: 'storm' });
      await r.p.waitForSelector('.storm-transition');
      await r.emit('host:endGame');
      await r.phase('lobby');
      await r.p.evaluate(() => { const w = /** @type {any} */ (window); w.over = 0; setTimeout(() => { w.watchOver = setInterval(() => { if (document.querySelector('.intro-card, .storm-transition')) w.over++; }, 50); }, 200); });
      await r.p.waitForTimeout(4500); // longer than the 3.4 s its card used to wait
      assert.strictEqual(await r.p.evaluate(() => /** @type {any} */ (window).over), 0);
    } finally { await r.close(); }
  });

  await check('▶ Play on a lineup nobody can play yet keeps the lineup and says why', async () => {
    const r = await room(2);
    try {
      await r.p.evaluate(() => {
        /** @type {HTMLElement} */ (document.querySelector('.game-pick[data-game-id=storm]')).focus();
        /** @type {HTMLElement} */ (document.querySelector('.lineup-add')).click();
        /** @type {HTMLElement} */ (document.querySelector('.lineup-play')).click();
      });
      await r.p.waitForFunction(() => /Needs \d\+ players/.test((document.getElementById('remote-toast') || {}).textContent || ''), null, { timeout: 3000 });
      assert.deepStrictEqual(await r.p.evaluate(() => /** @type {any} */ (window).G('lineup')), ['storm']);
    } finally { await r.close(); }
  });

  await check('a kind-of-game tab: the description box is about the cartridge in the middle', async () => {
    const r = await room(3);
    try {
      await r.p.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.game-pick[data-game-id=trivia]')).focus());
      await r.p.click('[data-act=genre][data-genre=move]');
      await r.p.waitForFunction(() => { const w = /** @type {any} */ (window); const mid = w.G('middleCart')(document.querySelector('.shelf')); const add = /** @type {HTMLElement | null} */ (document.querySelector('.lineup-add')); return mid && add && mid.dataset.gameId !== 'trivia' && add.dataset.id === mid.dataset.gameId; }, null, { timeout: 4000 });
    } finally { await r.close(); }
  });

  await check('a TV reload mid-question goes straight back to the question: no title card over it', async () => {
    const r = await room(3);
    try {
      await r.emit('host:startGame', { gameId: 'closest' });
      await r.p.waitForSelector('.intro-card');
      await r.p.reload();
      await r.p.waitForFunction(() => { const s = new Function('return state')(); return s && s.players; }, null, { timeout: 10000 });
      await r.p.waitForTimeout(700);
      assert.match(await r.p.evaluate(() => new Function('return state.phase')()), /^cg-/, 'still in the game');
      assert.strictEqual(await r.p.locator('.intro-card').count(), 0);
    } finally { await r.close(); }
  });

  await check('the final scores: a last-round comeback gets CLUTCH; the remote\'s first arrow lands on "Choose the next game"', async () => {
    const r = await room(3);
    try {
      const awards = await r.p.evaluate(async () => {
        const w = /** @type {any} */ (window);
        const s0 = structuredClone(w.G('state'));
        const show = (/** @type {any} */ s) => w.G('socket').listeners('room:stateUpdate').forEach((/** @type {any} */ f) => f(s));
        const names = s0.players.map((/** @type {any} */ x) => x.nickname);
        const at = (/** @type {string} */ phase, /** @type {number} */ round, /** @type {number[]} */ sc, /** @type {any} */ extra = {}) => ({ ...s0, phase, players: s0.players.map((/** @type {any} */ x, /** @type {number} */ i) => ({ ...x, score: sc[i] })),
          gameState: { gameId: 'minigames', round, totalRounds: 3, multiplier: 1, stage: 1, mini: 'tug', miniName: 'Tug', rule: 'r', sub: 'go', taps: [], result: { winnerTeam: null, answer: null, rows: names.map((/** @type {string} */ n, /** @type {number} */ i) => ({ nickname: n, value: 3, unit: 'taps', gained: i ? 0 : 1 })) }, ...extra } });
        for (const x of [at('mg-play', 1, [0, 0, 0]), at('mg-result', 1, [300, 200, 100]), at('mg-play', 2, [300, 200, 100]), at('mg-result', 2, [300, 800, 200]),
          at('gameover', 2, [300, 800, 200], { standings: [1, 0, 2].map((i, k) => ({ nickname: names[i], score: [300, 800, 200][i], place: k + 1 })) })]) { show(x); await new Promise((res) => setTimeout(res, 60)); }
        return w.G('lastAwards').map((/** @type {any} */ a) => a.title);
      });
      assert.ok(awards.some((/** @type {string} */ a) => /CLUTCH/i.test(a)), JSON.stringify(awards));
      await r.p.waitForSelector('.next-game-btn');
      await r.p.keyboard.press('ArrowDown');
      assert.ok(await r.p.evaluate(() => !!document.activeElement && document.activeElement.matches('.next-game-btn')));
    } finally { await r.close(); }
  });
};

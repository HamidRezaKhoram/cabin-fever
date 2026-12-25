/* Human-like touches for a Chromium phone page (hasTouch context): the finger stays down and drifts, and the
 * browser itself decides whether that is a tap (touchscreen.tap is instant and never misses).
 *   const human = require('../kit/finger');
 *   const f = await human.finger(page);
 *   await f.press('.herd-lock', { ms: 140, dx: 6, dy: 8, during: async () => { ...a TV update lands now... } });
 */
'use strict';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function finger(page) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 12, radiusY: 14, force: 0.6 }] });
  let last = { x: 0, y: 0 };
  return {
    /** What is on the last spot now. */
    under: () => page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName} ${(el.textContent || '').trim().slice(0, 30)}` : 'nothing'; }, [last.x, last.y]),
    /** The same spot once more, whatever is there now (a double tap). */
    async tapAgain({ ms = 70 } = {}) { await touch('touchStart', last.x, last.y); await sleep(ms); await touch('touchEnd', last.x, last.y); },
    /** Press the middle of an element (string selector or locator). Returns where, or null when it isn't there. */
    async press(target, { ms = 120, dx = 0, dy = 0, during = null } = {}) {
      const loc = (typeof target === 'string' ? page.locator(target) : target).first();
      await loc.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      // Under a fixed bar (the browser calls that "in view"): a person scrolls it clear first.
      await loc.evaluate((el) => {
        const r = el.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (top && !el.contains(top)) window.scrollBy({ top: r.top + r.height / 2 - innerHeight * 0.4, behavior: 'instant' });
      }, null, { timeout: 2000 }).catch(() => {});
      const b = await loc.boundingBox({ timeout: 2000 }).catch(() => null);
      if (!b) return null;
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      last = { x, y };
      await touch('touchStart', x, y);
      if (during) await during();
      const steps = 4;
      for (let i = 1; i <= steps; i++) { await sleep(ms / steps); if (dx || dy) await touch('touchMove', x + (dx * i) / steps, y + (dy * i) / steps); }
      await touch('touchEnd', x + dx, y + dy);
      return { x, y };
    },
  };
}
module.exports = { finger, sleep };

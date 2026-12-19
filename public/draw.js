/* Rumpus touch drawing pad. AGPLv3, see LICENSE. */
'use strict';

(function () {
  const COLORS = ['#111111', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa', '#6d4c41', '#ffffff'];
  const SIZES = [4, 10, 22];
  const W = 480, H = 480;

  /** @typedef {{ color: string, size: number, pts: number[][] }} Stroke */
  /** Strokes of the last keyed pad: a screen rebuilt mid-drawing gets its drawing back. @type {{ key: string, strokes: Stroke[] } | null} */
  let kept = null;
  /** @param {HTMLElement} host @param {string} [key] the same key on a rebuilt screen restores the strokes */
  function drawPad(host, key) {
    host.innerHTML = `
      <canvas class="draw-canvas" width="${W}" height="${H}"></canvas>
      <div class="draw-tools">
        <div class="swatches">${COLORS.map((c, i) =>
          `<button type="button" class="swatch${i === 0 ? ' on' : ''}" data-color="${c}" style="background:${c}" aria-label="color ${c}"></button>`).join('')}</div>
        <div class="draw-row">
          ${SIZES.map((s, i) => `<button type="button" class="size${i === 1 ? ' on' : ''}" data-size="${s}" aria-label="Brush size ${i + 1}"><span style="width:${Math.max(4, s / 1.5)}px;height:${Math.max(4, s / 1.5)}px"></span></button>`).join('')}
          <button type="button" class="tool-btn" data-act="undo">Undo</button>
          <button type="button" class="tool-btn" data-act="clear">Clear</button>
        </div>
      </div>`;
    const canvas = /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));
    const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    let color = COLORS[0];
    let size = SIZES[1];
    /** @type {Stroke[]} */
    const strokes = key && kept && kept.key === key ? kept.strokes : [];
    if (key) kept = { key, strokes };
    /** @type {Stroke | null} */
    let cur = null;

    function redraw() {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, W, H);
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (const s of strokes.concat(cur ? [cur] : [])) {
        g.strokeStyle = s.color;
        g.lineWidth = s.size;
        g.beginPath();
        s.pts.forEach(([x, y], /** @type {number} */ i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        if (s.pts.length === 1) g.lineTo(s.pts[0][0] + 0.1, s.pts[0][1]);
        g.stroke();
      }
    }
    /** @param {PointerEvent} e */
    function pos(e) {
      const r = canvas.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
    }
    // One finger draws: a palm or a second finger touching down used to throw the stroke away and
    // start one that zig-zagged between the two.
    /** @type {number | null} */
    let curId = null;
    /** Strokes wiped by Clear, newest last (Undo brings them back). @type {any[][]} */
    const cleared = [];
    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (cur) return;
      canvas.setPointerCapture(e.pointerId);
      curId = e.pointerId;
      cur = { color, size, pts: [pos(e)] };
      redraw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!cur || e.pointerId !== curId) return;
      e.preventDefault();
      cur.pts.push(pos(e));
      redraw();
    });
    /** @param {PointerEvent} [e] */
    const end = (e) => {
      if (e && e.pointerId !== curId) return;
      if (cur) { strokes.push(cur); cur = null; curId = null; redraw(); }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

    /** @type {HTMLElement} */ (host.querySelector('.draw-tools')).addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('button') : null);
      if (!b) return;
      if (b.dataset.color) {
        color = b.dataset.color;
        host.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === b));
      } else if (b.dataset.size) {
        size = Number(b.dataset.size);
        host.querySelectorAll('.size').forEach((x) => x.classList.toggle('on', x === b));
      } else if (b.dataset.act === 'undo') {
        if (strokes.length) strokes.pop(); else if (cleared.length) strokes.push(.../** @type {any[]} */ (cleared.pop()));
        redraw();
      } else if (b.dataset.act === 'clear') {
        // Clear sits next to Undo: a mis-tap is undoable.
        if (strokes.length) cleared.push(strokes.splice(0));
        redraw();
      }
    });
    redraw();
    return {
      // An active first stroke counts: tapping Done mid-stroke must not ask "Submit a blank drawing?".
      isEmpty: () => strokes.length === 0 && !cur,
      toDataURL: (/** @type {number} [size] */ size) => {
        end();
        if (!size) return canvas.toDataURL('image/jpeg', 0.72);
        const c = document.createElement('canvas');
        c.width = c.height = size;
        /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).drawImage(canvas, 0, 0, size, size);
        return c.toDataURL('image/jpeg', 0.8);
      },
      clear: () => { strokes.length = 0; redraw(); },
    };
  }

  window.Rumpus.drawPad = drawPad;
})();

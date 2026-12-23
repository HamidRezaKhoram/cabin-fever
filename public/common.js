/* Rumpus shared client helpers. AGPLv3, see LICENSE. */
'use strict';

window.Rumpus = /** @type {RumpusNS} */ (/** @type {unknown} */ (Object.assign(window.Rumpus || {}, (function () {
  // Escape text for HTML (text and double-quoted attributes). Same output as the old
  // `div.textContent = s; div.innerHTML` + `"` → `&quot;` (the HTML serializer escapes & < > and the
  // no-break space; `'` was never escaped), without making an element per call.
  /** @type {Record<string, string>} */
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\u00a0': '&nbsp;' };
  const ESC_RE = /[&<>"\u00a0]/g;
  /** @param {unknown} s */
  function esc(s) {
    return String(s == null ? '' : s).replace(ESC_RE, (c) => ESC[c]);
  }

  /** Read (one argument) or write (two) a JSON value in localStorage. @param {string} key @param {any} [val] */
  function store(key, val) {
    try {
      if (val === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
      if (val === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { return null; }
    return val;
  }

  // Tiny WebAudio synth — no audio files, works offline.
  /** @type {AudioContext | null} */
  let ctx = null;
  let muted = !!store('rumpus.muted');
  /** @param {number} freq @param {number} dur @param {OscillatorType} [type] @param {number} [vol] @param {number} [delay] */
  function tone(freq, dur, type = 'sine', vol = 0.15, delay = 0) {
    if (muted) return;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') void ctx.resume();
      const t = ctx.currentTime + delay;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
    } catch (e) { /* audio unavailable */ }
  }
  /** @type {Record<string, () => void>} */
  const fallbackSfx = {
    join: () => { tone(660, 0.12, 'triangle'); tone(990, 0.15, 'triangle', 0.12, 0.1); },
    phase: () => { tone(523, 0.15, 'triangle'); tone(784, 0.25, 'triangle', 0.12, 0.12); },
    tick: () => tone(1200, 0.05, 'square', 0.05),
    reveal: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'triangle', 0.12, i * 0.09)); },
    win: () => { [523, 659, 784, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, 'square', 0.07, i * 0.12)); },
    thunder: () => { tone(55, 1.2, 'sawtooth', 0.12); tone(40, 1.6, 'sine', 0.15, 0.05); },
  };
  // Prefer the music engine's sfx bus (volume slider) when it's loaded (TV). On the TV, stay silent
  // before PRESS START rather than opening a second AudioContext (a player can join on the title screen).
  const sfx = new Proxy({}, {
    get: (_, k) => () => {
      const m = window.Rumpus.music;
      if (m) {
        if (m.isEnabled()) return m.sfx[k] && m.sfx[k]();
        return;
      }
      const f = fallbackSfx[String(k)];
      return f && f();
    },
  });
  /** @param {boolean} m */
  function setMuted(m) { muted = m; store('rumpus.muted', m); }
  function isMuted() { return muted; }

  // Countdown helper: updates every element matching selector with seconds left.
  /** The countdown that is running (or just finished) — the same endsAt + selector on a re-render is a
   * no-op: no new interval, no cleared/re-set timer, just the text refreshed if morph replaced it.
   * @type {{ endsAt: number, selector: string, onTick?: (left: number) => void, timer: number | null, done: boolean, last: number | null } | null} */
  let cd = null;
  /** @param {number | null | undefined} endsAt @param {string} selector @param {(left: number) => void} [onTick] */
  function countdown(endsAt, selector, onTick) {
    if (endsAt && cd && cd.endsAt === endsAt && cd.selector === selector) {
      cd.onTick = onTick;
      const left = Math.max(0, Math.ceil((endsAt - time.now()) / 1000));
      document.querySelectorAll(selector).forEach((e) => { e.textContent = left + 's'; e.classList.toggle('urgent', left <= 5); });
      return;
    }
    if (cd && cd.timer != null) clearInterval(cd.timer);
    cd = null;
    const els = () => document.querySelectorAll(selector);
    // No clock on this screen: say so once (the TV's hurry music stayed on into a timerless scoreboard).
    if (!endsAt) { els().forEach((e) => { e.textContent = ''; }); if (onTick) onTick(0); return; }
    const st = { endsAt, selector, onTick, timer: /** @type {number | null} */ (null), done: false, last: /** @type {number | null} */ (null) };
    cd = st;
    const tick = () => {
      // Server time (a phone whose clock is a few seconds off still shows the right countdown).
      const left = Math.max(0, Math.ceil((endsAt - time.now()) / 1000));
      els().forEach((e) => { e.textContent = left + 's'; e.classList.toggle('urgent', left <= 5); });
      if (left !== st.last && st.onTick) st.onTick(left);
      st.last = left;
      if (left <= 0) {
        st.done = true;
        if (st.timer != null) { clearInterval(st.timer); st.timer = null; }
      }
    };
    tick();
    if (!st.done) st.timer = setInterval(tick, 250);
  }

  // Avatar <img> for a nickname, looked up in the latest room state.
  /** @type {{ players?: any[] } | null} latest room state (avatars by nickname) */
  let lastState = null;
  /** @param {any} s */
  function setState(s) { lastState = s; }
  /** The latest room state this page got (a bind() that runs a timer reads the current clock here). */
  function getState() { return /** @type {any} */ (lastState); }
  // A player's picture: their own drawing if they made one, else their pixel animal.
  /** @param {{ look?: any, avatar?: number } | null | undefined} p */
  function playerUrl(p) {
    if (p && p.look && window.Rumpus.avatarMaker) return window.Rumpus.avatarMaker.url(p.look);
    return window.Rumpus.sprites ? window.Rumpus.sprites.avatarUrl(p ? p.avatar : 0) : '';
  }
  /** @param {{ look?: any, avatar?: number } | null | undefined} p @param {string} [cls] */
  function playerImg(p, cls = 'avatar') {
    if (!p) return '';
    return `<img class="${cls}" src="${playerUrl(p)}" alt="">`;
  }
  /** @param {string | null | undefined} nickname @param {string} [cls] */
  function av(nickname, cls = 'avatar tiny') {
    if (!lastState) return '';
    const p = (lastState.players || []).find((x) => x.nickname === nickname);
    return p ? playerImg(p, cls) : '';
  }

  /** Picture URL for a player by nickname (canvas games draw avatars themselves). @param {string} nickname */
  function avUrl(nickname) {
    const p = lastState && (lastState.players || []).find((/** @type {any} */ x) => x.nickname === nickname);
    return p ? playerUrl(p) : '';
  }

  /** Points with their sign: +300, −200 (never "+-200"). @param {number} n */
  function signed(n) {
    return n < 0 ? '−' + Math.abs(n) : '+' + n;
  }

  /** @param {{ nickname: string, gained: number }[] | null | undefined} list */
  function scoredList(list) {
    if (!list || !list.length) return '';
    return '<ul class="scored-list">' +
      list.map((s) => `<li class="correct">${av(s.nickname)} ${esc(s.nickname)} ${signed(s.gained)}</li>`).join('') + '</ul>';
  }

  /** Focus/caret/selection/scroll of the focused element inside `target` (to survive a forced replacement).
   * @typedef {{ el: HTMLElement, steps: { key: string | null, index: number }[], id: string, tag: string,
   *   value: string | null, checked: boolean | null,
   *   sel: { start: number | null, end: number | null, direction: string | null },
   *   scrollTop: number, scrollLeft: number }} FocusState */
  /** Classes owned by pointer/hold/send feedback (not by the server's HTML): keep them across a morph so
   * a redraw doesn't kill a live animation or feedback state. */
  const EPHEMERAL_CLASSES = new Set(['tap', 'nope', 'sent', 'holding', 'peek', 'pop', 'hit']);
  /** Boolean/value state a `data-local` element owns itself (the user's check/selection/value/open). */
  const LOCAL_ATTRS = new Set(['value', 'checked', 'selected', 'open']);

  // Update `target`'s children to match `html` in place: unchanged nodes are
  // kept, so running CSS animations don't restart (no stutter/flicker) and
  // focused inputs keep what the user typed. `html` may be a parsed Node
  // (DocumentFragment) when the caller already parsed it (controlsOf).
  /** @param {Element} target @param {string | Node} html */
  function morph(target, html) {
    const focus = captureFocus(target);
    if (typeof html !== 'string') {
      morphChildren(target, html, false);
      restoreFocus(target, focus);
      return;
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    morphChildren(target, tpl.content, false);
    restoreFocus(target, focus);
  }
  /** @param {Element} target @returns {FocusState | null} */
  function captureFocus(target) {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !target.contains(active)) return null;
    /** @type {{ key: string | null, index: number }[]} */
    const steps = [];
    for (let n = /** @type {Node | null} */ (active); n && n !== target; n = n.parentNode) {
      const p = n.parentNode;
      if (!p) break;
      steps.unshift({
        key: n.nodeType === 1 ? /** @type {Element} */ (n).getAttribute('data-key') : null,
        index: [...p.childNodes].indexOf(/** @type {ChildNode} */ (n)),
      });
    }
    /** @type {{ start: number | null, end: number | null, direction: string | null }} */
    const sel = { start: null, end: null, direction: null };
    try {
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        sel.start = active.selectionStart;
        sel.end = active.selectionEnd;
        sel.direction = active.selectionDirection;
      }
    } catch (e) { /* an input type without a text selection */ }
    /** @type {string | null} */
    let value = null;
    /** @type {boolean | null} */
    let checked = null;
    if (active instanceof HTMLInputElement) {
      if (active.type === 'checkbox' || active.type === 'radio') checked = active.checked;
      else value = active.value;
    } else if (active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) {
      value = active.value;
    }
    return {
      el: active, steps, id: active.id, tag: active.tagName, value, checked, sel,
      scrollTop: active.scrollTop, scrollLeft: active.scrollLeft,
    };
  }
  /** Find the new node for a replaced focused node: by id, else by its keyed/index path. @param {Element} target @param {FocusState} f @returns {Element | null} */
  function focusTarget(target, f) {
    if (f.id) {
      const byId = target.ownerDocument.getElementById(f.id);
      if (byId && target.contains(byId)) return byId;
    }
    /** @type {Node | null} */
    let cur = target;
    for (const st of f.steps) {
      if (!cur) return null;
      /** @type {Node | null} */
      let next = null;
      if (st.key != null) {
        for (const c of cur.childNodes) if (c.nodeType === 1 && /** @type {Element} */ (c).getAttribute('data-key') === st.key) { next = c; break; }
      }
      if (!next) next = cur.childNodes[st.index] || null;
      cur = next;
    }
    return cur && cur.nodeType === 1 ? /** @type {Element} */ (cur) : null;
  }
  /** @param {Element} target @param {FocusState | null} f */
  function restoreFocus(target, f) {
    if (!f) return;
    const replaced = !f.el.isConnected;
    const box = replaced ? focusTarget(target, f) : f.el;
    if (!(box instanceof HTMLElement)) return;
    const stillFocused = !replaced && document.activeElement === box;
    if (!stillFocused) {
      try { box.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
    }
    if (stillFocused) return;
    if (replaced) {
      const value = f.value;
      if (value !== null && (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement || box instanceof HTMLSelectElement)) {
        if (!(box instanceof HTMLInputElement && (box.type === 'checkbox' || box.type === 'radio'))) {
          try { box.value = value; } catch (e) { /* a file input can't take a programmatic value */ }
        }
      }
      const checked = f.checked;
      if (checked !== null && box instanceof HTMLInputElement) box.checked = checked;
    }
    const start = f.sel.start, end = f.sel.end;
    try {
      if (start !== null && end !== null && (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement)) {
        box.setSelectionRange(start, end, /** @type {'forward' | 'backward' | 'none' | undefined} */ (f.sel.direction || undefined));
      }
    } catch (e) { /* an input type without a text selection */ }
    if (f.scrollTop || f.scrollLeft) { box.scrollTop = f.scrollTop; box.scrollLeft = f.scrollLeft; }
  }
  /** Server classes plus any transient feedback classes still on the old node. @param {Element} ex @param {Element} ey */
  function mergedClass(ex, ey) {
    const server = ey.getAttribute('class');
    const serverTokens = server == null ? [] : server.split(/\s+/).filter(Boolean);
    const tokens = [...serverTokens];
    const old = (ex.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    for (const t of old) if (EPHEMERAL_CLASSES.has(t) && !tokens.includes(t)) tokens.push(t);
    return tokens.length ? tokens.join(' ') : null;
  }
  /** Replace a mismatched node, carrying the layout-owned text fit across it. @param {Node} x @param {Node} y */
  function replaceNode(x, y) {
    if (x instanceof HTMLElement && y instanceof HTMLElement) {
      const fit = x.getAttribute('data-fit');
      if (fit !== null && !y.hasAttribute('data-fit')) y.setAttribute('data-fit', fit);
      if (x.style.fontSize && !y.style.fontSize) y.style.fontSize = x.style.fontSize;
    }
    if (x.parentNode) x.parentNode.replaceChild(y, x);
  }
  /** Children are matched by position, except elements with a `data-key`: those are matched by key
   * (moved, not rebuilt), so a list that drops its first item keeps the rest animating.
   * Moves restart CSS animations, so obsolete children are removed first and a survivor already at its
   * target position is never passed to insertBefore.
   * `data-live` nodes keep their children, classes, attributes and local data. `data-local` nodes own
   * their checked/selected/value/open state. `<details open>` stays open unless the new HTML sets it.
   * @param {Node} a @param {Node} b @param {boolean} local */
  function morphChildren(a, b, local) {
    const bn = [...b.childNodes];
    /** @type {Map<string, Element[]>} */
    const keyed = new Map();
    /** @type {Element[]} */
    const oldKeyed = [];
    for (const c of a.childNodes) {
      if (c.nodeType !== 1) continue;
      const el = /** @type {Element} */ (c);
      if (!el.hasAttribute('data-key')) continue;
      oldKeyed.push(el);
      const k = el.getAttribute('data-key');
      if (k == null) continue;
      const list = keyed.get(k);
      if (list) list.push(el); else keyed.set(k, [el]);
    }
    /** @type {Set<string>} */
    const wantedKeys = new Set();
    for (const n of bn) if (n.nodeType === 1) {
      const k = /** @type {Element} */ (n).getAttribute('data-key');
      if (k != null) wantedKeys.add(k);
    }
    // Keyed children that are gone go first, so the survivors don't all have to move past them.
    for (const c of oldKeyed) {
      const k = c.getAttribute('data-key');
      if (k == null || !wantedKeys.has(k)) c.remove();
    }
    const oldChildren = [...a.childNodes];
    /** @type {Set<Node>} */
    const usedOld = new Set();
    /** @type {{ node: Node, y: Node }[]} */
    const desired = [];
    for (let i = 0; i < bn.length; i++) {
      const y = bn[i];
      const key = y.nodeType === 1 ? /** @type {Element} */ (y).getAttribute('data-key') : null;
      if (key != null) {
        const q = keyed.get(key);
        const m = q && q.length ? /** @type {Element} */ (q.shift()) : null;
        if (m && !usedOld.has(m)) { usedOld.add(m); desired.push({ node: m, y }); } else desired.push({ node: y, y });
        continue;
      }
      const x = oldChildren[i];
      // An unkeyed node never takes over a keyed one (that would drop its key and rebuild it later).
      if (x && !usedOld.has(x) && !(x.nodeType === 1 && /** @type {Element} */ (x).hasAttribute('data-key'))) {
        usedOld.add(x); desired.push({ node: x, y });
      } else desired.push({ node: y, y });
    }
    // Remove obsolete nodes first: an obsolete unkeyed sibling in front of keyed survivors must not
    // make the survivors move (moving one restarts its CSS animation).
    for (const x of oldChildren) if (!usedOld.has(x)) x.remove();
    /** @type {Node | null} */
    let cursor = a.firstChild;
    for (const { node, y } of desired) {
      if (node === cursor) cursor = node.nextSibling;
      else a.insertBefore(node, cursor);
      if (node !== y) morphNode(node, y, local);
    }
  }
  /** @param {Node} x @param {Node} y @param {boolean} local */
  function morphNode(x, y, local) {
    if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName) { replaceNode(x, y); return; }
    if (x.nodeType === 3 || x.nodeType === 8) {
      const tx = /** @type {CharacterData} */ (x), ty = /** @type {CharacterData} */ (y);
      if (tx.nodeValue !== ty.nodeValue) tx.nodeValue = ty.nodeValue;
      return;
    }
    if (x.nodeType !== 1) return;
    const ex = /** @type {Element} */ (x), ey = /** @type {Element} */ (y);
    // data-live: the 30 fps clock or a game's bind() owns the children, classes, volatile attributes,
    // local data and form state — leave the node completely to them (server HTML must not strip them).
    if (ex.hasAttribute('data-live')) return;
    const nodeLocal = local || ex.hasAttribute('data-local') || ey.hasAttribute('data-local');
    // Text sized by fit() (data-fit + its inline font size) keeps that size: the layout code owns it,
    // not the HTML. Dropping it made every small update re-fit the whole TV screen (feel-plan.md).
    const fitted = ex.hasAttribute('data-fit') ? /** @type {HTMLElement} */ (ex).style.fontSize : '';
    for (const at of [...ex.attributes]) {
      if (at.name === 'class' || ey.hasAttribute(at.name)) continue;
      if (fitted && (at.name === 'data-fit' || at.name === 'style')) continue;
      if (nodeLocal && LOCAL_ATTRS.has(at.name)) continue;
      // A user-opened <details> stays open when the server's HTML doesn't mention `open`.
      if (ex.nodeName === 'DETAILS' && at.name === 'open') continue;
      ex.removeAttribute(at.name);
    }
    for (const at of [...ey.attributes]) {
      if (at.name === 'class') continue;
      if (nodeLocal && LOCAL_ATTRS.has(at.name)) continue;
      if (ex.getAttribute(at.name) !== at.value) ex.setAttribute(at.name, at.value);
    }
    const nextClass = mergedClass(ex, ey);
    if (nextClass == null) { if (ex.hasAttribute('class')) ex.removeAttribute('class'); }
    else if (ex.getAttribute('class') !== nextClass) ex.setAttribute('class', nextClass);
    if (fitted && !/** @type {HTMLElement} */ (ex).style.fontSize) /** @type {HTMLElement} */ (ex).style.fontSize = fitted;
    // Once the user has touched a control, its attributes no longer drive its live state:
    // keep checkboxes and dropdown choices in step with what the server says (unless data-local).
    if (!nodeLocal) {
      const input = ex.nodeName === 'INPUT' ? /** @type {HTMLInputElement} */ (ex) : null;
      if (input && input.checked !== ey.hasAttribute('checked') && (input.type === 'checkbox' || input.type === 'radio')) input.checked = ey.hasAttribute('checked');
      const option = ex.nodeName === 'OPTION' ? /** @type {HTMLOptionElement} */ (ex) : null;
      if (option && option.selected !== ey.hasAttribute('selected') && ey.parentNode && ey.parentNode.querySelector('option[selected]')) option.selected = ey.hasAttribute('selected');
    }
    if (ex.nodeName === 'CANVAS' || ex.nodeName === 'TEXTAREA' || ey.hasAttribute('data-live')) return;
    morphChildren(ex, ey, nodeLocal);
  }

  // Fit-to-fill: grow text until it fills its box (up to maxLines / max size),
  // so short prompts become big and long ones still fit. TV "10-foot" rule:
  // size relative to screen height, never below ~28px at 1080p.
  /** A hidden box that only lays out itself (CSS containment): fit() measures a copy of the text in it,
   * so each step of the search costs one tiny layout instead of a layout of the whole TV screen
   * (the TV's biggest cost on a slow CPU: Cottage Lab profile, docs/future-features/feel-plan.md). */
  /** @type {HTMLDivElement | null} */
  let measureBox = null;
  function box() {
    if (!measureBox || !measureBox.isConnected) {
      measureBox = document.createElement('div');
      measureBox.setAttribute('aria-hidden', 'true');
      // Fixed size + overflow clip + contain:strict = a layout root: changing the copy re-lays out only this box.
      measureBox.style.cssText = 'position:fixed;left:-20000px;top:0;width:4000px;height:4000px;overflow:hidden;visibility:hidden;contain:strict;pointer-events:none;';
      document.body.appendChild(measureBox);
    }
    return measureBox;
  }
  const COPY = ['fontFamily', 'fontWeight', 'fontStyle', 'letterSpacing', 'wordSpacing', 'textTransform', 'whiteSpace', 'wordBreak', 'overflowWrap', 'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom', 'borderLeftWidth', 'borderRightWidth', 'borderLeftStyle', 'borderRightStyle', 'textIndent'];
  /** The font size that fills `el`'s box (searched on the hidden copy; `el` itself isn't touched).
   * `max`/`min` are shares of the screen height, `maxPx`/`minPx` the same in px; `maxHeight` (px) also caps
   * the height the text may take, padding included.
   * @param {HTMLElement} el @param {{ max?: number, min?: number, maxLines?: number, maxPx?: number, minPx?: number, maxHeight?: number }} [opts] @returns {number} */
  function fitSize(el, { max = 0.14, min = 0.032, maxLines = 4, maxPx, minPx, maxHeight = Infinity } = {}) {
    const vh = window.innerHeight;
    let lo = Math.round(minPx || vh * min), hi = Math.round(maxPx || vh * max), best = lo;
    const width = el.clientWidth || (el.parentElement ? el.parentElement.clientWidth : 0);
    const cs = getComputedStyle(el);
    // The copy: same text, same font settings, same width; line height kept as a ratio of the size.
    const lhRatio = (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25) / (parseFloat(cs.fontSize) || 16);
    const m = box();
    let c = /** @type {HTMLElement} */ (el.cloneNode(true));
    if (el.tagName === 'BUTTON') { // a button centres its text in a box of its own: measure it in a plain one
      c = document.createElement('div');
      c.className = el.className;
      c.innerHTML = el.innerHTML;
    }
    c.removeAttribute('id');
    for (const k of COPY) /** @type {any} */ (c.style)[k] = /** @type {any} */ (cs)[k];
    // Spacing given in em grows with the font: computed values are px at today's size, so pass them on
    // as a ratio (as px they'd stay small while the search tries big sizes, and the fit would overshoot).
    const fs0 = parseFloat(cs.fontSize) || 16;
    for (const k of /** @type {const} */ (['letterSpacing', 'wordSpacing'])) {
      const v = parseFloat(/** @type {any} */ (cs)[k]);
      /** @type {any} */ (c.style)[k] = Number.isFinite(v) ? `${v / fs0}em` : 'normal';
    }
    c.style.display = 'block'; c.style.margin = '0'; c.style.lineHeight = String(lhRatio);
    // Same box as the real one: border-box at its full width, so clientWidth/scrollWidth mean the same.
    c.style.boxSizing = 'border-box'; c.style.width = (el.offsetWidth || width) + 'px'; c.style.height = 'auto'; c.style.minHeight = '0'; c.style.maxHeight = 'none'; c.style.overflow = 'visible';
    // Never so big that a word has to be broken (the real element may still break one at the smallest size).
    c.style.overflowWrap = 'normal';
    m.textContent = ''; m.appendChild(c);
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      c.style.fontSize = mid + 'px';
      const lines = Math.round(c.scrollHeight / (mid * lhRatio));
      if (c.scrollWidth <= c.clientWidth + 1 && lines <= maxLines && c.scrollHeight <= maxHeight) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    m.textContent = '';
    return best;
  }
  /** One font size for a whole list (its items sized in em): the biggest, from its own size up to `maxPx`,
   * at which the list is no taller than `maxHeight` and no item is wider than its box. Searched on a hidden
   * copy, like fitSize; `cls` gives the copy the ancestor classes its CSS rules need.
   * @param {HTMLElement} el @param {{ maxHeight: number, maxPx: number, cls?: string }} opts @returns {number} */
  function fillSize(el, { maxHeight, maxPx, cls = '' }) {
    let lo = Math.floor(parseFloat(getComputedStyle(el).fontSize) || 16), hi = Math.floor(maxPx), best = 0;
    const width = el.parentElement ? el.parentElement.clientWidth : el.offsetWidth;
    const wrap = document.createElement('div');
    wrap.className = cls + ' fit-copy';
    wrap.style.width = width + 'px';
    const c = /** @type {HTMLElement} */ (el.cloneNode(true));
    c.style.margin = '0';
    wrap.appendChild(c);
    const m = box();
    m.textContent = ''; m.appendChild(wrap);
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      c.style.fontSize = mid + 'px';
      const ok = c.scrollHeight <= maxHeight && c.scrollWidth <= c.clientWidth + 1
        && [...c.children].every((k) => k.scrollWidth <= k.clientWidth + 1);
      if (ok) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    m.textContent = '';
    return best;
  }
  /** @param {HTMLElement} el @param {{ max?: number, min?: number, maxLines?: number }} [opts] */
  function fit(el, opts) {
    if (el && el.isConnected) el.style.fontSize = fitSize(el, opts) + 'px';
  }
  /** @param {Element | null} root */
  function fitAll(root) {
    if (!root) return;
    // All sizes first, then all writes: a write between two reads would force a whole-page layout each.
    const els = /** @type {HTMLElement[]} */ ([...root.querySelectorAll('[data-fit]:not([data-fit="fill"])')]).filter((el) => el.isConnected);
    const sizes = els.map((el) => {
      // data-fit="max size, max lines, max height" (sizes as shares of the screen height).
      const [max, lines, tall] = (el.dataset.fit || '').split(',').map(Number);
      return fitSize(el, { max: max || 0.14, maxLines: lines || 4, maxHeight: tall ? tall * window.innerHeight : undefined });
    });
    els.forEach((el, i) => { el.style.fontSize = sizes[i] + 'px'; });
  }

  /**
   * Typed event delegation: the closest element matching `sel` from an event target.
   * @param {EventTarget | null} target @param {string} sel
   * @returns {HTMLButtonElement | null} (buttons, links, inputs — anything with dataset/disabled)
   */
  /** Image URL of a QR code: the server draws it (/qr.svg), the browser build draws it in the page.
   * @param {string} text */
  function qrSrc(text) {
    const C = /** @type {any} */ (window).CABIN;
    return C && C.qrDataUrl ? C.qrDataUrl(text) : '/qr.svg?data=' + encodeURIComponent(text);
  }

  /** @param {EventTarget | null} target @param {string} sel */
  function hit(target, sel) {
    const el = target instanceof Element ? target.closest(sel) : null;
    return /** @type {HTMLButtonElement | null} */ (el);
  }

  // Per-game renderers: { host(state) -> html, player(state) -> html, bind(root, api) }
  /** @type {Record<string, any>} */
  const games = {};
  /** @param {string} id @param {any} impl */
  function register(id, impl) { games[id] = impl; }

  // Server clock (NTP-style): the ping with the shortest round trip gives the best offset.
  // Rhythm games timestamp taps with time.now() so Wi-Fi jitter never affects judging.
  const time = (() => {
    let offset = 0;
    /** @type {{ rtt: number, off: number }[]} */
    let samples = [];
    let started = false;
    /** @param {{ emit(ev: string, ack: (srv: unknown) => void): void }} sock */
    function ping(sock) {
      const t0 = Date.now();
      sock.emit('time:ping', (/** @type {unknown} */ srv) => {
        const t1 = Date.now();
        if (typeof srv !== 'number') return;
        samples.push({ rtt: t1 - t0, off: srv - (t0 + t1) / 2 });
        samples = samples.slice(-10);
        offset = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
      });
    }
    return {
      /** @param {{ emit(ev: string, ack: (srv: unknown) => void): void, on(ev: string, fn: () => void): void }} sock */
      sync(sock) {
        if (started) return;
        started = true;
        const burst = () => { for (let i = 0; i < 6; i++) setTimeout(() => ping(sock), i * 120); };
        burst();
        sock.on('connect', () => { samples = []; burst(); });
        const again = () => { ping(sock); setTimeout(again, 15000); };
        setTimeout(again, 15000);
      },
      now: () => Date.now() + offset,
      offset: () => offset,
      rtt: () => (samples.length ? Math.min(...samples.map((x) => x.rtt)) : null),
    };
  })();

  // Haptics: a buzz you can feel on every tap. Android vibrates; iPhones (no vibrate API) get the
  // system "tick" by flipping a hidden switch control (Safari 17.4+ plays a haptic for it).
  /** @type {HTMLLabelElement | null} */
  let iosSwitch = null;
  /** Input types that take typed text (not checkboxes, radios, ranges or other non-text controls). */
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'number', 'password', 'tel', 'url']);
  /** A real, visible text-entry control (not a hidden control, checkbox, radio or non-text input). @param {Element | null} el */
  function isTextEntry(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hidden || el.closest('[hidden]') || el.closest('.haptic-switch')) return false;
    if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type))) return false;
    if (el.getClientRects().length === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }
  /** @param {number | number[]} pattern ms (or on/off pattern) */
  function haptic(pattern) {
    try {
      if (navigator.vibrate) { navigator.vibrate(pattern); return; }
      if (!/iP(hone|ad|od)/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent))) return;
      if (!iosSwitch) {
        iosSwitch = document.createElement('label');
        iosSwitch.className = 'haptic-switch';
        iosSwitch.setAttribute('aria-hidden', 'true');
        iosSwitch.innerHTML = '<input type="checkbox" switch tabindex="-1">';
        document.body.appendChild(iosSwitch);
      }
      // Flipping the switch moves the focus to it: with a text field open, that closed the keyboard on
      // the first touch of "Send" and the answer didn't go (it went on the second tap). While typing,
      // no tick (the keyboard clicks on its own); otherwise the focus is put back where it was, and
      // the hidden switch is blurred when there was nothing to go back to.
      const tick = () => {
        const was = document.activeElement;
        if (!iosSwitch || isTextEntry(was) || (was instanceof HTMLSelectElement)) return;
        iosSwitch.click();
        const now = document.activeElement;
        if (was instanceof HTMLElement && was !== document.body && was.isConnected && was !== now && !iosSwitch.contains(was)) {
          was.focus({ preventScroll: true });
        }
        const after = document.activeElement;
        if (after instanceof HTMLElement && iosSwitch.contains(after)) after.blur(); // never leave the hidden switch focused

      };
      tick();
      // A "double" buzz for a miss.
      if (Array.isArray(pattern) && pattern.length > 2) setTimeout(tick, (pattern[0] || 0) + (pattern[1] || 0));
    } catch (e) { /* no haptics here */ }
  }

  return { haptic, qrSrc, avUrl, time, esc, store, sfx, setMuted, isMuted, countdown, scoredList, signed, games, register, av, setState, getState, morph, playerImg, playerUrl, fit, fitSize, fillSize, fitAll, hit };
})())));

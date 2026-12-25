/* Rumpus player (phone) view — renderer of room:stateUpdate. AGPLv3, see LICENSE. */
'use strict';


const { esc, store, countdown, games, sprites, morph, playerImg , hit } = window.Rumpus;
// Everyone is on the same Wi-Fi: open a WebSocket straight away (no long-polling warm-up; polling
// only if a WebSocket can't be made), and reconnect quickly (a phone waking up should be back in a
// second or two, not five).
const socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true, reconnectionDelay: 400, reconnectionDelayMax: 3000 });
window.Rumpus.time.sync(socket);

// This phone's own id, made once and kept: rejoining from any tab (or after the seat was lost)
// always gives back the same player.
// (Tab-to-tab mode, ?net=local, plays several phones in one browser: there each tab is a phone.)
const DEVICE = (() => {
  /** @type {Storage | null} */
  let tabs = null;
  try {
    const net = new URLSearchParams(location.search).get('net') || sessionStorage.getItem('cf.net');
    const local = net === 'local' || net === 'rtc-local'; // test modes: several phones in one browser
    if (local) tabs = sessionStorage;
  } catch (e) { /* storage blocked */ }
  let d = tabs ? tabs.getItem('cf.device') : store('cf.device');
  if (typeof d !== 'string' || !/^[\w-]{8,64}$/.test(d)) {
    d = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^\w-]/g, '');
    if (tabs) tabs.setItem('cf.device', d); else store('cf.device', d);
  }
  return /** @type {string} */ (d);
})();

const joinView = /** @type {HTMLElement} */ (document.getElementById('join-view'));
const gameView = /** @type {HTMLElement} */ (document.getElementById('game-view'));
const joinForm = /** @type {HTMLElement} */ (document.getElementById('join-form'));
const joinError = /** @type {HTMLElement} */ (document.getElementById('join-error'));
const meTag = /** @type {HTMLElement} */ (document.getElementById('me-tag'));
const codeInput = /** @type {HTMLInputElement} */ (document.getElementById('code-input'));
const nickInput = /** @type {HTMLInputElement} */ (document.getElementById('nick-input'));
const banner = /** @type {HTMLElement} */ (document.getElementById('banner'));
const leaveBtn = /** @type {HTMLElement} */ (document.getElementById('leave-btn'));
const reactBar = /** @type {HTMLElement} */ (document.getElementById('react-bar'));
// The page keeps room under the fixed emoji bar for its real height (two rows on a narrow phone).
let lastReactH = -1;
/** @type {boolean | null} */
let lastReactHidden = null;
const fitReactRoom = () => {
  lastReactHidden = reactBar.hidden;
  const h = reactBar.hidden ? 0 : reactBar.offsetHeight;
  if (h === lastReactH) return;
  lastReactH = h;
  document.body.style.setProperty('--react-h', `${h}px`);
};
/** Render-time call: measure only when the bar appeared/disappeared (the observers catch resizes). */
const syncReactRoom = () => { if (lastReactHidden !== reactBar.hidden) fitReactRoom(); };
if (typeof ResizeObserver === 'function') new ResizeObserver(fitReactRoom).observe(reactBar);
new MutationObserver(fitReactRoom).observe(reactBar, { attributes: true, attributeFilter: ['hidden'] });
fitReactRoom();

/** Input types that take typed text (not checkboxes, radios, ranges, buttons or hidden fields). */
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
/** Idempotently keep body.typing in step with the focused control (focus, render, morph or rebuild). */
function syncTyping() {
  document.body.classList.toggle('typing', isTextEntry(document.activeElement));
}

// No zooming or copying on the phone: pinch / double-tap zoom and the long-press menu only get in
// the way of fast taps (iOS ignores user-scalable=no, so stop its gestures here). The Aa button
// below is the way to make text bigger. (Double-tap zoom is off via CSS touch-action, which keeps
// rapid taps working — a touchend handler would swallow every second tap of a mash game.)
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', (e) => { const t = /** @type {any} */ (e.target); if (!(t && t.closest && t.closest('input, textarea'))) e.preventDefault(); });
document.addEventListener('selectstart', (e) => { const t = /** @type {any} */ (e.target); if (!(t && t.closest && t.closest('input, textarea'))) e.preventDefault(); });

// Text size (accessibility): 100% → 120% → 140%, remembered on this phone.
const SIZES = [1, 1.2, 1.4];
let sizeIx = Math.max(0, SIZES.indexOf(Number(store('rumpus.textSize')) || 1));
const applySize = () => document.body.style.setProperty('--phone-scale', String(SIZES[sizeIx]));
applySize();
/** @type {HTMLElement} */ (document.getElementById('text-size')).addEventListener('click', () => {
  sizeIx = (sizeIx + 1) % SIZES.length;
  store('rumpus.textSize', SIZES[sizeIx]);
  applySize();
  fillAnswers();
});
// Colour-blind friendly palette (Okabe–Ito), remembered on this phone.
const cbBtn = /** @type {HTMLElement} */ (document.getElementById('cb-btn'));
const applyCb = (/** @type {boolean} */ on) => { document.body.classList.toggle('cb', on); cbBtn.setAttribute('aria-pressed', String(on)); };
applyCb(store('rumpus.cb') === true);
cbBtn.addEventListener('click', () => { const on = !document.body.classList.contains('cb'); store('rumpus.cb', on); applyCb(on); });
// Installable app (PWA): offline-friendly reloads on the phone.
// (Browsers only allow service workers on https or localhost; on a plain-http LAN this quietly does nothing.)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
const avatarPick = /** @type {HTMLElement} */ (document.getElementById('avatar-pick'));

window.Rumpus.background(document.getElementById('bg'), { fps: 4 });

// --- avatar picker (join form) ---------------------------------------------
let myAvatar = store('rumpus.avatar');
if (!Number.isInteger(myAvatar)) myAvatar = Math.floor(Math.random() * sprites.count);
function avatarGrid(/** @type {any} */ selected, taken = new Set()) {
  return sprites.AVATARS.map((/** @type {any} */ a, /** @type {any} */ i) =>
    `<button type="button" class="${i === selected ? 'on' : ''}" data-avatar="${i}" title="${a.name}" ${taken.has(i) && i !== selected ? 'disabled' : ''}>
      <img src="${sprites.avatarUrl(i)}" alt="${a.name}"></button>`).join('');
}
let avatarPickHtml = '';
function renderAvatarPick() {
  const html = avatarGrid(myAvatar);
  if (html === avatarPickHtml) return;
  avatarPickHtml = html;
  morph(avatarPick, html);
}
renderAvatarPick();

// --- make your character (default) or pick an animal ----------------------
const maker = window.Rumpus.avatarMaker;
let myLook = store('rumpus.look') ? maker.norm(store('rumpus.look')) : maker.random(); // migrates older saved looks
let avatarMode = store('rumpus.avatarMode') === 'pick' ? 'pick' : 'make';
const avatarMake = /** @type {HTMLElement} */ (document.getElementById('avatar-make'));
// Join page: just the picture, Random and Undo; the presets and part tabs open with "Customise".
maker.editor(avatarMake, myLook, (/** @type {any} */ l) => { myLook = l; store('rumpus.look', l); }, { open: false });
function setAvatarMode(/** @type {any} */ mode) {
  avatarMode = mode;
  store('rumpus.avatarMode', mode);
  /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.avatar-mode [data-mode]')).forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  });
  avatarMake.hidden = mode !== 'make';
  avatarPick.hidden = mode !== 'pick';
}
/** @type {HTMLElement} */ (document.querySelector('.avatar-mode')).addEventListener('click', (e) => {
  const b = hit(e.target, '[data-mode]');
  if (b) setAvatarMode(b.dataset.mode);
});
setAvatarMode(avatarMode);

// Change your look from the lobby: your character, or a pixel animal (one panel, two modes).
const lobbyMaker = /** @type {HTMLElement} */ (document.getElementById('lobby-maker'));
const lobbyAnimals = /** @type {HTMLElement} */ (document.getElementById('lobby-animals'));
const lobbyBox = /** @type {HTMLElement} */ (document.getElementById('lobby-maker-box'));
let lobbyMakerReady = false;
let lobbyMode = 'make';
/** Show the character maker or the animal grid in the lobby panel. @param {string} mode */
function setLobbyMode(mode) {
  lobbyMode = mode;
  /** @type {NodeListOf<HTMLElement>} */ (lobbyMaker.querySelectorAll('[data-lobby-mode]')).forEach((b) => {
    b.classList.toggle('on', b.dataset.lobbyMode === mode);
    b.setAttribute('aria-pressed', String(b.dataset.lobbyMode === mode));
  });
  if (mode === 'make' && !lobbyMakerReady) { maker.editor(lobbyBox, myLook, (/** @type {any} */ l) => { myLook = l; store('rumpus.look', l); }, { toggle: false }); lobbyMakerReady = true; }
  lobbyBox.hidden = mode !== 'make';
  lobbyAnimals.hidden = mode !== 'pick';
  if (mode === 'pick') renderLobbyAnimals();
}
let lobbyAnimalsHtml = '';
function renderLobbyAnimals() {
  if (!state) return;
  const myId = me ? me.playerId : null;
  const taken = new Set(state.players.filter((/** @type {any} */ p) => p.id !== myId).map((/** @type {any} */ p) => p.avatar));
  const mine = (state.players.find((/** @type {any} */ p) => p.id === myId) || {}).avatar;
  const html = avatarGrid(mine, taken);
  if (html === lobbyAnimalsHtml) return;
  lobbyAnimalsHtml = html;
  window.Rumpus.morph(lobbyAnimals, html); // update taken/selected in place: another join must not remove a button under a finger
}
lobbyMaker.addEventListener('click', (e) => {
  const m = hit(e.target, '[data-lobby-mode]');
  if (m) { setLobbyMode(m.dataset.lobbyMode || 'make'); return; }
  const av = hit(e.target, '.lobby-pick [data-avatar]');
  if (av && !av.disabled) {
    store('rumpus.avatar', +av.dataset.avatar);
    socket.emit('player:look', { look: null }); // back to the pixel animal
    socket.emit('player:avatar', { avatar: +av.dataset.avatar });
  }
});
/** @type {HTMLElement} */ (document.getElementById('lobby-maker-save')).addEventListener('click', () => {
  if (lobbyMode === 'make') socket.emit('player:look', { look: myLook });
  lobbyMaker.hidden = true;
});
avatarPick.addEventListener('click', (e) => {
  const b = hit(e.target, '[data-avatar]');
  if (!b) return;
  myAvatar = +b.dataset.avatar;
  store('rumpus.avatar', myAvatar);
  renderAvatarPick();
});

// --- reactions ----------------------------------------------------------------
const REACTIONS = ['😂', '🔥', '💀', '👏', '😱', '🤮', '😍', '🍆', '🍑', '🍻', '🙄', '🤡'];
/** @type {Record<string, string>} */
const REACT_NAMES = { '😂': 'laughing', '🔥': 'fire', '💀': 'dead', '👏': 'applause', '😱': 'shocked', '🤮': 'gross', '😍': 'love it', '🍆': 'eggplant', '🍑': 'peach', '🍻': 'cheers', '🙄': 'eye roll', '🤡': 'clown' };
reactBar.innerHTML = REACTIONS.map((r) => `<button data-react="${r}" aria-label="React: ${REACT_NAMES[r] || r}">${r}</button>`).join('');
reactBar.addEventListener('click', (e) => {
  const b = hit(e.target, '[data-react]');
  if (!b) return;
  socket.emit('player:react', { emoji: b.dataset.react });
  window.Rumpus.haptic(15);
});

/** @type {{ playerId: string } | null} */
let me = null;
/** The seat this tab holds right now (code + key), for reconnecting as the same player. @type {{ code: string, token: string } | null} */
let mySeat = null;
// The browser build asks before reloading for an update (web/offline.js): not once you have a seat.
/** @type {any} */ (window).cfBusy = () => !!me;
/** Latest room:stateUpdate from the server (plain JSON, shape varies by game). @type {any} */
let state = null;
/** @type {string | null} */
let lastHtml = null;
/** The header line as last drawn (only touch meTag when it changes). */
let lastMeTag = '';
/** @type {(() => void)[]} */
let cleanups = [];
let ended = false;
/** @type {string | null} */
let lastScreenKey = null;
/** Local Double Down toggle on the current screen (mirrored into [data-dd] after every morph/rebuild). */
let ddOn = false;

// Delegated input handling: works for nodes added later by morph().
// ---- Tap feedback (every button): a quick squish + flash you can see, and a buzz you can feel. ----
document.addEventListener('pointerdown', (e) => {
  const b = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('button, .toggle') : null);
  if (!b || /** @type {HTMLButtonElement} */ (b).disabled) return;
  b.classList.remove('tap'); void b.offsetWidth; b.classList.add('tap'); // restart the animation
  if (!b.matches('[data-send], [data-react], [data-haptic-own]')) window.Rumpus.haptic(8); // (these buzz on their own)
}, { passive: true });
// ---- Sending with the on-screen keyboard open. The first touch on "Send" used to blur the field:
// the keyboard closed, the page re-laid out, and the button moved out from under the finger before
// it lifted — no click, so the answer only went on a second tap ("it only sends once the keyboard is
// dismissed"). Now a touch on a form's submit button while one of its fields is being typed in keeps
// the focus (and keyboard) and sends on pointerup, as long as the finger stayed on the button and
// didn't drag far — starting a vertical scroll on Send must not submit.
/** A focused-form submit press waiting for pointerup. @type {{ btn: HTMLButtonElement, form: HTMLFormElement, field: HTMLElement, pointerId: number, x: number, y: number } | null} */
let sendPress = null;
/** The submit a touch already made: its own click (which follows) mustn't send it a second time. @type {{ btn: Element, at: number } | null} */
let sentByTouch = null;
/** How far a finger may move on Send and still count as a tap. */
const SEND_SLOP = 24; // (a thumb rolls 10–15 px; 10 lost real presses without a word)
document.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  const btn = /** @type {HTMLButtonElement | null} */ (e.target instanceof Element ? e.target.closest('button') : null);
  const form = btn && btn.form;
  if (!btn || !form || btn.disabled || (btn.type !== 'submit')) return;
  const typing = document.activeElement;
  if (!typing || !form.contains(typing) || !isTextEntry(typing)) return;
  e.preventDefault(); // keep the focus (and the keyboard) where it is until the answer is sent
  sendPress = { btn, form, field: /** @type {HTMLElement} */ (typing), pointerId: e.pointerId, x: e.clientX, y: e.clientY };
});
document.addEventListener('pointerup', (e) => {
  const press = sendPress;
  if (!press || press.pointerId !== e.pointerId) return;
  sendPress = null;
  e.preventDefault(); // WebKit may focus the button on release even when pointerdown was cancelled
  const inside = e.target instanceof Element && press.btn.contains(e.target);
  const near = Math.hypot(e.clientX - press.x, e.clientY - press.y) <= SEND_SLOP;
  if (inside) sentByTouch = { btn: press.btn, at: Date.now() }; // a click that follows mustn't submit again (or submit a drag)
  if (!inside || !near) return;
  if (press.field.isConnected && document.activeElement !== press.field) press.field.focus({ preventScroll: true });
  if (typeof press.form.requestSubmit === 'function') press.form.requestSubmit(press.btn); else press.btn.click();
});
document.addEventListener('pointercancel', (e) => { if (sendPress && sendPress.pointerId === e.pointerId) sendPress = null; });
/** The browser's synthetic mouse events that follow a touch already handled on pointerup. @param {Event} e */
const isTouchFollowup = (e) => !!sentByTouch && Date.now() - sentByTouch.at <= 1500 && e.target instanceof Element && sentByTouch.btn.contains(e.target);
// WebKit sends mousedown after pointerup on a touch. Its default action focuses the Send button (and
// closes the keyboard), even though pointerdown/pointerup were both cancelled: stop that one too.
document.addEventListener('mousedown', (e) => { if (isTouchFollowup(e)) e.preventDefault(); }, true);
document.addEventListener('click', (e) => {
  if (!isTouchFollowup(e)) return;
  sentByTouch = null;
  e.preventDefault();
  e.stopPropagation();
}, true);
// ---- A press belongs to the button it began on. The browser gives a touch's click to whatever is under the finger
// when it LIFTS: if an update moved the screen meanwhile (a bar appeared, an answer wrapped), the tap went to
// nothing, or to the wrong answer. So: the click goes to the pressed button (or its twin, if the screen was
// redrawn), one is made when the browser gives none, and a press begun on the last question never answers this one.
/** @type {{ btn: HTMLButtonElement, sig: string, nth: number, screen: string | null, id: number, x: number, y: number, up: number } | null} */
let press = null;
/** A press already turned into a click: the browser's own late one is dropped. */
let pressDoneAt = 0;
let ourClick = false;
/** The last touch on a button. The second half of a double tap lands on the NEXT screen, on whatever button is
 * there now: it placed a bet nobody chose. Nobody reads a new screen this fast. */
const DOUBLE_TAP_MS = 280;
/** @type {{ sig: string, screen: string | null, x: number, y: number, at: number } | null} */
let lastTouch = null; // (at: the finger's own time, so a phone that is slow to react doesn't shorten the gap)
/** What a button is, whatever it looks like now. @param {Element} el */
const buttonSig = (el) => [...el.attributes].filter((a) => !LOOKS.test(a.name)).map((a) => `${a.name}=${a.value}`).join(' ');
/** @param {string} sig */
const sameButtons = (sig) => [...document.querySelectorAll('button')].filter((b) => buttonSig(b) === sig);
function finishPress() {
  const p = press;
  press = null;
  if (!p) return;
  pressDoneAt = Date.now();
  if (p.screen !== lastScreenKey) return;
  const b = p.btn.isConnected ? p.btn : sameButtons(p.sig)[p.nth];
  if (!b || b.disabled) return;
  ourClick = true;
  try { b.click(); } finally { ourClick = false; }
}
document.addEventListener('pointerdown', (e) => {
  press = null; pressDoneAt = 0;
  const btn = /** @type {HTMLButtonElement | null} */ (e.pointerType === 'touch' && e.target instanceof Element ? e.target.closest('button') : null);
  if (!btn || btn.disabled || sendPress) return; // (Send with the keyboard open has its own way, above)
  const sig = buttonSig(btn);
  const again = lastTouch;
  if (again && (sig !== again.sig || lastScreenKey !== again.screen) && e.timeStamp - again.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - again.x, e.clientY - again.y) < 30) { pressDoneAt = Date.now(); return; }
  press = { btn, sig, nth: sameButtons(sig).indexOf(btn), screen: lastScreenKey, id: e.pointerId, x: e.clientX, y: e.clientY, up: 0 };
});
// (Capture: noted before the press sends, whichever way it does.)
/** @type {{ sig: string, screen: string | null } | null} */
let touching = null;
document.addEventListener('pointerdown', (e) => {
  const btn = e.pointerType === 'touch' && e.target instanceof Element ? e.target.closest('button') : null;
  touching = btn ? { sig: buttonSig(btn), screen: lastScreenKey } : null;
}, true);
document.addEventListener('pointerup', (e) => { if (touching) lastTouch = { ...touching, x: e.clientX, y: e.clientY, at: e.timeStamp }; touching = null; }, true);
document.addEventListener('pointermove', (e) => { if (press && press.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SEND_SLOP) press = null; }, { passive: true });
document.addEventListener('pointercancel', (e) => { if (press && press.id === e.pointerId) press = null; }); // it became a scroll
document.addEventListener('pointerup', (e) => {
  const p = press;
  if (!p || p.id !== e.pointerId) return;
  p.up = Date.now();
  window.setTimeout(() => { if (press === p) finishPress(); }, 120); // no click came: it was lost
});
document.addEventListener('click', (e) => {
  if (ourClick || !e.isTrusted) return;
  if (press && press.up) {
    if (e.target instanceof Element && press.btn.isConnected && press.btn.contains(e.target) && press.screen === lastScreenKey) { press = null; return; } // as it should be
    e.preventDefault(); e.stopPropagation();
    finishPress();
  } else if (pressDoneAt && Date.now() - pressDoneAt < 700) { e.preventDefault(); e.stopPropagation(); }
}, true);
// While typing, the emoji bar hides: on Android it rides up on top of the keyboard, right over Send.
document.addEventListener('focusin', syncTyping);
document.addEventListener('focusout', () => { setTimeout(syncTyping, 0); });
document.addEventListener('animationend', (e) => { if (e.target instanceof Element && e.animationName === 'tap-pop') e.target.classList.remove('tap'); });
/** A form's answer didn't make sense (empty, not a number): shake it and buzz twice. @param {HTMLElement} el */
function nope(el) {
  el.classList.remove('nope'); void el.offsetWidth; el.classList.add('nope');
  window.Rumpus.haptic([20, 60, 20]);
}
gameView.addEventListener('invalid', (e) => { if (e.target instanceof HTMLElement) nope(/** @type {HTMLElement} */ (e.target.closest('form') || e.target)); }, true);
/** The form's button shows it went: ✓ Sent. @param {HTMLFormElement} f */
const formSent = (f) => {
  const btn = f.querySelector('button[type=submit], button:not([type])');
  if (btn && /** @type {HTMLElement} */ (btn).dataset) { btn.classList.add('sent'); /** @type {HTMLElement} */ (btn).dataset.label = btn.textContent || ''; btn.textContent = '✓ Sent'; }
  window.Rumpus.haptic(12);
};
// ---- Written answers: the box takes letters, numbers and spaces only, in lower case (public/answer-text.js;
// the TV applies the same rules again). A keyboard that is composing a word (Android, accents, Chinese…) is
// left alone until the word is done: rewriting the value under it doubles letters. Sending tidies it anyway.
let composing = false;
/** Tidy the answer box, keeping the caret where the player is typing. @param {EventTarget | null} el */
function tidyAnswer(el) {
  if (!(el instanceof HTMLInputElement) || !el.matches('[data-answer]')) return;
  const at = el.selectionStart == null ? el.value.length : el.selectionStart;
  const t = window.Rumpus.answerText.typing(el.value, at, el.maxLength > 0 ? el.maxLength : undefined);
  if (t.value === el.value) return;
  el.value = t.value;
  el.setSelectionRange(t.caret, t.caret);
}
gameView.addEventListener('compositionstart', () => { composing = true; });
gameView.addEventListener('compositionend', (e) => { composing = false; tidyAnswer(e.target); });
gameView.addEventListener('focusout', (e) => { composing = false; tidyAnswer(e.target); });
gameView.addEventListener('input', (e) => { if (!composing && !(/** @type {InputEvent} */ (e).isComposing)) tidyAnswer(e.target); });
gameView.addEventListener('submit', (e) => {
  const f = /** @type {HTMLFormElement} */ (e.target);
  const input = /** @type {HTMLInputElement | null} */ (f.querySelector('input'));
  if (!input) return;
  // Already sent (a double tap, Enter + the button): once is enough — the ack gives it back if it failed.
  if (f.querySelector('button.sent')) { e.preventDefault(); return; }
  if (f.matches('form.text-form')) {
    e.preventDefault();
    const v = 'answer' in (input.dataset || {}) ? window.Rumpus.answerText.normalize(input.value) : input.value;
    // Which prompt this answers (Campfire Quips asks two in a row): the TV never files it under the next one.
    const g = (state && state.gameState) || {};
    if (v.trim()) { if (!composing) input.value = v; formSent(f); send(Number.isInteger(g.slot) ? { text: v, slot: g.slot } : { text: v }); } else nope(f);
  } else if (f.matches('form.number-form')) {
    e.preventDefault();
    // Sent as typed: the TV reads it in the room's language ("42,195" is 42.195 in French) and
    // refuses what isn't a number, which gives the form back.
    const n = input.value.trim();
    if (/\d/.test(n)) { formSent(f); send(document.querySelector('#game-view [data-dd][aria-pressed="true"]') ? { number: n, double: true } : { number: n }); } else nope(f);
  }
});
gameView.addEventListener('click', (e) => {
  const tb = hit(e.target, '[data-team]');
  if (tb) { socket.emit('player:team', { team: tb.dataset.team }); return; }
  if (hit(e.target, '[data-shy]')) { window.Rumpus.haptic(10); socket.emit('player:prefs', { shy: !(state && state.you && state.you.shy) }); return; }
  const rate = hit(e.target, '[data-rate]');
  if (rate) { window.Rumpus.haptic(10); socket.emit('player:rate', { score: +(rate.dataset.rate || 0) }); return; }
  if (hit(e.target, '[data-lobby-maker]')) {
    lobbyMaker.hidden = false;
    const p = state && state.players.find((/** @type {any} */ x) => x.id === (me && me.playerId));
    setLobbyMode(p && !p.look ? 'pick' : 'make'); // open on what they use now
    lobbyMaker.scrollIntoView({ behavior: 'smooth' });
    return;
  }
  const dd = hit(e.target, '[data-dd]');
  if (dd) { const on = dd.getAttribute('aria-pressed') !== 'true'; ddOn = on; dd.setAttribute('aria-pressed', String(on)); dd.classList.toggle('on', on); return; }
  const b = hit(e.target, '[data-send]');
  if (!b || b.disabled) return;
  window.Rumpus.haptic(12); // every answer tap is felt
  lockSends(b);
  const payload = JSON.parse(b.dataset.send);
  if (ddOn) payload.double = true;
  send(payload);
});

// Prefill from QR link (?code=ABCD) and from last time.
const params = new URLSearchParams(location.search);
if (params.get('code')) codeInput.value = String(params.get('code')).toUpperCase().slice(0, 4);
// ?seat=CODE.TOKEN: the same seat on the other address (http ↔ https for tilt controls).
const seatParam = /^([A-Z]{4})\.([0-9a-f]{16,64})$/.exec(params.get('seat') || '');
if (seatParam) {
  store('rumpus.seat', { code: seatParam[1], token: seatParam[2] });
  history.replaceState(null, '', '/play');
}
nickInput.value = store('rumpus.nick') || '';
if (codeInput.value && !nickInput.value) setTimeout(() => nickInput.focus({ preventScroll: true }), 50);

/** Ask for a seat. `takeover`: "that name is me" — move my seat here from wherever it is open
 * (a private window or another browser has no saved seat to show for it). @param {boolean} [takeover] */
function askToJoin(takeover) {
  if (joinBtn.disabled) return;
  joinError.textContent = '';
  store('rumpus.nick', nickInput.value.trim());
  joinBtn.disabled = true;
  joinBtn.textContent = 'Joining…';
  joinForm.setAttribute('aria-busy', 'true');
  joinTimer = window.setTimeout(() => {
    resetJoinBtn();
    // Keep a more precise message if the connection already gave one (e.g. "same Wi-Fi as the TV").
    if (!joinError.textContent) joinError.textContent = 'The TV did not respond. Check the room code and try again.';
  }, 10000);
  lastJoin = {
    code: codeInput.value, nickname: nickInput.value, avatar: myAvatar, device: DEVICE,
    look: avatarMode === 'make' ? myLook : undefined, ...(takeover ? { takeover: true } : {}),
  };
  socket.emit('player:joinRoom', lastJoin);
  void keepAwake();
}
/** The last join asked for, and — while this phone waits in line for a role game to end — the one to
 * send again after the link drops (the TV forgets a queued phone when it disconnects). @type {any} */
let lastJoin = null;
/** @type {any} */
let queuedJoin = null;
/** Back in line after a reconnect / a revived link (only while queued and not seated). */
function requeue() {
  if (queuedJoin && !me && !ended) socket.emit('player:joinRoom', queuedJoin);
}
joinForm.addEventListener('submit', (e) => { e.preventDefault(); askToJoin(); });
joinError.addEventListener('click', (e) => { if (hit(e.target, '[data-thats-me]')) askToJoin(true); });
const joinBtn = /** @type {HTMLButtonElement} */ (joinForm.querySelector('button[type="submit"]'));
/** @type {number | null} */
let joinTimer = null;
const resetJoinBtn = () => {
  if (joinTimer !== null) clearTimeout(joinTimer);
  joinTimer = null;
  joinForm.setAttribute('aria-busy', 'false');
  joinBtn.disabled = false;
  joinBtn.textContent = 'Join ▶';
};

leaveBtn.addEventListener('click', () => {
  if (!confirm('Leave this room? Your score in this game is lost.')) return;
  ended = true;
  sleepOk(); // the seat is over: let the screen sleep again
  socket.emit('player:leave');
  store('rumpus.seat', null);
  setTimeout(() => { location.href = '/play'; }, 150); // let the goodbye reach the TV
});

// ---- connection: rejoin on every (re)connect, show the link state, keep the screen on
/** @type {number | null} */
let lostTimer = null;
const conn = /** @type {HTMLElement} */ (document.getElementById('conn-dot'));
/** @param {'ok' | 'wait' | 'lost'} st */
const setConn = (st) => { conn.dataset.state = st; conn.title = st === 'ok' ? 'Connected to the TV' : 'Reconnecting…'; };
/** The room code in the link (?code=), which a seat saved from another room doesn't override. */
const linkCode = () => String(codeInput.value || '').toUpperCase().slice(0, 4);
const seat0 = store('rumpus.seat');
/** Showing "Getting your seat back…": until the TV answers (joined / rejoinFailed), or we give up. */
let restoring = !!(seat0 && seat0.code && seat0.token && !(linkCode() && seat0.code !== linkCode()));
// Never left on the spinner: a TV that doesn't answer the rejoin (gone, or its room closed) gives the form back.
if (restoring) setTimeout(() => { if (restoring && !me && !ended) { restoring = false; showJoin(); } }, 12000);
if (restoring) showMessage('<div class="loading-card"><div class="spinner" aria-hidden="true"></div><h1>Getting your seat back…</h1><p>Connecting to the TV</p></div>');
socket.on('connect', () => {
  if (lostTimer) { clearTimeout(lostTimer); lostTimer = null; }
  banner.hidden = true;
  setConn('ok');
  // This tab's own seat first (two tabs of one browser share the saved one: each must come back as itself).
  // A saved seat from another room (last night's) doesn't override the room just scanned or typed
  // into the link: it switched the phone to the old room ("No room with that code").
  let seat = mySeat || store('rumpus.seat');
  const code = linkCode(); // (prefilled from ?code=)
  if (!mySeat && seat && code && seat.code !== code) { store('rumpus.seat', null); seat = null; }
  if (ended) return;
  if (seat && seat.code && seat.token) socket.emit('player:rejoin', { ...seat, device: DEVICE });
  // No seat to ask for (it was another room's): the join form, not the "getting your seat back" spinner forever.
  else if (restoring && !me) { restoring = false; showJoin(); }
  requeue();
});
// Browser build: the TV saw this phone's direct link come back after a nap — re-take the seat.
socket.on('net:resync', () => {
  const seat = mySeat || store('rumpus.seat');
  if (!ended && seat && seat.code && seat.token) socket.emit('player:rejoin', { ...seat, device: DEVICE });
  requeue();
});
socket.on('player:rejoinFailed', () => {
  restoring = false;
  mySeat = null;
  me = null; state = null; lastHtml = null; lastScreenKey = null;
  cleanups.forEach((fn) => fn());
  cleanups = [];
  store('rumpus.seat', null);
  resetJoinBtn();
  showJoin();
});
// A role game is on: this phone is queued and is dealt in (player:joined) when the game ends.
socket.on('player:queued', (/** @type {any} */ msg) => {
  // The TV did answer: no "did not respond" timeout while we wait in line (the button stays off).
  if (joinTimer !== null) { clearTimeout(joinTimer); joinTimer = null; }
  queuedJoin = lastJoin;
  joinBtn.disabled = true;
  joinError.textContent = `You're next! ${String(msg.game || 'A game')} is on right now — you'll join as soon as it ends. Keep this page open.`;
});
socket.on('player:joinError', (/** @type {any} */ msg) => {
  queuedJoin = null;
  resetJoinBtn();
  joinError.textContent = msg.reason || 'Could not join.';
  // The name is in use by someone who is connected. If that's this person on another browser or
  // tab, one tap moves the seat here (the other screen is told).
  if (msg.taken) joinError.insertAdjacentHTML('beforeend', ' <button type="button" class="ghost-btn" data-thats-me>That\'s me — play here</button>');
});
// This seat was opened in another tab or window: that one plays now; this one can take it back.
socket.on('player:replaced', () => {
  ended = true;
  sleepOk(); // the seat is over: let the screen sleep again
  socket.disconnect();
  showMessage('<div class="loading-card"><h1>You\'re playing in another tab</h1><p>Your character moved to the other tab or window on this phone.</p><button class="wide" data-takeback>Play here instead</button></div>');
});
document.addEventListener('click', (e) => {
  if (!hit(e.target, '[data-takeback]')) return;
  ended = false;
  showMessage('<div class="loading-card"><div class="spinner" aria-hidden="true"></div><h1>Taking your seat back…</h1></div>');
  socket.connect();
});
// Waking up (screen on, back to the tab): check the link at once instead of waiting for a ping.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || ended) return;
  void keepAwake();
  if (!socket.connected) return;
  socket.timeout(2500).emit('debug:ping', (/** @type {any} */ err) => {
    if (!err || ended) return;
    socket.disconnect(); // the link died in our sleep: start a fresh one
    socket.connect();
  });
});

// Keep the Wi-Fi radio awake during a game. An idle phone's Wi-Fi dozes between router beacons
// and the router holds incoming packets until it wakes, adding 100–300 ms to updates. A tiny
// message 5×/s keeps it in active mode (measured: p99 572 → 173 ms on Android, PR linked in
// docs/design/networking.md). Browsers can't take Android's low-latency Wi-Fi lock, so this is the lever we have.
const WARM_MS = 200;
setInterval(() => {
  if (ended || !socket.connected || document.visibilityState !== 'visible' || !state || state.phase === 'lobby') return;
  socket.volatile.emit('k');
}, WARM_MS);

/** Keep the screen on while in a room (needs a tap first; https uses the Wake Lock API, plain
 * http a tiny silent looping video — the standard trick for phones without it). */
/** @type {any} */
let wakeLock = null;
/** @type {HTMLVideoElement | null} */
let wakeVideo = null;
/** @param {boolean} [fromTap] called from a tap (only then can a refusal mean low-power mode) */
async function keepAwake(fromTap = false) {
  if (ended) return;
  try {
    const wl = /** @type {any} */ (navigator).wakeLock;
    if (wl && window.isSecureContext) {
      if (!wakeLock || wakeLock.released) wakeLock = await wl.request('screen');
      return;
    }
  } catch (e) { /* not allowed right now: fall back */ }
  if (!wakeVideo) {
    wakeVideo = document.createElement('video');
    wakeVideo.setAttribute('playsinline', '');
    wakeVideo.muted = true;
    wakeVideo.loop = true;
    wakeVideo.className = 'keep-awake';
    wakeVideo.innerHTML = '<source src="/keep-awake.webm" type="video/webm"><source src="/keep-awake.mp4" type="video/mp4">';
    document.body.appendChild(wakeVideo);
  }
  // A refusal right after a tap means the phone won't play it at all (low-power mode); other
  // rejections (an interrupted play, a call from a non-tap) are not worth a warning.
  if (wakeVideo.paused) wakeVideo.play().catch((/** @type {unknown} */ e) => { if (fromTap && e instanceof DOMException && e.name === 'NotAllowedError') wakeHint(); });
}
/** Out of the room (removed, room closed, playing in another tab, left): stop keeping the screen on —
 * the looping video kept a phone (or a background tab) awake for good. */
function sleepOk() {
  if (wakeVideo) { wakeVideo.pause(); wakeVideo.remove(); wakeVideo = null; }
  if (wakeLock && !wakeLock.released) wakeLock.release().catch(() => {});
  wakeLock = null;
}
/** Both keep-awake methods failed (often low-power mode): tell the player once, gently. */
let wakeHinted = false;
function wakeHint() {
  if (wakeHinted) return;
  wakeHinted = true;
  const el = document.createElement('div');
  el.className = 'wake-hint';
  el.setAttribute('role', 'status');
  el.textContent = 'Your screen may go to sleep during the game — turn off low-power mode, or tap now and then.';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 9000);
}
document.addEventListener('pointerdown', () => { if (me && !ended) void keepAwake(true); }, { passive: true });

socket.on('player:joined', (/** @type {any} */ msg) => {
  restoring = false;
  seated = true;
  queuedJoin = null;
  resetJoinBtn();
  // Back in the same seat after a blip (a reconnect, a revived link): keep the screen and whatever is
  // half-typed on it — redrawing from scratch wiped a quip or a clue in progress.
  const sameSeat = !!me && me.playerId === msg.playerId;
  me = { playerId: msg.playerId };
  mySeat = { code: msg.roomState.code, token: msg.token };
  store('rumpus.seat', mySeat);
  joinView.hidden = true;
  gameView.hidden = false;
  leaveBtn.hidden = false;
  reactBar.hidden = false;
  syncReactRoom();
  syncTyping();
  if (!sameSeat) lastHtml = null;
});
socket.on('player:kicked', () => {
  ended = true;
  sleepOk(); // the seat is over: let the screen sleep again
  store('rumpus.seat', null);
  // Hang up: in the browser build a closed link redials by itself, so a kicked phone kept a live
  // link (pings every 2 s) to the TV for good.
  setTimeout(() => socket.disconnect(), 200);
  showMessage('<h1>You were removed from the room</h1><p><a href="/play">Join again</a></p>');
});
socket.on('room:stateUpdate', (/** @type {any} */ msg) => {
  // Drawings come once (core/rooms.js sendState): keep them even if this update isn't drawn.
  if (msg && msg.gameState && msg.gameState.images && window.Rumpus.learnPics) window.Rumpus.learnPics(msg.gameState);
  state = msg; render();
});
socket.on('disconnect', () => {
  seated = false;
  if (ended) return;
  setConn('wait');
  if (joinTimer !== null) {
    resetJoinBtn();
    joinError.textContent = 'Connection lost. Try joining again when the TV reconnects.';
  } else if (queuedJoin && !me) {
    // Waiting in line: the TV dropped us from it. We get back in line by ourselves on reconnect
    // (requeue); meanwhile the button works again, in case they'd rather tap.
    resetJoinBtn();
    joinError.textContent = 'Connection lost — getting back in line when it reconnects…';
  }
  // Brief blips heal by themselves; only say something if it lasts.
  if (lostTimer) clearTimeout(lostTimer);
  lostTimer = window.setTimeout(() => {
    lostTimer = null;
    if (socket.connected || ended) return;
    setConn('lost');
    banner.innerHTML = '<span class="spinner small" aria-hidden="true"></span> Reconnecting to the TV… your seat is saved';
    banner.hidden = false;
  }, 1500);
});

function showJoin() {
  reactBar.hidden = true;
  joinView.hidden = false;
  gameView.hidden = true;
  leaveBtn.hidden = true;
  syncReactRoom();
  syncTyping();
}

function showMessage(/** @type {any} */ html) {
  // The game screen is going away: stop its timers and sensor listeners (tilt, tap batching).
  cleanups.forEach((fn) => fn());
  cleanups = [];
  lastScreenKey = '';
  gameView.innerHTML = html;
  gameView.hidden = false;
  joinView.hidden = true;
  leaveBtn.hidden = true;
  reactBar.hidden = true;
  lastHtml = null;
  syncReactRoom();
  syncTyping();
}

function myScore() {
  if (!state || !me) return 0;
  // New payloads: the phone's own score in `you`; older snapshots/servers keep it on the roster.
  if (state.you && typeof state.you.score === 'number') return state.you.score;
  const myId = me.playerId;
  const p = state.players.find((/** @type {any} */ x) => x.id === myId);
  return p ? p.score : 0;
}

const waiting = (/** @type {any} */ t) => `<h1>${t} ✓</h1><div class="waiting-art">${meAvatar('avatar huge bob')}</div><p>Waiting for the slowpokes… send some taunts below 👇</p>`;
function meAvatar(/** @type {any} */ cls) {
  const myId = me && me.playerId;
  const p = state && myId && state.players.find((/** @type {any} */ x) => x.id === myId);
  return p ? playerImg(p, cls) : '';
}

// The original four games' phone screens.
function legacyPlayer(/** @type {any} */ phase, /** @type {any} */ g, /** @type {any} */ you) {
  switch (phase) {
    case 'trivia-category':
      if (!you.isChooser) return `<h1>Category round!</h1><p>${esc(g.chooser)} is picking the next category… 🤔</p>`;
      return `${g.level ? '<h1>It\'s your pick!</h1><p>YOU pick the next category:</p>' : `<h1>You're in last place 😅</h1><p>So YOU pick the next category:</p>`}<div class="vote-list fill">` +
        g.categoryOptions.map((/** @type {any} */ c, /** @type {any} */ i) => `<button class="vote-btn" data-send='{"choice":${i},"q":"${phase}.${g.round}.${g.skipSeq}"}'>${esc(c)}</button>`).join('') + '</div>';
    case 'trivia-question':
      if (you.answered) return waiting('Locked in');
      return `<p class="round-tag">Round ${g.round} of ${g.totalRounds}</p><h2 class="prompt">${esc(g.question)}</h2>
        ${you.canDouble ? `<button type="button" class="ghost-btn dd-toggle" data-dd aria-pressed="false">🎲 Double Down? ×2 if right · −${you.doubleRisk || 300} if wrong (once per game)</button>` : ''}
        <div class="vote-list fill">` +
        g.choices.map((/** @type {any} */ c, /** @type {any} */ i) => `<button class="vote-btn" data-send='{"choice":${i},"q":"${phase}.${g.round}.${g.skipSeq}"}'>${esc(c)}</button>`).join('') + '</div>';
    case 'trivia-reveal':
      return `<h1>${you.wasCorrect ? 'Nice! ✓' : you.answered ? 'Nope ✗' : 'No answer ⏱'}</h1><p class="prompt">${esc(g.choices[g.correct])}</p>${you.streak > 1 ? `<p class="streak">🔥 ${you.streak} in a row!</p>` : ''}`;
    case 'cah-submit':
      if (you.isCzar) {
        if (!you.nextOptions) return `<h1>You're the Card Czar</h1><p class="prompt">${esc(g.blackCard)}</p><p>Sit tight — everyone else is picking a card.</p>`;
        if (you.nextPick != null) return `<h1>You're the Card Czar</h1><p class="prompt">${esc(g.blackCard)}</p><p>Next round's prompt is locked in ✓ — now wait for the cards.</p>`;
        return `<h1>You're the Card Czar</h1><p>While everyone plays a card, choose <strong>next round's</strong> prompt:</p><div class="vote-list fill">` +
          you.nextOptions.map((/** @type {any} */ t, /** @type {any} */ i) => `<button class="vote-btn" data-send='{"nextBlack":${i}}'>${esc(t)}</button>`).join('') + '</div>';
      }
      if (you.submitted) return waiting('Card played');
      return `<p class="round-tag">Card Czar: ${esc(g.czarNickname)}</p><h2 class="prompt">${esc(g.blackCard)}</h2><p>Pick a card:</p><div class="vote-list fill">` +
        (you.hand || []).map((/** @type {any} */ text, /** @type {any} */ i) => `<button class="hand-btn" data-send='{"cardIndex":${i}}'>${esc(text)}</button>`).join('') + '</div>';
    case 'cah-czar':
      if (!you.isCzar) {
        // While the Czar judges: tap the room favourite (+bonus to its author; not your own card).
        if (you.fav != null) return `<h1>Favourite locked in ❤</h1><p>${esc(g.czarNickname)} is judging…</p>`;
        return `<h2 class="prompt">${esc(g.blackCard)}</h2><p>${esc(g.czarNickname)} is judging…</p><p>${g.favBonus === false ? 'Tap your favourite, just for fun: too few cards for a bonus.' : 'Tap your favourite: its author gets bonus points.'}</p><div class="vote-list fill">` +
          g.submissions.map((/** @type {any} */ s) => (s.mine
            ? `<button class="vote-btn" disabled>${esc(s.text)} <small>(yours)</small></button>`
            : `<button class="vote-btn" data-send='{"fav":${s.index}}'>❤ ${esc(s.text)}</button>`)).join('') + '</div>';
      }
      return `<h2 class="prompt">${esc(g.blackCard)}</h2><p>Pick the winner:</p><div class="vote-list fill">` +
        g.submissions.map((/** @type {any} */ s) => `<button class="vote-btn" data-send='{"choice":${s.index}}'>${esc(s.text)}</button>`).join('') + '</div>';
    case 'cah-reveal':
      return `<h1>Round winner</h1><p class="prompt">"${esc(g.winner.text)}" — ${esc(g.winner.nickname)}</p>` +
        ((g.favourites || []).length ? `<p>❤ Room favourite: ${g.favourites.map((/** @type {any} */ f) => `${esc(f.nickname)} “${esc(f.text)}”`).join(' · ')} (+${g.favPoints})</p>` : '');
    case 'fib-bluff': {
      if (you.submitted) return waiting('Lie submitted');
      const oops = you.collidedWithTruth
        ? '<p class="error">That\'s the real answer! Write a convincing fake instead. (Finding it in the vote won\'t score this round.)</p>' : '';
      return `<p class="round-tag">Round ${g.round} of ${g.totalRounds}</p><h2 class="prompt">${esc(g.prompt)}</h2>
        <p>Make up a fake answer to fool everyone:</p>${oops}
        <form class="text-form" data-key="fib-bluff-form"><input name="text" data-answer maxlength="120" autocomplete="off" autocapitalize="none" placeholder="Your convincing lie…" required>
        <button type="submit">Send it</button></form>`;
    }
    case 'fib-choose':
      if (you.picked) {
        return `<h1>Guess locked in ✓</h1><p>While you wait: 👍 the answers that made you laugh (+${50 * (g.multiplier || 1)} each to whoever wrote them, if it's a lie).</p><div class="vote-list fill">` +
          g.options.map((/** @type {any} */ o) => ((you.liked || []).includes(o.index)
            ? `<button class="vote-btn like-btn on" disabled>👍 ${esc(o.text)}</button>`
            : `<button class="vote-btn like-btn" data-send='{"like":${o.index}}'>${esc(o.text)}</button>`)).join('') + '</div>';
      }
      return `<h2 class="prompt">${esc(g.prompt)}</h2><p>Which one is the truth?</p><div class="vote-list fill">` +
        g.options.map((/** @type {any} */ o) => `<button class="vote-btn" data-send='{"choice":${o.index}}'>${esc(o.text)}</button>`).join('') + '</div>';
    case 'fib-reveal':
      return `<h1>${you.foundTruth ? 'You found it! ✓' : you.picked === false ? 'No answer ⏱' : 'Fooled ✗'}</h1><p class="prompt">The truth: ${esc(g.answer)}</p>`;
    default:
      return null;
  }
}

let sendSeq = 0;
/** No confirmation after this long: the same send goes again (the TV takes it once). */
const SEND_AGAIN = 2500;
/** Trying this long without luck: ask for another tap. */
const SEND_GIVE_UP = 15000;
/** Until when a "that didn't go" message stays up (other players' updates used to wipe it at once). */
let bannerUntil = 0;
/** This page load (submit ids are unique per load). */
const PAGE = Math.random().toString(36).slice(2, 8);
/** The last send whose confirmation never came: a re-tap of it reuses its id. @type {{ key: string, sid: string } | null} */
let retry = null;
/** In our seat on the current link (false from a disconnect until the TV says we're back). */
let seated = false;
/** Incremented whenever this phone's game screen actually changes (not unrelated global updates). */
let screenRev = 0;
/** Controls this tap disabled, so unlockSends only restores those (not renderer-disabled ones). @type {HTMLButtonElement[] | null} */
let tapLocked = null;
/** Lock this screen's usable answer buttons for a tap, remembering exactly which ones it disabled. @param {HTMLButtonElement} b */
function lockSends(b) {
  b.classList.add('sent');
  const locked = [];
  for (const x of /** @type {NodeListOf<HTMLButtonElement>} */ (gameView.querySelectorAll('[data-send]'))) {
    if (x.disabled) continue;
    x.disabled = true;
    locked.push(x);
  }
  tapLocked = locked;
}
/** The buttons and forms of this screen usable again (only controls this tap locked, plus forms it sent). */
function unlockSends() {
  if (tapLocked) for (const x of tapLocked) { x.disabled = false; x.classList.remove('sent'); }
  tapLocked = [];
  for (const x of /** @type {NodeListOf<HTMLButtonElement>} */ (gameView.querySelectorAll('form button.sent'))) { x.classList.remove('sent'); x.textContent = (x.dataset && x.dataset.label) || 'Send it'; }
}
/** Buttons the TV's latest view draws as disabled stay disabled after unlockSends (a 🤯 already given). */
function lockAsDrawn() {
  const drawn = /** @type {NodeListOf<HTMLButtonElement>} */ (parseHtml(lastHtml || '').querySelectorAll('[data-send]'));
  /** @type {NodeListOf<HTMLButtonElement>} */ (gameView.querySelectorAll('[data-send]')).forEach((b, i) => {
    if (drawn[i] && drawn[i].disabled && drawn[i].dataset.send === b.dataset.send) b.disabled = true;
  });
}
/** Send an answer/tap. The TV confirms it; until then the screen says "Sending…", and if the
 * confirmation never comes (the link dropped) the buttons come back so it can be tapped again.
 * `onResult(ok)` lets a game clear drafts/show success only after the server really took it. */
/** @param {any} payload @param {(ok: boolean) => void} [onResult] */
function send(payload, onResult) {
  const seq = ++sendSeq;
  const screen = lastScreenKey;
  let answered = false;
  /** @param {boolean} ok */
  const finish = (ok) => { if (answered) return; answered = true; if (onResult) onResult(ok); };
  // A send before any rendered screen has claimed its controls: let this send own the controls on
  // screen so a failed send can restore them.
  if (tapLocked === null) {
    const all = /** @type {HTMLButtonElement[]} */ ([.../** @type {NodeListOf<HTMLButtonElement>} */ (gameView.querySelectorAll('[data-send]'))]);
    if (all.length && all.every((x) => x.disabled)) tapLocked = all;
  }
  // The same tap again on the same screen after its confirmation got lost: the same id, so the TV
  // takes it once (it may have arrived; a second Cottage Crush note used up the note budget).
  const key = screen + '|' + JSON.stringify(payload);
  const sid = retry && retry.key === key ? retry.sid : `${DEVICE}:${PAGE}:${seq}`;
  retry = null;
  const at = window.Rumpus && window.Rumpus.time ? window.Rumpus.time.now() : Date.now();
  // Which question it was made for: one on its way while the room skips must not count on the next.
  const skip = state && state.gameState ? state.gameState.skipSeq : undefined;
  const slow = window.setTimeout(() => { if (seq === sendSeq && screen === lastScreenKey) document.body.classList.add('sending'); }, 250);
  const startedAt = Date.now();
  /** @param {string} why */
  const failed = (why) => {
    clearTimeout(slow);
    finish(false);
    if (seq !== sendSeq) return;
    document.body.classList.remove('sending');
    if (screen !== lastScreenKey || ended) return;
    unlockSends();
    if (window.Rumpus && window.Rumpus.haptic) window.Rumpus.haptic([30, 80, 30]); // it didn't go: a buzz you can feel
    banner.textContent = why;
    banner.hidden = false;
    bannerUntil = Date.now() + 3000;
    setTimeout(() => { if (socket.connected && Date.now() >= bannerUntil) banner.hidden = true; }, 3050);
  };
  // A blip (the link dropped, or its confirmation got lost) heals by itself: the answer goes again, with the same
  // id, for as long as its screen is up. Only then is the player asked to tap again.
  const attempt = () => {
    if (seq !== sendSeq || screen !== lastScreenKey || ended) { clearTimeout(slow); finish(false); return; }
    if (Date.now() - startedAt > SEND_GIVE_UP) { retry = { key, sid }; failed('That didn\'t reach the TV — tap again'); return; }
    // Not seated on a live link (offline, or reconnected but not yet back in the seat): wait. The
    // transport would hold it and deliver it ahead of the rejoin, where it was turned down anyway.
    if (!seated || !socket.connected) {
      banner.textContent = 'Reconnecting — your answer goes as soon as the TV is back';
      banner.hidden = false;
      bannerUntil = Date.now() + 600;
      window.setTimeout(attempt, 250);
      return;
    }
    socket.timeout(SEND_AGAIN).emit('player:submit', { payload, sid, at, skip }, (/** @type {any} */ err, /** @type {any} */ res) => {
      if (err) { retry = { key, sid }; attempt(); return; }
      if (!res || !res.ok) { failed(res && res.rejected ? 'The TV didn\'t take that — try again' : 'That didn\'t reach the TV — tap again'); return; }
      clearTimeout(slow);
      finish(res.ok === true);
      if (seq !== sendSeq) return;
      document.body.classList.remove('sending');
      if (screen !== lastScreenKey || ended) return;
      bannerUntil = 0; // (an older "try again" is settled)
      // Taken, but nothing on the TV's side changed (the same hunch twice, a tap that was a no-op):
      // no new screen state comes, so nothing redraws this screen — its buttons would stay dead (the
      // Snoop lost the once-a-game power). The update, if any, comes before the ack; allow a moment more.
      // The same when the new view was patched in place (a vote you can change, one 🤯 of several, "Change
      // answer"): the patch keeps this tap's lock, so it is lifted here and the TV's view decides.
      window.setTimeout(() => { if (seq === sendSeq && screen === lastScreenKey && !ended) { unlockSends(); lockAsDrawn(); } }, 400);
    });
  };
  attempt();
}

/** Newest-wins input (tilt): no ack, no "Sending…", and it may be dropped — the next one replaces
 * it. In the browser build it rides the unordered WebRTC channel (web/net.js). */
function sendFast(/** @type {any} */ payload) {
  if (socket.connected) socket.volatile.emit('player:submit', { payload });
}

function render() {
  window.Rumpus.i18n.setLang(state && state.settings && state.settings.lang);
  // Closed: said to queued phones too (no seat yet: `me` is null), which used to wait "to get back in
  // line" for good. And the link is hung up (the browser build would redial a closed room).
  if (state && state.phase === 'closed') {
    ended = true;
    queuedJoin = null;
    sleepOk(); // the seat is over: let the screen sleep again
    store('rumpus.seat', null);
    setTimeout(() => socket.disconnect(), 200);
    return showMessage('<h1>Room closed</h1><p>The host ended the room. <a href="/play">Join another</a></p>');
  }
  if (!state || !me) return;
  if (tapLocked === null) tapLocked = []; // rendered screens own their disabled controls from here
  const g = state.gameState || {};
  const you = state.you || {};
  window.Rumpus.setState(state);
  const tagHtml = `${meAvatar('avatar tiny')} ${esc(you.nickname || '')} · ${myScore()} pts`;
  if (tagHtml !== lastMeTag) { lastMeTag = tagHtml; meTag.innerHTML = tagHtml; }

  if (state.phase === 'closed') {
    return;
  }

  if (state.hostConnected === false || Date.now() >= bannerUntil) banner.hidden = state.hostConnected !== false; // ("didn't take that" stays readable)
  if (state.hostConnected === false) banner.textContent = 'TV disconnected — waiting for it to come back…';

  let html;
  const myId = me.playerId;
  if (state.phase !== 'lobby') lobbyMaker.hidden = true; // a game started: the look panel closes
  if (state.phase === 'lobby') {
    if (!lobbyMaker.hidden && lobbyMode === 'pick') renderLobbyAnimals(); // someone took an animal
    html = `<div class="lobby-card">
        <div class="waiting-art">${meAvatar('avatar huge bob')}</div>
        <h1>You're in!</h1>
        <p>${state.players.length < 2 ? 'Get a friend to scan the QR code on the TV.' : 'The host is picking a game on the TV.'}</p>
        <p class="hint">${state.players.length} player${state.players.length === 1 ? '' : 's'} here</p>
      </div>
      <div class="lobby-actions">
        <button class="ghost-btn" data-lobby-maker>✏️ Change my look</button>
        <button class="ghost-btn shy-btn" data-shy aria-pressed="${you.shy ? 'true' : 'false'}" title="Never the answer in votes about people, no notes or date picks">${you.shy ? '🙈 Left out ✓' : '🙈 Leave me out'}</button>
      </div>
      ${you.shy ? '<p class="hint shy-note">You\'re left out of votes &amp; notes about people. Tap again to join in.</p>' : ''}
      ${state.settings && state.settings.teams ? (() => {
        // New payloads put our own team in `you`; older snapshots keep it on the roster.
        const own = state.players.find((/** @type {any} */ p) => p.id === myId) || {};
        const mineTeam = you.team !== undefined ? you.team : own.team;
        const other = mineTeam === 'red' ? 'blue' : 'red';
        return `<p class="team-badge team-${mineTeam}">You're on ${mineTeam === 'red' ? '🔴 RED' : '🔵 BLUE'}</p>
          <button class="ghost-btn" data-team="${other}">Switch to ${other === 'red' ? '🔴 Red' : '🔵 Blue'}</button>`;
      })() : ''}`;
  } else if (state.phase === 'gameover') {
    const list = /** @type {any[]} */ (g.standings || []);
    const top = list[0];
    const winners = top ? list.filter((s) => s.score === top.score) : [];
    const mine = list.findIndex((s) => s.nickname === you.nickname);
    const place = mine < 0 ? 0 : list[mine].place || mine + 1; // ties share the better placing
    html = '<h1>Game over</h1>' +
      (top ? `<p class="prompt">${winners.length > 1 ? `${winners.map((s) => esc(s.nickname)).join(' & ')} tie with ${top.score}!` : `${esc(top.nickname)} wins with ${top.score}!`}</p>` : '') +
      `<p>You finished #${place}${place && list.filter((s) => (s.place || 0) === place).length > 1 ? ' (tied)' : ''} with <strong>${myScore()}</strong> points.</p>
      ${you.rated ? '<p class="hint">Thanks — noted! 🙏</p>' : `<p class="hint">How was that game?</p><div class="rate-row"><button class="vote-btn" data-rate="1" aria-label="boring">😴</button><button class="vote-btn" data-rate="2" aria-label="good">🙂</button><button class="vote-btn" data-rate="3" aria-label="great">🤩</button></div>`}
      <p>Watch the TV for the next game.</p>
      ${/** @type {any} */ (window).CABIN ? '' : `<p><a class="hl-link" href="/highlights?room=${esc(state.code)}" target="_blank">📸 Tonight's highlights &amp; hall of fame</a></p>`}`;
      // (Not in the browser build: the highlights live in the TV's own browser, so a phone saw an empty page.)
  } else if (games[g.gameId]) {
    html = games[g.gameId].player(state);
  } else {
    html = legacyPlayer(state.phase, g, you) || `<h1>${esc(state.phase)}</h1>`;
  }

  // Only touch the DOM if this phone's screen actually changed — otherwise
  // another player's submit would wipe what you're typing/drawing.
  // Same screen (phase/round/step unchanged): patch in place, no re-animation.
  // A new prompt/question is a new screen (fresh, empty answer box) even within the same phase:
  // Campfire Quips asks two prompts in one phase, and a skipped question keeps the phase.
  const screenKey = [state.phase, g.round, g.step, g.chainIndex, g.subject, g.promptNumber, g.matchIndex, g.revealIndex, g.skipSeq,
    g.gameId === 'telephone' ? (you.submitted ? 'sent' : 'wait') : '',
    typeof g.prompt === 'string' ? g.prompt : '', typeof g.question === 'string' ? g.question : '', typeof g.blackCard === 'string' ? g.blackCard : ''].join('|');
  const screenChanged = screenKey !== lastScreenKey;
  const htmlChanged = html !== lastHtml;
  if (screenChanged) ddOn = false;
  // A patch in place (morph) keeps what's typed and running, but a game's bind() wires listeners to
  // the controls it found: if the update adds, removes or repurposes a control, morph would leave new
  // buttons with no listener (a tap that does nothing). Then the screen is rebuilt and bound again —
  // keeping what was typed — instead of patched.
  const sameScreen = !screenChanged && lastHtml !== null;
  // Parse the changed HTML once: controlsOf reads it and morph/rebuild reuses the same fragment.
  /** @type {DocumentFragment | null} */
  const parsed = htmlChanged ? parseHtml(html) : null;
  const sig = parsed ? controlsOf(parsed) : lastControls;
  if (parsed && sameScreen && sig === lastControls) {
    // Morph keeps the nodes, but server HTML doesn't carry this tap's local feedback: put the
    // disabled/"✓ Sent" state back on the same buttons right after the patch.
    const sentBefore = /** @type {{ btn: HTMLButtonElement, label: string | undefined, text: string }[]} */ (
      [...gameView.querySelectorAll('button.sent')].map((b) => {
        const btn = /** @type {HTMLButtonElement} */ (b);
        return { btn, label: btn.dataset.label, text: btn.textContent || '' };
      }));
    morph(gameView, parsed);
    lastHtml = html;
    if (tapLocked) for (const x of tapLocked) if (x.isConnected) x.disabled = true; // (morph keeps the tapped one's ✓)
    for (const sn of sentBefore) {
      if (!sn.btn.isConnected) continue;
      sn.btn.classList.add('sent');
      if (sn.label !== undefined) { sn.btn.dataset.label = sn.label; sn.btn.textContent = sn.text; }
    }
  } else if (parsed) {
    const kept = sameScreen ? keepInputs() : null;
    document.body.classList.remove('sending');
    lastScreenKey = screenKey;
    cleanups.forEach((fn) => fn());
    cleanups = [];
    gameView.textContent = '';
    gameView.appendChild(parsed);
    if (!sameScreen) { gameView.classList.remove('enter'); void gameView.offsetWidth; gameView.classList.add('enter'); }
    const needsInput = gameView.querySelector('form, [data-send], [data-tt], [data-st-pick], [data-st-card], #pad');
    // Buzz when it's your turn — only after the player has touched the page (browsers block it otherwise).
    const active = !navigator.userActivation || navigator.userActivation.hasBeenActive;
    if (!sameScreen && needsInput && lastHtml !== null && navigator.vibrate && active) navigator.vibrate(60);
    lastHtml = html;
    lastControls = sig;
    bind(g);
    if (kept) kept();
    const first = gameView.querySelector('form input');
    if (!kept && first && !('ontouchstart' in window)) /** @type {HTMLInputElement} */ (first).focus({ preventScroll: true });
  } else if (screenChanged) {
    lastScreenKey = screenKey;
  }
  applyDd();
  // Reset scroll only for a new server screen (not a local rebuild, e.g. picking Twotruths calls).
  if (screenChanged) window.scrollTo(0, 0);
  if (screenChanged || htmlChanged) screenRev++;
  syncTyping();
  syncReactRoom();
  countdown(g.endsAt, '#phone-timer', (/** @type {number} */ left) => { if (left <= 0) renderStatus(); });
  if (state.phase !== 'lobby') lobbyMaker.hidden = true;
  renderPace();
  renderStatus();
  fillAnswers();
}

/** What the last fill was for: the same screen in the same space isn't measured again. */
let lastFillKey = '';
/** Answers fill the phone: the buttons of a `.vote-list.fill` share the height that is left on the screen,
 * and each answer's text grows to fill its button (`.said`: a line someone wrote, its own box). Sizes are
 * searched off-screen (Rumpus.fitSize) and set before the browser paints; `data-fit` makes morph keep them.
 * @param {boolean} [force] */
function fillAnswers(force = false) {
  if (gameView.hidden || document.body.classList.contains('typing')) return; // (the keyboard halves the screen)
  const key = [screenRev, innerWidth, innerHeight, paceBar.hidden, paceBar.childElementCount, reactBar.hidden, sizeIx].join('|');
  if (!force && key === lastFillKey) return;
  lastFillKey = key;
  const said = /** @type {HTMLElement[]} */ ([...gameView.querySelectorAll('.said')]);
  const lists = /** @type {HTMLElement[]} */ ([...gameView.querySelectorAll('.vote-list.fill, .fav-pick')]);
  const btns = lists.flatMap((l) => /** @type {HTMLElement[]} */ ([...l.children]));
  if (!said.length && !btns.length) return;
  const { fitSize } = window.Rumpus;
  const scale = SIZES[sizeIx] || 1;
  for (const el of [...said, ...btns]) el.style.fontSize = '';
  /** @param {HTMLElement[]} els @param {number} maxPx @param {number} maxHeight */
  const grow = (els, maxPx, maxHeight) => {
    const sizes = els.map((el) => {
      const base = parseFloat(getComputedStyle(el).fontSize) || 20;
      return fitSize(el, { minPx: base, maxPx: Math.max(base, maxPx * scale), maxLines: 12, maxHeight });
    });
    els.forEach((el, i) => { el.dataset.fit = 'fill'; el.style.fontSize = sizes[i] + 'px'; });
  };
  grow(said, 44, innerHeight * 0.2);
  gameView.style.setProperty('--ans-h', '0px');
  const texts = btns.filter((b) => !b.querySelector('img:not(.avatar)')); // (a drawing keeps its own size)
  if (!texts.length) return;
  // Everything that isn't these buttons: header, prompt, gaps, pace bar, the emoji bar's room.
  const last = paceBar.hidden ? gameView : paceBar;
  const needs = texts.map((b) => b.offsetHeight).sort((a, b) => b - a); // at the smallest text, tallest first
  const mine = needs.reduce((n, x) => n + x, 0);
  const rest = last.offsetTop + last.offsetHeight - mine + Math.max(0, lastReactH) + 28 + 20; // body and #screen padding
  // A long answer keeps the height it needs; the others share what is left.
  let left = innerHeight - rest, n = needs.length;
  while (n > 1 && needs[needs.length - n] > left / n) { left -= needs[needs.length - n]; n--; }
  const h = Math.min(Math.floor(left / n), Math.round(innerHeight * 0.3));
  if (h > 56) gameView.style.setProperty('--ans-h', h + 'px');
  // Too many to fit without scrolling: still taller than the smallest button, so short answers read big.
  grow(texts, 64, Math.max(h, 68));
}
window.addEventListener('resize', () => fillAnswers());
if (document.fonts) void document.fonts.ready.then(() => fillAnswers(true));

/** The controls a screen's HTML has (tag + the attributes a bind() keys on), in order: when this
 * changes, a patch in place could leave a control without its listener. @type {string} */
let lastControls = '';
const CONTROLS = 'button, input, select, textarea, form, canvas, details, [data-live], [id]';
const LOOKS = /^(class|style|disabled|open|value|checked|selected|placeholder|title|alt|src|aria-.*)$/;
/** @param {string} html @returns {DocumentFragment} */
function parseHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl.content;
}
/** @param {DocumentFragment} content */
function controlsOf(content) {
  // Its place counts too: morph matches children by position, so a line that appears above a button swaps the
  // button for a new one, and the listeners bind() put on the old one are gone (a button that did nothing).
  const place = (/** @type {Element} */ el) => {
    const at = [];
    let n = /** @type {Node | null} */ (el);
    while (n && n !== content) {
      const key = n instanceof Element ? n.getAttribute('data-key') : null;
      at.push(key !== null ? 'k' + key : n.parentNode ? [...n.parentNode.childNodes].indexOf(/** @type {ChildNode} */ (n)) : 0);
      n = n.parentNode;
    }
    return at.join('.');
  };
  return [...content.querySelectorAll(CONTROLS)].map((el) => place(el) + ' ' + el.tagName + ' ' +
    [...el.attributes].filter((a) => !LOOKS.test(a.name)).map((a) => `${a.name}=${a.value}`).join(' ')).join('\n');
}
/** Remember what the player typed / opened on this screen; returns a function that puts it back
 * after a rebuild (matched by key, selecting the same occurrence of a repeated key). */
/** Which field this is across a redraw: its name, who the form is for (a Crush reply form is for one
 * note — text typed to one admirer must not land in the next admirer's box), and its keyed container.
 * @param {Element} f */
function fieldKey(f) {
  const form = f.closest('form');
  const forWho = form ? form.getAttribute('data-reply') || form.getAttribute('data-key') || '' : '';
  const keyed = f.closest('[data-key]');
  const own = keyed ? keyed.getAttribute('data-key') || '' : '';
  return `${f.getAttribute('name') || f.id || f.tagName}|${forWho}|${own}`;
}
/** @typedef {{ kind: 'id', id: string } | { kind: 'key', key: string, tag: string } | { kind: 'path', steps: { tag: string, index: number, key: string | null }[] }} FocusLocator */
/** A stable locator for a focused non-field control (id, data-key, else its element path). @param {HTMLElement} el @returns {FocusLocator | null} */
function focusLocator(el) {
  if (el.id) return { kind: 'id', id: el.id };
  const key = el.getAttribute('data-key');
  if (key != null) return { kind: 'key', key, tag: el.tagName };
  /** @type {{ tag: string, index: number, key: string | null }[]} */
  const steps = [];
  for (let n = /** @type {Node | null} */ (el); n && n !== gameView; n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const eln = /** @type {Element} */ (n);
    const p = n.parentNode;
    if (!p) return null;
    const same = [...p.children].filter((c) => c.tagName === eln.tagName);
    steps.unshift({ tag: eln.tagName, index: same.indexOf(eln), key: eln.getAttribute('data-key') });
  }
  return { kind: 'path', steps };
}
/** @param {FocusLocator | null} loc @returns {HTMLElement | null} */
function findFocusLocator(loc) {
  if (!loc) return null;
  if (loc.kind === 'id') {
    const el = document.getElementById(loc.id);
    return el instanceof HTMLElement && gameView.contains(el) ? el : null;
  }
  if (loc.kind === 'key') {
    const els = /** @type {NodeListOf<HTMLElement>} */ (gameView.querySelectorAll('[data-key]'));
    for (const el of els) if (el.getAttribute('data-key') === loc.key && (!loc.tag || el.tagName === loc.tag)) return el;
    return null;
  }
  /** @type {Element | null} */
  let cur = gameView;
  for (const st of loc.steps) {
    if (!cur) return null;
    const siblings = /** @type {Element[]} */ ([...cur.children]);
    const same = siblings.filter((c) => c.tagName === st.tag);
    /** @type {Element | null} */
    let next = null;
    if (st.key != null) next = siblings.find((c) => c.getAttribute('data-key') === st.key) || null;
    if (!next) next = same[st.index] || null;
    cur = next;
  }
  return cur instanceof HTMLElement ? cur : null;
}
function keepInputs() {
  const fields = /** @type {(HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[]} */ ([...gameView.querySelectorAll('input, textarea, select')]);
  /** @type {Map<string, { value: string, checked: boolean | null, scrollTop: number, scrollLeft: number, start: number | null, end: number | null, direction: string | null, focused: boolean }[]>} */
  const byKey = new Map();
  for (const f of fields) {
    let list = byKey.get(fieldKey(f));
    if (!list) { list = []; byKey.set(fieldKey(f), list); }
    /** @type {number | null} */
    let start = null;
    /** @type {number | null} */
    let end = null;
    /** @type {string | null} */
    let direction = null;
    try {
      if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) {
        start = f.selectionStart;
        end = f.selectionEnd;
        direction = f.selectionDirection;
      }
    } catch (e) { /* an input type without a text selection */ }
    list.push({
      value: f.value,
      checked: f instanceof HTMLInputElement && (f.type === 'checkbox' || f.type === 'radio') ? f.checked : null,
      scrollTop: f.scrollTop, scrollLeft: f.scrollLeft,
      start, end, direction, focused: f === document.activeElement,
    });
  }
  const opened = [...gameView.querySelectorAll('details')].map((d) => /** @type {HTMLDetailsElement} */ (d).open);
  const active = document.activeElement;
  /** @type {FocusLocator | null} */
  const focusLoc = active instanceof HTMLElement && active !== gameView && gameView.contains(active)
    && !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement)
    ? focusLocator(active) : null;
  const winX = window.scrollX, winY = window.scrollY;
  return () => {
    const now = /** @type {(HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[]} */ ([...gameView.querySelectorAll('input, textarea, select')]);
    /** @type {Map<string, number>} */
    const seen = new Map();
    for (const f of now) {
      const key = fieldKey(f);
      const at = seen.get(key) || 0;
      seen.set(key, at + 1);
      const list = byKey.get(key);
      const v = list && list[at];
      if (!v) continue;
      if (v.focused && document.activeElement !== f) f.focus({ preventScroll: true });
      if (v.checked !== null && f instanceof HTMLInputElement) f.checked = v.checked;
      else if (!(f instanceof HTMLInputElement && (f.type === 'checkbox' || f.type === 'radio')) && v.value !== f.value) f.value = v.value;
      const start = v.start, end = v.end;
      if (start !== null && end !== null && (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement)) {
        try { f.setSelectionRange(start, end, /** @type {'forward' | 'backward' | 'none' | undefined} */ (v.direction || undefined)); } catch (e) { /* an input type without a text selection */ }
      }
      if (f.scrollTop !== v.scrollTop) f.scrollTop = v.scrollTop;
      if (f.scrollLeft !== v.scrollLeft) f.scrollLeft = v.scrollLeft;
    }
    [...gameView.querySelectorAll('details')].forEach((d, i) => { if (opened[i] !== undefined) /** @type {HTMLDetailsElement} */ (d).open = opened[i]; });
    if (focusLoc) {
      const target = findFocusLocator(focusLoc);
      if (target && document.activeElement !== target) target.focus({ preventScroll: true });
    }
    if (window.scrollX !== winX || window.scrollY !== winY) window.scrollTo(winX, winY);
  };
}
/** Re-assert this tap's local Double Down toggle after a morph/rebuild (server HTML always says false).
 * Also clears the toggle once the control is gone (the answer was sent). */
function applyDd() {
  const dd = /** @type {HTMLElement | null} */ (gameView.querySelector('[data-dd]'));
  if (!dd) { ddOn = false; return; }
  dd.setAttribute('aria-pressed', String(ddOn));
  dd.classList.toggle('on', ddOn);
}

// One line under the header that always says what's going on (and that nothing is stuck).
const statusLine = /** @type {HTMLElement} */ (document.getElementById('status-line'));
/** @type {number | null} */
let statusTimer = null;
/** The endsAt the pending status timeout was set for (unchanged updates keep the same timer). */
let statusTimerEndsAt = 0;
let lastStatusHtml = '';
let lastStatusKind = '';
function renderStatus() {
  if (!state || !me || ended) { statusLine.hidden = true; return; }
  const g = state.gameState || {};
  const ph = String(state.phase || '');
  const myTurn = !!gameView.querySelector('form, [data-send]:not(:disabled), [data-tt], [data-herd], [data-st-pick], [data-st-card], #pad, canvas[data-touch], .pad-zone');
  const now = window.Rumpus.time.now();
  const late = g.endsAt && g.endsAt < now - 600;
  let text = '';
  let spin = false;
  if (ph === 'lobby') {
    const n = state.players.length;
    text = state.hostConnected === false ? 'TV is offline — waiting for it…' : n < 2 ? 'Waiting for more players to join…' : 'Waiting for the host to pick a game…';
    spin = true;
  } else if (ph === 'gameover') { text = state.night ? 'Next game of the lineup coming up…' : 'Game over — waiting for the host to pick the next game'; spin = true; }
  else if (late && !myTurn) { text = 'Time\'s up — waiting for the TV…'; spin = true; }
  else if (myTurn) text = '👉 Your turn';
  else if (/intro|roles|title/.test(ph)) { text = 'Get ready — the game is starting'; spin = true; }
  else if (/reveal|result|final|score|show/.test(ph)) text = '📺 Watch the TV';
  else { text = 'Waiting for the others…'; spin = true; }
  const html = (spin ? '<span class="spinner small" aria-hidden="true"></span>' : '') + esc(text);
  if (html !== lastStatusHtml) { lastStatusHtml = html; statusLine.innerHTML = html; }
  const kind = myTurn ? 'turn' : 'wait';
  if (kind !== lastStatusKind) { lastStatusKind = kind; statusLine.dataset.kind = kind; }
  statusLine.hidden = false;
  // Re-check once the timer runs out (no update may come while the TV finishes up). An update for
  // the same clock leaves the pending timeout alone instead of clearing and creating it again.
  const endsAt = g.endsAt && g.endsAt > now ? g.endsAt : 0;
  if (!endsAt) {
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
    statusTimerEndsAt = 0;
  } else if (endsAt !== statusTimerEndsAt || !statusTimer) {
    if (statusTimer) clearTimeout(statusTimer);
    statusTimerEndsAt = endsAt;
    statusTimer = window.setTimeout(() => { statusTimer = null; statusTimerEndsAt = 0; renderStatus(); }, endsAt - now + 700);
  }
}

// Majority-vote pace buttons: skip question / hurry up / next.
const paceBar = /** @type {HTMLElement} */ (document.getElementById('pace-bar'));
/** Last pace-bar HTML: unrelated renders leave its buttons alone. */
let lastPaceHtml = '';
/** @type {Record<string, { label: string, done: string }>} */
const PACE = {
  skipq: { label: '🔄 Skip this question', done: 'Voted to skip' },
  hurry: { label: '⏩ Hurry them up', done: 'Voted to hurry' },
  wrap: { label: '⏭ End this round', done: 'Voted to end it' },
  ready: { label: '▶ Next', done: 'Ready' },
};
function renderPace() {
  const pc = state && state.pace;
  if (!pc || !pc.allowed || !pc.allowed.length || ended) { paceBar.hidden = true; return; }
  const answering = !!gameView.querySelector('form, [data-send]:not(.like-btn), [data-tt], [data-st-pick], [data-st-card], #pad');
  const show = pc.allowed.filter((/** @type {any} */ k) => (k === 'skipq' ? answering : k === 'hurry' ? !answering : true));
  if (!show.length) { paceBar.hidden = true; return; }
  const mine = (state.you && state.you.paceVotes) || [];
  const html = show.map((/** @type {any} */ k) => `<button class="pace-btn ${mine.includes(k) ? 'on' : ''}" data-pace="${k}" ${mine.includes(k) ? 'disabled' : ''}>
      ${mine.includes(k) ? '✓ ' + PACE[k].done : PACE[k].label} <small>${pc.counts[k] || 0}/${pc.need}</small></button>`).join('');
  paceBar.hidden = false;
  if (html !== lastPaceHtml) { lastPaceHtml = html; morph(paceBar, html); }
}
paceBar.addEventListener('click', (e) => {
  const b = hit(e.target, '[data-pace]');
  if (!b || b.disabled) return;
  socket.emit('player:vote', { kind: b.dataset.pace });
  window.Rumpus.haptic(20);
});

function bind(/** @type {any} */ g) {
  const impl = games[g.gameId];
  // rerender(): a renderer changed local UI state (e.g. picked a spell, now picks a target).
  // render() recomputes the HTML anyway; keeping lastHtml lets same controls morph in place.
  const rerender = () => render();
  if (impl && impl.bind) impl.bind(gameView, { send, sendFast, state, rerender, formSent, onCleanup: (/** @type {() => void} */ fn) => cleanups.push(fn) });
}

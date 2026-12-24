/* Rumpus host (TV) view — renderer of room:stateUpdate. AGPLv3, see LICENSE. */
'use strict';

const { esc, store, sfx, countdown, games, av, sprites, music, fx, morph, clock, playerImg, playerUrl, fitAll, fillSize, hit } = window.Rumpus;
const socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true, reconnectionDelay: 400, reconnectionDelayMax: 3000 });
window.Rumpus.time.sync(socket);
// Real-time games (Lantern Lake) stream positions to the TV 30×/s outside the normal state push.
socket.on('room:frame', (/** @type {Record<string, any>} */ f) => { window.Rumpus.frame = f; });

const codeEl = /** @type {HTMLElement} */ (document.getElementById('room-code'));
const phaseView = /** @type {HTMLElement} */ (document.getElementById('phase-view'));
const playerList = /** @type {HTMLElement} */ (document.getElementById('player-list'));
const controls = /** @type {HTMLElement} */ (document.getElementById('controls'));
const fsBtn = /** @type {HTMLElement} */ (document.getElementById('fs-btn'));
const overlay = /** @type {HTMLElement} */ (document.getElementById('start-overlay'));
const timerbar = /** @type {HTMLElement} */ (document.getElementById('timerbar'));

/** Latest room:stateUpdate from the server (plain JSON, shape varies by game). @type {any} */
let state = null;
/** The static game list: sent with lobby/gameover updates and once per TV connection, kept here
 * so gameplay updates can leave it out. @type {any[]} */
let availableGames = [];
/** @param {any} msg */
function rememberGames(msg) {
  if (msg && Array.isArray(msg.availableGames)) availableGames = msg.availableGames;
}
/** @returns {any[]} */
function gameList() { return availableGames; }
/** After a game: the scores are showing (false) or the game menu (true). */
let pickNext = false;
// The browser build asks before reloading for an update (web/offline.js): not while people are in the room.
/** @type {any} */ (window).cfBusy = () => !!((state && state.players && state.players.length) || document.querySelector('.lan-help')); // (a reload closed the 📶 box under the button)
/** @type {string | null} */
let roomCode = null;
/** Games with French content (others use English question banks). */
const FRENCH_GAMES = ['quiplash', 'mostlikely', 'majority', 'telephone', 'minigames', 'looncall', 'lantern'];
document.body.classList.toggle('cb', store('rumpus.cb') === true); // colour-blind palette (this TV)
document.body.classList.toggle('calm', store('rumpus.calm') === true); // 🕊 calm: no shakes, wipes, flashes (this TV)
// Test tools (bot players) show with /host?debug=1 or /host?bots=1.
const TEST_TOOLS = (() => { try { return /[?&](debug|bots)=1/.test(location.search) || localStorage.getItem('rumpus.debug') === '1'; } catch (e) { return false; } })();
let baseUrl = location.origin;
/** @type {string | null} */
let lastPhaseKey = null;
/** The game whose title card was shown (null between games): a new one gets its own. @type {string | null} */
let startedGame = null;
let lastPlayerCount = 0;
/** @type {Map<string, number>} */
let prevScores = new Map();
/** @type {number | null} */
let lastRoundSeen = null;
/** @type {{ endsAt: number | null, total: number }} */
/** @type {{ endsAt: number | null, total: number, key?: string | null, start?: number }} */
let timerTotal = { endsAt: null, total: 1 };
let wiping = false;
/** @type {string | null} */
let pendingHtml = null;
/** the phase pendingHtml belongs to */
let pendingPhase = '';
/** @type {any[]} awards shown at game over */
let lastAwards = [];

const scene = window.Rumpus.background(document.getElementById('bg'), { fps: 12 });
/** @type {number | null} */
let sidebarTimer = null;
let rosterKey = '';
/** The in-game buttons (#controls) as last drawn: redrawn only when they change. */
let controlsHtml = '';
/** The sidebar team bar / player list HTML as last drawn (skip identical morphs). */
let teamBarHtml = '';
let playerListHtml = '';
/** Last full phase-view HTML drawn (wipe path included): skip identical morphs and the fit. @type {string | null} */
let lastPhaseHtml = null;
/** In a game the player strip is hidden; flash it for 5 s when someone joins, leaves or reconnects. */
function peekSidebar() {
  document.body.classList.add('sidebar-peek');
  if (sidebarTimer) clearTimeout(sidebarTimer);
  sidebarTimer = setTimeout(() => document.body.classList.remove('sidebar-peek'), 5000);
}

// --- press start (unlocks audio) -----------------------------------------------
overlay.addEventListener('click', async () => {
  overlay.hidden = true;
  await music.enable();
  music.play(cueFor(state));
});

// "Now playing" toast, like a radio station in a racing game.
const nowPlaying = /** @type {HTMLElement} */ (document.getElementById('now-playing'));
/** @type {number | null} */
let npTimer = null;
music.onTrack((/** @type {{ name: string }} */ { name }) => {
  nowPlaying.innerHTML = `♪ ${esc(name)}`;
  nowPlaying.classList.remove('show'); void nowPlaying.offsetWidth; nowPlaying.classList.add('show');
  if (npTimer) clearTimeout(npTimer);
  npTimer = setTimeout(() => nowPlaying.classList.remove('show'), 4000);
});

// How-to-play cards shown when a game starts.
/** How-to-play lines per game (intro card + narrator). @type {Record<string, string[]>} */
const RULES = {
  quiplash: ['You get 2 prompts — a rival gets each one too', 'Everyone else votes: who\'s funnier?', 'Win every vote = SHUTOUT bonus (4+ players)'],
  fibbage: ['Write a believable fake answer', 'Find the TRUE answer among the lies', 'Points for every friend you fool'],
  trivia: ['Pick the right answer — fast!', 'Answer streaks add bonus points 🔥', 'Last place picks the next category'],
  closest: ['Guess the number', 'Closest gets the most points', 'Exact hit = BULLSEYE bonus'],
  majority: ['Type what everyone ELSE will say', 'Then the room votes which answers count as the herd', 'Match anyone to score — the bigger the herd, the more you get'],
  mostlikely: ['Vote which friend fits the prompt', 'Vote with the majority to score', 'No hard feelings… probably'],
  imposter: ['Everyone gets a secret word — except one', 'Give a one-word clue', 'Vote out the imposter!'],
  twotruths: ['Your phone secretly says TRUTH or LIE', 'Answer the confession — real or made up', 'Call everyone else\'s: points for right calls and for fooling people'],
  telephone: ['Write a phrase, draw, describe, repeat', 'Watch the chains go off the rails', 'Vote for the best doodle'],
  cah: ['A Card Czar reads the prompt', 'Everyone plays their worst card', 'The Czar picks a winner — everyone else ❤ a favourite'],
  storm: ['Secret roles: most of you are Cottagers — a few are Raccoons', 'The leader picks a crew; everyone votes; the crew secretly helps or sabotages', 'Most chores done: Cottagers win — unless the Raccoons unmask the Lookout'],
  crush: ['Slip notes to your crushes — phones only', 'Reply, then secretly pick a date', 'It’s a date only if they pick you too'],
  lantern: ['Tilt your phone to glide (or drag on the circle)', 'Short scenes: fireflies, moonbeam, tag, lily pad, ducklings…', 'One of them: everyone steers the same raft'],
  deepend: ['Name something in the category: not the obvious thing', 'The rarer your answer, the deeper you dive', 'Off the chart? The judge 🤖 or the room decides if it counts'],
  looncall: ['Listen to the loon\'s call', 'Tap the same rhythm back on your phone', 'Nail it together for IN SYNC bonuses'],
  minigames: ['Quick real-time challenges on your phone', 'Fourteen minis — the rules show before each one', 'Turn on Teams for Red vs Blue!'],
};
// --- narrator (Rocco reads prompts aloud and in a speech bubble) -------------
let lastSpoken = '';
/** The Deep End's answer judge (public/judge.js): load the model while people type, then score the
 * off-chart answers the game asks about (`askJudge`) and send the scores back. Each question once.
 * @type {number | null} */
let judgedAsk = null;
/** @param {any} g */
function judgeAnswers(g) {
  if (!g || !g.judgeWarm) return;
  const judge = window.Rumpus.judge;
  if (!judge) return;
  judge.warm();
  const a = g.askJudge;
  if (!a || a.id === judgedAsk) return;
  judgedAsk = a.id;
  void judge.ask(a.q, a.items.map((/** @type {{ text: string }} */ x) => x.text)).then((scores) => {
    if (!scores) return;
    /** @type {Record<string, number>} */
    const byKey = {};
    a.items.forEach((/** @type {{ key: string }} */ x, /** @type {number} */ i) => { if (typeof scores[i] === 'number') byKey[x.key] = /** @type {number} */ (scores[i]); });
    socket.emit('host:judge', { id: a.id, scores: byKey });
  });
}

/** @param {string} gameId */
function narrateIntro(gameId) {
  const meta = gameList().find((/** @type {{id: string}} */ x) => x.id === gameId);
  const rule = (RULES[gameId] || [])[0];
  if (meta) window.Rumpus.host.say(`${meta.name}! ${rule || ''}`);
}
/** @type {number[]} */
let voiceTimers = [];
let voiceKey = '';
let voiceRun = 0;
/** A later line of the same screen (and the first one after the title card) lets the line before it finish, this long at most. */
const FINISH_MS = 3500;
/** @type {string | null} */
let voiceLine = null;
/** Say what this screen says (public/narrate.js): once when it appears, again when its line changes (the next
 * confession, "Where will it land?"), then its timed lines. Lines of the screen before that haven't started
 * are dropped. @param {any} st @param {string} key @param {boolean} fresh a game just started */
function narrateScreen(st, key, fresh) {
  const { narration, host } = window.Rumpus;
  if (fresh) lastSpoken = ''; // the same opening line is said again in the next game
  const text = narration.line(st, lastAwards);
  if (key === voiceKey && text === voiceLine) return;
  const same = key === voiceKey; // the next confession, on the screen that showed the last one
  if (!same && st.phase === 'lobby') host.stop(); // the game was ended: he doesn't go on over the menu
  voiceKey = key; voiceLine = text;
  voiceTimers.forEach((t) => clearTimeout(t));
  const run = ++voiceRun;
  // While the title card is up its own line is playing: the screen's line follows it.
  const wait = Math.max(0, introUntil - Date.now());
  const all = [...(text ? [{ at: 0, text }] : []), ...narration.steps(st)].filter((x) => x.text !== lastSpoken);
  if (all.length && wait + all[0].at > 0) void host.prepare(all[0].text);
  // (40 ms: never in the same task as the screen change — one long freeze on a slow TV.)
  /** @param {string} t @param {number} until */
  const speak = (t, until) => {
    if (run !== voiceRun) return; // another screen
    if (Date.now() < until && host.speaking()) { setTimeout(() => speak(t, until), 100); return; }
    lastSpoken = t; host.say(t);
  };
  voiceTimers = all.map((x) => window.setTimeout(() => speak(x.text, wait || x.at || same ? Date.now() + FINISH_MS : 0), Math.max(40, wait + x.at)));
}
/** When the current intro card goes away (showIntro). */
let introUntil = 0;
/** The title card on screen, and Storm Watch's one still to come. @type {HTMLElement | null} */
let introCard = null;
/** @type {number | undefined} */
let introTimer;
/** The screen under the title card moved on (Skip, a vote, End): the card must not cover the next one. */
function endIntro() {
  clearTimeout(introTimer);
  introUntil = 0;
  if (introCard) introCard.remove();
  introCard = null;
  document.querySelectorAll('.storm-transition').forEach((el) => el.remove());
}

function showIntro(/** @type {any} */ gameId) {
  const meta = gameList().find((/** @type {any} */ g) => g.id === gameId);
  if (!meta) return;
  const el = document.createElement('div');
  el.className = 'intro-card';
  // Like slotting a cartridge into the console: it slides up into place, then the rules.
  el.innerHTML = `<div class="intro-inner">
      <div class="intro-cart">${cartHtml(gameId, meta.name, 'big')}</div>
      <div class="intro-title">${esc(meta.name)}</div>
      <ol class="intro-rules">${(RULES[gameId] || []).map((r) => `<li>${esc(r)}</li>`).join('')}</ol>
      <div class="intro-crew">${state.players.map((/** @type {any} */ p) => playerImg(p, 'avatar big bob')).join('')}</div>
    </div>`;
  document.body.appendChild(el);
  introCard = el;
  introUntil = Date.now() + 4000;
  setTimeout(() => el.classList.add('out'), 3800);
  setTimeout(() => el.remove(), 4400);
}


// --- volume sliders (top bar during games, and in ⚙ Settings on the menu) ----------------------------
document.addEventListener('input', (e) => {
  const el = e.target instanceof HTMLInputElement && e.target.dataset.vol ? e.target : null;
  if (!el) return;
  const kind = /** @type {'music' | 'sfx'} */ (el.dataset.vol);
  music.setVolume(kind, Number(el.value) / 100);
  const top = /** @type {HTMLInputElement | null} */ (document.getElementById('vol-' + kind));
  if (top) top.value = el.value;
});
document.addEventListener('change', (e) => { if (e.target instanceof HTMLInputElement && e.target.dataset.vol === 'sfx') sfx.pop(); });
for (const kind of ['music', 'sfx']) {
  const el = /** @type {HTMLInputElement} */ (document.getElementById('vol-' + kind));
  el.value = String(Math.round(music.volumes()[kind] * 100));
  el.addEventListener('input', () => music.setVolume(kind, Number(el.value) / 100));
  // Preview the effects volume once, when the slider is released (not on every step).
  if (kind === 'sfx') el.addEventListener('change', () => sfx.pop());
}

// Work out the address phones should use. If the TV opened us via localhost,
// fall back to the server's LAN IP so the QR code actually works.
fetch('/api/info').then((r) => r.json()).then((info) => {
  const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(location.hostname);
  if (info.publicUrl) baseUrl = info.publicUrl;
  else if (local && info.lan && info.lan.length) baseUrl = info.lan[0];
  updateJoinInfo();
}).catch(() => {});

function joinUrl(/** @type {any} */ withCode) {
  return baseUrl + '/play' + (withCode && roomCode ? '?code=' + roomCode : '');
}

const startJoin = /** @type {HTMLElement} */ (document.getElementById('start-join'));
function updateJoinInfo() {
  if (roomCode) {
    /** @type {HTMLImageElement} */ (document.getElementById('start-qr')).src = window.Rumpus.qrSrc(joinUrl(true));
    /** @type {HTMLElement} */ (document.getElementById('start-code')).textContent = roomCode;
    /** @type {HTMLElement} */ (document.getElementById('start-addr')).textContent = joinUrl(false).replace(/^https?:\/\//, '');
    startJoin.hidden = false;
  }
  if (state && (state.phase === 'lobby' || state.phase === 'gameover')) render();
}

// --- connection / room resume ------------------------------------------------

/** This TV's room (code + key), kept so a reload — or closing and reopening the browser — takes
 * the same room back. In the browser build a second TV tab keeps its own, per tab, so it can't
 * take over the first tab's room. @param {{ code: string, hostToken: string } | null} [v] */
function hostSeat(v) {
  const cabin = /** @type {any} */ (window).CABIN;
  if (!(cabin && cabin.secondTab && cabin.secondTab())) return v === undefined ? store('rumpus.host') : store('rumpus.host', v);
  try {
    if (v === undefined) return JSON.parse(sessionStorage.getItem('rumpus.host2') || 'null');
    if (v === null) sessionStorage.removeItem('rumpus.host2'); else sessionStorage.setItem('rumpus.host2', JSON.stringify(v));
  } catch (e) { return null; }
  return v;
}
// Browser build: the game runs in this page, so leaving it mid-game ends that game (the room and
// everyone's seat come back). Ask first. (Docker: the server keeps the game; reload freely.)
window.addEventListener('beforeunload', (e) => {
  const inGame = state && !['lobby', 'gameover'].includes(state.phase);
  if (!(/** @type {any} */ (window).CABIN) || !inGame) return;
  e.preventDefault();
  e.returnValue = '';
});

socket.on('connect', () => {
  document.body.classList.remove('offline');
  if (replaced) return;
  const saved = hostSeat();
  if (saved && saved.code && saved.hostToken) socket.emit('host:resume', saved);
  else socket.emit('host:createRoom');
});
socket.on('host:resumeFailed', () => { hostSeat(null); socket.emit('host:createRoom'); });
socket.on('host:roomCreated', (/** @type {any} */ msg) => {
  roomCode = msg.code;
  codeEl.textContent = msg.code || 'ERR';
  if (msg.code) hostSeat({ code: msg.code, hostToken: msg.hostToken });
  updateJoinInfo();
});
// Another TV screen took this room over. Leave the saved room key alone (that screen uses it now)
// and stop asking for rooms here until a reload.
let replaced = false;
socket.on('host:replaced', () => {
  replaced = true;
  lastPhaseHtml = null;
  phaseView.innerHTML = '<h1>This room was opened on another screen.</h1><p>Reload to start a new room here.</p>';
});
socket.on('room:stateUpdate', (/** @type {any} */ msg) => { rememberGames(msg); state = msg; window.Rumpus.setState(msg); render(); });
socket.on('room:reaction', (/** @type {any} */ r) => {
  fx.reaction(esc(r.emoji), playerUrl({ id: r.playerId, avatar: r.avatar, look: r.look }), esc(r.nickname));
  sfx.pop();
});
socket.on('disconnect', () => document.body.classList.add('offline'));
// Browser build: the broker still holds this room's name (the last TV page crashed); web/host-entry.js keeps trying.
// Still taken after a minute and nobody has joined: another TV on the public build really has this
// code (the broker's names are shared by everyone) — retrying it forever left this TV unreachable,
// and phones typing it found the other household's TV. A new room with a new code instead.
document.addEventListener('cf:room-taken', () => {
  if (state && state.phase === 'lobby' && !state.players.length) { hostSeat(null); location.reload(); return; }
  fx.banner('PHONES CAN\'T JOIN YET\nStill opening the room — give it a minute');
});
socket.on('room:event', (/** @type {any} */ ev) => {
  if (ev.type === 'skipped') { fx.banner('QUESTION SKIPPED!\nFresh one coming up'); sfx.whoosh(); }
  else if (ev.type === 'hurry') { fx.banner('HURRY UP!\n10 SECONDS LEFT'); sfx.boo(); }
  else if (ev.type === 'wrap') { fx.banner('ROUND OVER!\nThe room voted to move on'); sfx.whoosh(); }
  // Back after a TV reload / server restart: the room and seats were kept, the game was not.
  else if (ev.type === 'interrupted') fx.banner(`WE'RE BACK!\n${String(ev.game || 'The game').toUpperCase()} was cut short — pick it again`);
  else if (ev.type === 'ready') sfx.whoosh();
  else if (ev.type === 'resumed') fx.banner(`WE'RE BACK!\n${String(ev.game || 'The game').toUpperCase()} picks up where it left off`);
  // A game bug was caught on the server: say so rather than sit silently (see core/rooms.js glitch).
  else if (ev.type === 'glitch') { fx.banner('SOMETHING WENT WRONG!\nPress Skip — or End if it stays stuck'); sfx.boo(); }
});

// --- loading card (TV) ---------------------------------------------------------
const loadingEl = document.createElement('div');
loadingEl.id = 'tv-loading';
loadingEl.className = 'tv-loading';
loadingEl.hidden = true;
document.body.appendChild(loadingEl);
/** @type {number | null} */
let loadingTimer = null;
/** @param {string} text */
function showLoading(text) {
  loadingEl.innerHTML = `<div class="spinner" aria-hidden="true"></div><p>${esc(text)}</p>`;
  loadingEl.hidden = false;
  if (loadingTimer) clearTimeout(loadingTimer);
  loadingTimer = window.setTimeout(hideLoading, 8000); // never hang on it
}
function hideLoading() {
  loadingEl.hidden = true;
  if (loadingTimer) clearTimeout(loadingTimer);
  loadingTimer = null;
}

// --- input --------------------------------------------------------------------

/** Ask yes/no on the TV itself. The browser's confirm() popup takes the page out of full screen
 * (every "End this game?" kicked the TV out of it), so this is a box in the page instead: ◀ ▶ to
 * choose, OK to pick, Back / Escape to cancel; the mouse works too.
 * @param {string} text @param {string} [yes] @returns {Promise<boolean>} */
function askTv(text, yes = 'Yes') {
  // A native modal <dialog>: the page behind is inert (no clicks or focus reach the menu), it sits in
  // the top layer — so full screen stays on, unlike confirm() — and Esc closes it. Focus goes back to
  // what had it when it closes (the browser does that). Cancel is the safe action, so it starts focused.
  const box = document.createElement('dialog');
  box.className = 'tv-ask';
  box.setAttribute('aria-labelledby', 'tv-ask-text');
  box.innerHTML = `<form method="dialog" class="retro-box tv-ask-box"><p class="tv-ask-text" id="tv-ask-text"></p><div class="tv-ask-btns"><button value="no" class="tv-ask-no" autofocus>Cancel</button><button value="yes" class="tv-ask-yes"></button></div></form>`;
  /** @type {HTMLElement} */ (box.querySelector('.tv-ask-text')).textContent = text;
  /** @type {HTMLElement} */ (box.querySelector('.tv-ask-yes')).textContent = yes;
  document.body.appendChild(box);
  const no = /** @type {HTMLButtonElement} */ (box.querySelector('.tv-ask-no'));
  const ok = /** @type {HTMLButtonElement} */ (box.querySelector('.tv-ask-yes'));
  box.showModal();
  return new Promise((resolve) => {
    /** @param {KeyboardEvent} e */
    const keys = (e) => {
      // The box owns the remote while it is open (the menu's own arrow/OK/Back handling must not run).
      // OK/Enter presses the focused button natively; Esc closes the dialog natively.
      e.stopPropagation();
      if (isBack(e)) { e.preventDefault(); box.close('no'); return; } // the remote's Back isn't Esc
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        (document.activeElement === ok ? no : ok).focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', keys, true);
    box.addEventListener('click', (e) => e.stopPropagation()); // (the page's click handlers aren't for these buttons)
    box.addEventListener('close', () => {
      window.removeEventListener('keydown', keys, true);
      const v = box.returnValue === 'yes'; // Esc / Back set no value: "dismissed", i.e. no
      box.remove();
      resolve(v);
    }, { once: true });
  });
}

document.addEventListener('click', (e) => {
  const kick = hit(e.target, '[data-kick]');
  if (kick) {
    const p = state && state.players.find((/** @type {any} */ x) => x.id === kick.dataset.kick);
    if (p) void askTv(`Kick ${p.nickname}?`, 'Kick').then((yes) => { if (yes) socket.emit('host:kickPlayer', { playerId: p.id }); });
    return;
  }
  const pickBtn = hit(e.target, '.game-pick');
  if (pickBtn && pickBtn.getAttribute('aria-disabled') === 'true') {
    // Too few players for it: say what it needs (only on a press; nothing on the cartridge itself).
    pickBtn.classList.remove('nope'); void pickBtn.offsetWidth; pickBtn.classList.add('nope');
    remoteToast(pickBtn.dataset.min || '');
    return;
  }
  if (pickBtn) {
    // Show a loading card until the game's first screen arrives (content is being drawn).
    const name = (pickBtn.querySelector('.game-name') || pickBtn).textContent || '';
    showLoading(`Loading ${name.trim()}…`);
    return socket.emit('host:startGame', { gameId: pickBtn.dataset.gameId });
  }
  const act = hit(e.target, '[data-act]');
  if (!act) return;
  if (act.dataset.act === 'skip') socket.emit('host:skip');
  if (act.dataset.act === 'picknext' || act.dataset.act === 'scores') { pickNext = act.dataset.act === 'picknext'; render(); }
  if (act.dataset.act === 'lineup' || act.dataset.act === 'lineup-del' || act.dataset.act === 'lineup-clear') {
    const id = act.dataset.id || '';
    const delAt = Number(act.dataset.i);
    const pickedId = detailId; // before render(): a redraw that drops the focused ✕ can move the focus (and the pick)
    if (act.dataset.act === 'lineup') lineup = lineup.includes(id) ? lineup.filter((x) => x !== id) : [...lineup, id];
    else if (act.dataset.act === 'lineup-del') lineup.splice(Number(act.dataset.i), 1);
    else lineup = [];
    sfx.pop();
    render(); // its detail line is rebuilt above too (the lineup button says what it does now)
    // With the remote, the focus stays where the press was: ＋ Add stays on ＋ Add; a ✕ goes to the ✕ that
    // took its place (or the one before it), then ▶ Play; Clear (nothing left) goes back to the picked cartridge.
    // (A plain '.lineup-play, .game-pick' query returned the first cartridge, and the wheel spun back to it.)
    const q = (/** @type {string} */ sel) => /** @type {HTMLElement | null} */ (document.querySelector(sel));
    const again = act.dataset.act === 'lineup' ? q('.lineup-add')
      : (act.dataset.act === 'lineup-del' && (q(`.lineup-del[data-i="${delAt}"]`) || q(`.lineup-del[data-i="${delAt - 1}"]`))) ||
        q('.lineup-play') || q(`.shelf .game-pick[data-game-id="${pickedId}"]`) || q('.shelf .game-pick');
    if (again && document.body.classList.contains('kbd')) again.focus({ preventScroll: true });
  }
  if (act.dataset.act === 'lineup-play' && lineup.length) {
    // Too few players for every game in it: the server would refuse, so say why and keep the lineup.
    const min = Math.min(...lineup.map((x) => Number((gameList().find((/** @type {any} */ gm) => gm.id === x) || {}).minPlayers) || 2));
    if (state.players.length < min) { remoteToast(`Needs ${min}+ players`); return; }
    socket.emit('host:startNight', { games: lineup });
    lineup = [];
  }
  if (act.dataset.act === 'fullscreen') fsBtn.click();
  if (act.dataset.act === 'genre') {
    genre = act.dataset.genre || 'all';
    render();
    // The shelf now holds that kind only: its first cartridge comes to the middle (the tab keeps the focus).
    const first = /** @type {HTMLElement | null} */ (document.querySelector('.shelf .game-pick'));
    if (first) { showDetail(first); centreCart(first, true); }
  }
  if (act.dataset.act === 'surprise') surprise();
  if (act.dataset.act === 'edit-players') { editPlayers = !editPlayers; render(); }
  if (act.dataset.act === 'stats') {
    statsOpen = !statsOpen; moreOpen = false;
    render();
    const t = /** @type {HTMLElement | null} */ (document.querySelector(statsOpen ? '.stats-box .stats-link' : '.stats-btn'));
    if (t) t.focus();
  }
  if (act.dataset.act === 'more') {
    moreOpen = !moreOpen; statsOpen = false;
    render();
    // With a remote: focus moves into the panel, and back to its button when it closes.
    const target = moreOpen ? document.querySelector('.settings-more input, .settings-more select') : document.querySelector('.more-btn');
    if (target) /** @type {HTMLElement} */ (target).focus();
  }
  if (act.dataset.act === 'lan-help') { moreOpen = false; render(); document.dispatchEvent(new CustomEvent('cf:lan-help')); } // web/host-entry.js
  if (act.dataset.act === 'bots') socket.emit('host:addBots', { count: +act.dataset.n, speed: +(act.dataset.speed || 1) });
  if (act.dataset.act === 'nobots') socket.emit('host:removeBots');
  if (act.dataset.act === 'end') void askTv('End this game and go back to the menu?', 'End game').then((yes) => { if (yes) socket.emit('host:endGame'); });
  if (act.dataset.act === 'newroom') {
    void askTv('Close this room and make a new one? Everyone will need to rejoin.', 'New room').then((yes) => {
      if (!yes) return;
      hostSeat(null);
      location.reload();
    });
  }
});
document.addEventListener('change', (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target);
  if (t.id === 'set-rounds') socket.emit('host:settings', { rounds: t.value === '' ? null : +t.value });
  else if (t.id === 'game-rounds') socket.emit('host:settings', { game: t.dataset.game, rounds: t.value === '' ? null : +t.value });
  else if (t.id === 'game-timer') socket.emit('host:settings', { game: t.dataset.game, timerScale: t.value === '' ? null : +t.value });
  else if (t.id === 'set-timer') socket.emit('host:settings', { timerScale: +t.value });
  else if (t.id === 'set-spicy') socket.emit('host:settings', { spicy: t.checked });
  else if (t.id === 'set-tutorial') socket.emit('host:settings', { tutorial: t.checked });
  else if (t.id === 'set-teams') socket.emit('host:settings', { teams: t.checked });
  else if (t.id === 'set-lang') socket.emit('host:settings', { lang: t.value });
  else if (t.id === 'set-narrator') window.Rumpus.host.setEnabled(t.checked);
  else if (t.id === 'set-voice') { window.Rumpus.host.setVoice(t.value); window.Rumpus.host.say(t.value === 'classic' ? 'Beep boop. Classic voice.' : t.value.startsWith('sys:') ? 'G\'day! I will be your host tonight.' : 'Hi! I will be your host tonight.'); }
  else if (t.id === 'set-cb') { store('rumpus.cb', t.checked); document.body.classList.toggle('cb', t.checked); }
  else if (t.id === 'set-calm') { store('rumpus.calm', t.checked); document.body.classList.toggle('calm', t.checked); }
  // Every change says what it did (from across the room you can't tell a checkbox moved).
  const on = (/** @type {boolean} */ v) => (v ? 'on' : 'off');
  const optText = () => { const sel = /** @type {HTMLSelectElement} */ (/** @type {unknown} */ (t)); return sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].text : t.value; };
  /** @type {Record<string, () => string>} */
  const NOTES = {
    'set-rounds': () => `🔁 Rounds: ${optText()}`, 'set-timer': () => `⏱ Timers: ${optText()}`,
    'game-rounds': () => `🔁 ${gameName(t.dataset.game)}: ${optText()}`, 'game-timer': () => `⏱ ${gameName(t.dataset.game)}: ${optText()}`,
    'set-tutorial': () => `🎓 Cottage Olympics how-to slides ${on(t.checked)}`,
    'set-spicy': () => `🌶 18+ prompts ${on(t.checked)}`, 'set-teams': () => (t.checked ? '👥 Teams on — phones pick red or blue' : '👥 Teams off'),
    'set-lang': () => `🌐 ${optText()}`, 'set-narrator': () => `🗣 Narrator ${on(t.checked)}`,
    'set-cb': () => `👁 Colour-blind colours ${on(t.checked)}`, 'set-calm': () => `🕊 Calm ${on(t.checked)}`,
  };
  if (NOTES[t.id]) { remoteToast(NOTES[t.id]()); sfx.pop(); }
});
// Presses on the TV (mouse, or OK on the remote) pop like the phones' taps; a soft click to go with it.
/** @param {Element | null} el */
function pressFx(el) {
  const b = /** @type {HTMLElement | null} */ (el && el.closest('button, .toggle'));
  if (!b || /** @type {HTMLButtonElement} */ (b).disabled) return;
  // Not on a cartridge: the pop's transform would knock the picked cartridge out of its lift (it has its own feel).
  if (!b.matches('.cart')) { b.classList.remove('tap'); void b.offsetWidth; b.classList.add('tap'); }
  if (!b.matches('.game-pick, [data-act="more"]')) sfx.tick(); // (a game start or the panel has its own sound/feel)
}
document.addEventListener('pointerdown', (e) => pressFx(e.target instanceof Element ? e.target : null), { passive: true });
document.addEventListener('animationend', (e) => { if (e.target instanceof Element && e.animationName === 'tap-pop') e.target.classList.remove('tap'); });
fsBtn.addEventListener('click', () => {
  // Fullscreen can be refused (no user gesture, kiosk mode) — that's fine, just stay windowed.
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
});

// --- music moods ----------------------------------------------------------------

const isRevealPhase = (/** @type {any} */ p) => /reveal|result/.test(p);
function cueFor(/** @type {any} */ st) {
  if (!st) return 'title';
  const p = st.phase;
  const g = st.gameState || {};
  if (p === 'lobby') return st.players.length ? 'menu' : 'title';
  if (p === 'gameover') return 'scoreboard';
  if (p === 'trivia-category') return 'category';
  // Within a game the music stays on the game's theme (stingers mark votes and
  // reveals) — switching tracks every 10–20 s between vote/reveal was jarring.
  if (p === 'lc-tune' || p === 'lc-song' || p === 'lc-compose') return 'silence'; // Loon Call plays its own beat (×3 song too)
  if (g.stage === 3 || g.multiplier === 3) return 'final';
  if (p === 'imp-vote' || p === 'ml-vote') return 'vote';     // accusation moments get tension music
  if (p === 'tel-reveal') return 'reveal';                    // the long chain showcase
  return 'game:' + g.gameId;
}

// --- per-game stats for end-of-game awards -----------------------------------
/** @type {{ gameId: string, start: Map<string, number>, snaps: Map<string, number>[] } | null} per-game score history for the awards */
let gameStats = null;
/** @type {string | null} */
let leaderId = null;
function snapshotScores() { return new Map(state.players.map((/** @type {any} */ p) => [p.id, p.score])); }
function computeAwards() {
  if (!gameStats || !gameStats.snaps.length) return [];
  const snaps = [gameStats.start, ...gameStats.snaps];
  const players = state.players;
  const name = (/** @type {any} */ id) => (players.find((/** @type {any} */ p) => p.id === id) || {}).nickname;
  const avatar = (/** @type {any} */ id) => (players.find((/** @type {any} */ p) => p.id === id) || {}).avatar;
  const gains = new Map(players.map((/** @type {any} */ p) => [p.id, []]));
  for (let i = 1; i < snaps.length; i++) {
    for (const p of players) gains.get(p.id).push((snaps[i].get(p.id) || 0) - (snaps[i - 1].get(p.id) || 0));
  }
  const awards = [];
  const best = (/** @type {any} */ fn, min = 1) => {
    let top = null, v = -Infinity;
    for (const p of players) { const x = fn(p.id); if (x > v) { v = x; top = p.id; } }
    return v >= min ? { id: top, v } : null;
  };
  const clutch = best((/** @type {any} */ id) => { const g = gains.get(id); return g[g.length - 1] || 0; });
  if (clutch) awards.push({ title: 'CLUTCH', desc: `+${clutch.v} in the last round`, id: clutch.id });
  const consistent = best((/** @type {any} */ id) => gains.get(id).filter((/** @type {any} */ x) => x > 0).length, 2);
  if (consistent) awards.push({ title: 'MR. RELIABLE', desc: `scored in ${consistent.v} rounds`, id: consistent.id });
  const big = best((/** @type {any} */ id) => Math.max(0, ...gains.get(id)));
  if (big) awards.push({ title: 'BIG MOMENT', desc: `+${big.v} in one round`, id: big.id });
  // Biggest climb from the midpoint ranking to the final ranking.
  const mid = snaps[Math.floor(snaps.length / 2)];
  const rank = (/** @type {any} */ m) => { const ids = players.map((/** @type {any} */ p) => p.id).sort((/** @type {any} */ a, /** @type {any} */ b) => (m.get(b) || 0) - (m.get(a) || 0)); return (/** @type {any} */ id) => ids.indexOf(id); };
  const rMid = rank(mid), rEnd = rank(snaps[snaps.length - 1]);
  const climb = best((/** @type {any} */ id) => rMid(id) - rEnd(id));
  if (climb) awards.push({ title: 'COMEBACK KID', desc: `climbed ${climb.v} place${climb.v > 1 ? 's' : ''}`, id: climb.id });
  const last = players.toSorted((/** @type {any} */ a, /** @type {any} */ b) => a.score - b.score)[0];
  if (last && players.length > 2) awards.push({ title: 'PARTICIPATION TROPHY', desc: 'there\'s always next game', id: last.id });
  // Don't give one person every award.
  const seen = new Map();
  return awards.filter((a) => { const n = (seen.get(a.id) || 0) + 1; seen.set(a.id, n); return n <= 2; })
    .map((a) => ({ ...a, name: name(a.id), avatar: avatar(a.id) }));
}

// --- rendering ----------------------------------------------------------------

const T = '<span class="timer" data-live></span>';
// Each game's art is drawn at 4× its own pixel size, on its own colour theme.
/** @type {Record<string, string>} */
const ART_BG = {
  quiplash: '#3b1f5e', fibbage: '#5a3b22', trivia: '#1d2b5c', closest: '#173d2a', majority: '#2b5f8f',
  mostlikely: '#5c1d3e', imposter: '#3d4a1d', twotruths: '#24324a', telephone: '#4a3a12', cah: '#1a1423', minigames: '#123d4f', looncall: '#0f2a3d', lantern: '#13284a', storm: '#141a2e', deepend: '#062a3f',
};
/**
 * Each game's cartridge (owner's pick, Nov 23: "the icons are not distinct enough, it's hard to find the
 * game you want"): its own colour of plastic, what you do in it in one word, and its kind of game (the
 * shelf's tabs). One hue per game, far apart, so a cartridge can be told from the couch by colour alone.
 * @type {Record<string, [string, string, 'laugh' | 'think' | 'move' | 'scheme']>}
 */
const CART_LOOK = {
  quiplash: ['#d9542b', 'WRITE', 'laugh'], cah: ['#55525e', 'FILL IN', 'laugh'], telephone: ['#d18a2a', 'DRAW', 'laugh'], mostlikely: ['#c2378a', 'VOTE', 'laugh'],
  trivia: ['#2f5fd0', 'ANSWER', 'think'], deepend: ['#1797c9', 'GO RARE', 'think'], closest: ['#3a9a46', 'GUESS', 'think'], fibbage: ['#9c5f2d', 'BLUFF', 'think'],
  minigames: ['#e04848', 'TAP!', 'move'], looncall: ['#1fa89a', 'RHYTHM', 'move'], lantern: ['#3c4fa8', 'TILT', 'move'],
  majority: ['#c9a227', 'AGREE', 'scheme'], imposter: ['#7ea12a', 'SPOT IT', 'scheme'], storm: ['#5f6b85', 'SCHEME', 'scheme'], twotruths: ['#6b4fb8', 'CONFESS', 'scheme'], crush: ['#e36fa6', 'FLIRT', 'scheme'],
};
/** The shelf's tabs: every game, or one kind. */
const GENRES = /** @type {[string, string][]} */ ([['all', 'All'], ['laugh', 'Laugh'], ['think', 'Think'], ['move', 'Move'], ['scheme', 'Scheme']]);
/** Games new on the shelf (a NEW sticker). */
const NEW_GAMES = ['deepend'];
/** The tab picked on the shelf. */
let genre = 'all';
/** An old-console cartridge (the menu shelf, the lineup, "NEXT GAME", the game's title card): a shell in the
 * game's own colour, grip ridges, a label with the game's art, its verb and its name.
 * @param {string} id @param {string} name @param {string} [cls] */
function cartHtml(id, name, cls = '') {
  const look = CART_LOOK[id];
  return `<span class="cart-shell ${cls}" style="--art-bg:${/** @type {Record<string, string>} */ (ART_BG)[id] || '#2f2850'};--shell:${look ? look[0] : '#9c9aa3'}">
    <span class="cart-ridges" aria-hidden="true"></span>
    <span class="cart-label">${look ? `<span class="cart-verb">${look[1]}</span>` : ''}${art(id)}<span class="game-name">${esc(name)}</span></span></span>`;
}
window.Rumpus.cartHtml = cartHtml;
const art = (/** @type {any} */ id) => {
  const u = sprites.iconUrl(id);
  if (!u) return '';
  const [w, h] = sprites.iconSize(id);
  return `<div class="game-art" style="--art-bg:${ART_BG[id] || '#2f2850'}"><img src="${u}" width="${w * 4}" height="${h * 4}" alt=""></div>`;
};

/** Each game's genre, shown in its description. */
const GAME_TAGS = /** @type {Record<string, string>} */ ({
  quiplash: 'Comedy', cah: 'Comedy', fibbage: 'Bluffing', twotruths: 'Bluffing', trivia: 'Trivia', closest: 'Guessing',
  majority: 'Mind-reading', mostlikely: 'Party vote', crush: 'Romance', imposter: 'Deduction', storm: 'Hidden roles',
  telephone: 'Drawing', minigames: 'Action', lantern: 'Tilt', looncall: 'Rhythm', deepend: 'Words',
});
/** The ⚙ Settings panel on the menu is open. */
let moreOpen = false;
/** The lineup being built on the menu: game ids in play order (▶ Play lineup sends it to the server). @type {string[]} */
let lineup = [];
/** The ✕ to remove players shows only after ✏️ Edit. */
let editPlayers = false;
/** The 🏆 Stats box (tonight's highlights, hall of fame) is open. */
let statsOpen = false;
/** The menu's detail line: the focused (remote) or hovered game's description. */
let detailHtml = 'Pick a game — or add a few to the lineup to play them back to back.';
/** The description's colour follows the picked game (its label colour). */
let detailColour = '';
/** The game the description shows now. */
let detailId = '';
/** Where the description's pointer sits (inline style, kept across re-renders). */
let detailLeft = '';
/** @param {string | undefined} id */
const gameName = (id) => { const gm = gameList().find((/** @type {any} */ g) => g.id === id); return gm ? gm.name : 'This game'; };
const TIMER_NAMES = /** @type {Record<string, string>} */ ({ 0.6: 'Fast', 1: 'Normal', 1.5: 'Relaxed', 2: 'Extra slow' });
/** This game's own length and timer (they override ⚙ Settings for this game only). Choices come from
 * the game (games/play-options.js): real-time games have no timer choice, self-sizing ones no length.
 * @param {any} gm a game from gameList() */
function gameOptsHtml(gm) {
  const play = gm && gm.play;
  if (!play) return '';
  const st = state.settings || {};
  const mine = (st.perGame && st.perGame[gm.id]) || {};
  const o = (/** @type {any} */ v, /** @type {any} */ cur, /** @type {string} */ text) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(text)}</option>`;
  let html = '';
  const r = play.rounds;
  if (r) {
    const many = (/** @type {number} */ n) => `${n} ${n === 1 ? r.unit.replace(/s$/, '') : r.unit}`;
    // "Default" is what it plays without a choice here: ⚙ Settings' rounds (within this game's range) or its own.
    const all = st.rounds && !r.own ? Math.max(1, Math.min(r.opts[r.opts.length - 1], st.rounds)) : r.def;
    html += `<label class="detail-opt">🔁 <select id="game-rounds" data-game="${esc(gm.id)}" aria-label="${esc(r.unit)} for this game">
      ${o('', mine.rounds || '', `${many(all)}${st.rounds && !r.own ? ' (⚙)' : ''}`)}${r.opts.filter((/** @type {number} */ n) => n !== all || mine.rounds === n).map((/** @type {number} */ n) => o(n, mine.rounds || '', many(n))).join('')}</select></label>`;
  }
  if (play.timed) {
    const all = TIMER_NAMES[String(st.timerScale || 1)] || 'Normal';
    html += `<label class="detail-opt">⏱ <select id="game-timer" data-game="${esc(gm.id)}" aria-label="Timer for this game">
      ${o('', mine.timerScale || '', `${all} timer${st.timerScale && st.timerScale !== 1 ? ' (⚙)' : ''}`)}${[0.6, 1, 1.5, 2].filter((v) => String(v) !== String(st.timerScale || 1) || mine.timerScale === v).map((v) => o(v, mine.timerScale || '', `${TIMER_NAMES[String(v)]} timer`)).join('')}</select></label>`;
  } else html += '<span class="detail-opt detail-realtime">⏱ Real-time: no answer timer</span>';
  return html;
}
/** The description box's contents for a game. @param {string} id */
function detailContent(id) {
  const gm = gameList().find((/** @type {any} */ g) => g.id === id);
  if (!gm) return detailHtml;
  const tag = GAME_TAGS[id] || '';
  return `<b class="detail-name">${esc(gm.name)}</b><span class="detail-blurb">${esc(gm.blurb || '')}</span>
    ${tag ? `<span class="detail-meta">${esc(tag)}</span>` : ''}
    <span class="detail-actions">${gameOptsHtml(gm)}<button class="lineup-add" data-act="lineup" data-id="${esc(id)}">${lineup.includes(id) ? `✕ Remove from lineup (#${lineup.indexOf(id) + 1})` : '＋ Add to lineup'}</button></span>`;
}
/** Put the description under `card` and fill it in. @param {HTMLElement} card */
function showDetail(card) {
  const id = card.dataset.gameId || '';
  detailColour = /** @type {Record<string, string>} */ (ART_BG)[id] || '';
  detailHtml = detailContent(id);
  detailId = id;
  placeDetail(card);
  const el = /** @type {HTMLElement | null} */ (document.getElementById('game-detail'));
  if (el) {
    // Only patch the description when its HTML really changed (hovering across cartridges or
    // re-focusing the same one must not restart its controls' animations or lose their focus).
    if (/** @type {any} */ (el).__detailHtml !== detailHtml) {
      morph(el, detailHtml);
      /** @type {any} */ (el).__detailHtml = detailHtml;
    }
    el.style.setProperty('--art-bg', detailColour);
    el.classList.add('on');
  }
}
/** The description box stays in one place (centred under the shelf); its pointer moves to the picked
 * cartridge (kept on the box's top edge). @param {HTMLElement} card */
function placeDetail(card) {
  const el = document.getElementById('game-detail');
  if (!el) return;
  const box = el.getBoundingClientRect(), c = card.getBoundingClientRect();
  const x = Math.max(24, Math.min(box.width - 24, c.left - box.left + c.width / 2));
  detailLeft = `--arrow-x:${Math.round(x)}px`;
  el.style.setProperty('--arrow-x', Math.round(x) + 'px');
}
/** Record the description HTML just drawn as part of gamePicker() (so showDetail can skip a no-op). */
function syncDetailCache() {
  const el = /** @type {HTMLElement | null} */ (document.getElementById('game-detail'));
  if (el && /** @type {any} */ (el).__detailHtml !== detailHtml) /** @type {any} */ (el).__detailHtml = detailHtml;
}
document.addEventListener('focusin', (e) => {
  const card = e.target instanceof Element ? /** @type {HTMLElement | null} */ (e.target.closest('.game-pick')) : null;
  if (card) { showDetail(card); centreCart(card, true); } // the one place the wheel is turned to a pick
});
/** Where the mouse last was: a cartridge sliding under a still mouse (the wheel turning) fires mouseover too. */
let mouseAt = '';
document.addEventListener('mouseover', (e) => {
  const at = `${e.screenX},${e.screenY}`;
  if (at === mouseAt) return; // the wheel moved, not the mouse: the description stays on the pick
  mouseAt = at;
  const card = e.target instanceof Element ? /** @type {HTMLElement | null} */ (e.target.closest('.game-pick')) : null;
  if (card && card.dataset.gameId !== detailId) showDetail(card);
});
document.addEventListener('mousemove', (e) => { mouseAt = `${e.screenX},${e.screenY}`; }, { passive: true }); // (mouseover comes first)
// The shelf is a wheel: the picked cartridge sits in the middle, and each cartridge that passes the
// middle clicks (sfx.wheel), like a prize wheel's pegs. Focusing a cartridge turns it (focusin → centreCart:
// the remote's ◀ ▶, the mouse wheel and a click all just move the focus). A mouse wheel notch moves the
// pick one cartridge from the picked one (not from whichever is passing the middle mid-turn). Hovering only
// shows a description: it never turns the wheel, and a redraw only re-centres a new shelf or a focused
// cartridge that is off-centre.
/** @type {string | null} */ let centredId = null;
/** The cartridge the wheel was last turned to (focus or wheel; not hover). */
let pickId = '';
let clickAt = 0;
/** @type {(() => void) | null} */ let spinOff = null; // the turn in progress, on the shared 30 fps clock
/** During a turn: where each cartridge's centre sits in the shelf's scroll space, measured once when the
 * turn starts (the scroll handler used to measure every cartridge on every frame of it).
 * @type {{ shelf: Element, ids: string[], centres: number[], half: number, detailDx: number, detailW: number } | null} */
let spinCache = null;
/** @param {Element} shelf */
function measureShelf(shelf) {
  const s = shelf.getBoundingClientRect();
  const d = document.getElementById('game-detail');
  const box = d ? d.getBoundingClientRect() : s;
  const carts = /** @type {HTMLElement[]} */ ([...shelf.querySelectorAll('.game-pick')]);
  const centres = carts.map((c) => { const b = c.getBoundingClientRect(); return b.left + b.width / 2 - s.left + shelf.scrollLeft; });
  return { shelf, ids: carts.map((c) => c.dataset.gameId || ''), centres, half: s.width / 2, detailDx: s.left - box.left, detailW: box.width };
}
function stopSpin() {
  if (spinOff) { spinOff(); spinOff = null; }
  spinCache = null;
  document.body.classList.remove('spinning');
}
/** Turn the shelf so this cartridge is in the middle. Turned by hand, not the browser's smooth scroll
 * (which jumps several cartridges a frame, so they'd pass without a click): quick, then easing out,
 * like a prize wheel, so each cartridge clicks past the middle. @param {HTMLElement} card @param {boolean} [smooth] */
function centreCart(card, smooth = false) {
  const shelf = /** @type {HTMLElement | null} */ (card.closest('.shelf'));
  if (!shelf) return;
  pickId = card.dataset.gameId || '';
  const s = shelf.getBoundingClientRect(), c = card.getBoundingClientRect();
  const from = shelf.scrollLeft;
  const to = Math.max(0, Math.min(shelf.scrollWidth - shelf.clientWidth, from + (c.left + c.width / 2) - (s.left + s.width / 2)));
  stopSpin();
  if (Math.abs(to - from) < 2) return;
  if (!smooth || document.body.classList.contains('calm')) { shelf.scrollLeft = to; return; }
  const steps = Math.max(1, Math.round(Math.abs(to - from) / Math.max(1, c.width)));
  const ms = Math.min(1100, 160 + steps * 70);
  const t0 = performance.now();
  spinCache = measureShelf(shelf);
  // A snapping shelf would jump each frame to a cartridge. A body class, not the shelf's inline style: a
  // lobby redraw (morph) mid-turn rewrites the shelf's attributes and would turn snapping back on.
  document.body.classList.add('spinning');
  spinOff = clock.add(() => {
    const k = Math.min(1, (performance.now() - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    if (!shelf.isConnected) { stopSpin(); return; } // the screen changed under the turn
    shelf.scrollLeft = from + (to - from) * e;
    if (k >= 1) stopSpin();
  });
}
/** 🎲 Surprise us: the wheel turns to a random game that can be played now (from the tab on show), and shows
 * it — it doesn't start: OK plays it, or spin again. */
function surprise() {
  const carts = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('.shelf .game-pick:not([aria-disabled="true"])')]);
  const pool = carts.length > 1 ? carts.filter((c) => c.dataset.gameId !== pickId) : carts;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  if (!pick) return;
  sfx.select();
  pick.focus({ preventScroll: true }); // focusin shows its description and turns the wheel
}
/** The cartridge in the middle of the shelf now. @param {Element} shelf @returns {HTMLElement | null} */
function middleCart(shelf) {
  if (spinCache && spinCache.shelf === shelf) {
    const mid = shelf.scrollLeft + spinCache.half;
    let bi = -1, gap = Infinity;
    spinCache.centres.forEach((x, i) => { const d = Math.abs(x - mid); if (d < gap) { gap = d; bi = i; } });
    return bi < 0 ? null : /** @type {HTMLElement | null} */ (shelf.querySelector(`.game-pick[data-game-id="${spinCache.ids[bi]}"]`));
  }
  const s = shelf.getBoundingClientRect(), mid = s.left + s.width / 2;
  let best = null, gap = Infinity;
  for (const c of /** @type {NodeListOf<HTMLElement>} */ (shelf.querySelectorAll('.game-pick'))) {
    const b = c.getBoundingClientRect(), d = Math.abs(b.left + b.width / 2 - mid);
    if (d < gap) { gap = d; best = c; }
  }
  return best;
}
/** The shelf element centreShelf last saw (a new one starts scrolled to the start). @type {Element | null} */
let lastShelf = null;
/** After a redraw: a new shelf (scrolled to the start) gets its pick back in the middle, silently; on the same
 * shelf only a focused cartridge that is off-centre is put back. Never mid-turn, never to follow the mouse. */
function centreShelf() {
  const shelf = document.querySelector('.shelf');
  const fresh = shelf !== lastShelf;
  lastShelf = shelf;
  if (!shelf || spinOff) return;
  const a = document.activeElement;
  const focused = a instanceof HTMLElement && a.matches('.game-pick') && shelf.contains(a) ? a : null;
  if (!fresh && !focused) return;
  const card = /** @type {HTMLElement | null} */ (focused || shelf.querySelector(`.game-pick[data-game-id="${pickId}"]`) || shelf.querySelector('.game-pick'));
  if (!card) return;
  centredId = card.dataset.gameId || null;
  centreCart(card);
}
let wheelAt = 0;
// On the screen, not the document: a non-passive wheel listener on the document makes every scroll on the
// page wait for script. (phase-view stays; the shelf inside it is redrawn.)
phaseView.addEventListener('wheel', (e) => {
  const shelf = e.target instanceof Element ? e.target.closest('.shelf') : null;
  if (!shelf) return;
  e.preventDefault();
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (!d || Date.now() - wheelAt < 140) return; // one notch per flick, not one per pixel
  wheelAt = Date.now();
  const carts = [.../** @type {NodeListOf<HTMLElement>} */ (shelf.querySelectorAll('.game-pick'))];
  // Step from the pick (focused, or the one the wheel was turned to), not from whatever passes the middle mid-turn.
  const a = document.activeElement;
  const from = (a instanceof HTMLElement && carts.includes(a) && a) || carts.find((c) => c.dataset.gameId === pickId) || middleCart(shelf);
  const next = carts[Math.max(0, Math.min(carts.length - 1, carts.indexOf(/** @type {HTMLElement} */ (from)) + Math.sign(d)))]; // stops at the ends
  if (next && next !== a) next.focus({ preventScroll: true }); // focusin shows its description and turns the wheel
}, { passive: false });
// The pointer follows its cartridge when the screen changes size, too.
window.addEventListener('resize', () => {
  const card = /** @type {HTMLElement | null} */ (document.querySelector(`.game-pick[data-game-id="${detailId}"]`));
  if (card) placeDetail(card);
});
// The shelf scrolls under the description: keep it under its cartridge.
document.addEventListener('scroll', (e) => {
  if (!(e.target instanceof Element) || !e.target.classList.contains('shelf')) return;
  const shelf = e.target;
  const mid = middleCart(shelf);
  if (mid && mid.dataset.gameId !== centredId) {
    centredId = mid.dataset.gameId || null;
    if (Date.now() - clickAt > 25) { clickAt = Date.now(); sfx.wheel(); }
  }
  const sc = spinCache && spinCache.shelf === shelf ? spinCache : null;
  const at = sc ? sc.ids.indexOf(detailId) : -1;
  const el = document.getElementById('game-detail');
  if (sc && at >= 0 && el) {
    // Mid-turn: from the measurements taken when it started (no layout reads per frame).
    const x = Math.max(24, Math.min(sc.detailW - 24, sc.centres[at] - shelf.scrollLeft + sc.detailDx));
    detailLeft = `--arrow-x:${Math.round(x)}px`;
    el.style.setProperty('--arrow-x', Math.round(x) + 'px');
    return;
  }
  const card = /** @type {HTMLElement | null} */ (shelf.querySelector(`.game-pick[data-game-id="${detailId}"]`));
  if (card) placeDetail(card);
}, true);

function gamePicker(/** @type {any} */ label) {
  if (detailId) detailHtml = detailContent(detailId); // its choices follow the room's settings
  const count = state.players.length;
  const st = state.settings || {};
  const opt = (/** @type {any} */ v, /** @type {any} */ cur, /** @type {any} */ text) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${text}</option>`;
  // Each player in the lobby: their picture, an asleep/relay marker, and a ✕ to kick them.
  const fig = (/** @type {any} */ p) => `<figure class="${[p.team ? 'team-' + p.team : '', p.connected ? '' : 'offline'].join(' ')}">${playerImg(p, 'avatar big bob')}${esc(p.nickname)}${p.connected ? '' : ' <small>💤</small>'}${p.net === 'relay' ? ' <small title="Connected through the internet (slower) — same Wi-Fi?">🌐</small>' : ''}${p.shy ? ' <small class="shy" title="Left out of votes and notes about people">🙈</small>' : ''}${editPlayers ? `<button class="kick lobby-kick" data-kick="${esc(p.id)}" title="Remove ${esc(p.nickname)}" aria-label="Remove ${esc(p.nickname)}">✕</button>` : ''}</figure>`;
  const crew = st.teams
    ? ['red', 'blue'].map((t) => `<div class="team-col team-${t}"><b>${t === 'red' ? '🔴 RED' : '🔵 BLUE'}</b>${state.players.filter((/** @type {any} */ p) => p.team === t).map(fig).join('')}</div>`).join('')
    : state.players.map(fig).join('');
  const max = state.maxPlayers || 12;
  // One join card: QR + room code + address together (nothing else on screen repeats them).
  const joinCard = roomCode ? `<div class="join-card">
      <img class="qr-big" src="${window.Rumpus.qrSrc(joinUrl(true))}" alt="QR code to join">
      <div class="join-text">
        <span class="join-label">Room code</span>
        <span class="join-code">${esc(roomCode)}</span>
      </div>
      <p class="join-at"><span class="join-label">Scan, or go to</span> <span class="join-addr">${esc(joinUrl(false).replace(/^https?:\/\//, ''))}</span></p>
    </div>` : '';
  // One screen, no scrolling: games fill the space left of the join card + players column; the
  // settings sit in a compact bar underneath (public/style.css ".game-menu").
  // The menu itself is the shelf; every setting lives in ⚙ Settings (a retro dialog box).
  const vols = music.volumes();
  // The lineup: picked games in order, as little cartridges, each with ✕; then ▶ Play.
  // Empty, the bar keeps its place (an invisible cartridge holds its height) so the menu doesn't jump.
  const lineupBar = `<div class="lineup-bar${lineup.length ? ' has-items' : ' empty'}${lineup.length > 4 ? ' many' : ''}">
          <span class="lineup-title">🎞 Lineup</span>
          ${lineup.length ? '' : `<span class="lineup-ghost" aria-hidden="true">${cartHtml('', '', 'mini')}</span><span class="lineup-hint">Pick games with ＋ Add to lineup</span>`}
          <span class="lineup-items" data-size="${lineup.length <= 4 ? 'l' : lineup.length <= 6 ? 'm' : 's'}">${lineup.map((id, i) => { const gm = gameList().find((/** @type {any} */ x) => x.id === id); return `<span class="lineup-item" data-key="${esc(id)}"><b>${i + 1}</b>${cartHtml(id, gm ? gm.name : id, 'mini')}<button class="lineup-del" data-act="lineup-del" data-i="${i}" aria-label="Take ${esc(gm ? gm.name : id)} out">✕</button></span>`; }).join('')}</span>
        </div>`;
  // Every menu button sits together in one group at the end of the command bar.
  const commands = `<div class="cmd-group">
          <button data-act="surprise" class="surprise-btn">🎲 Surprise us</button>
          ${state.phase === 'gameover' ? '<button data-act="scores" class="ghost">◀ Scores</button>' : ''}
          ${lineup.length ? `<button class="lineup-play" data-act="lineup-play">▶ Play ${lineup.length} game${lineup.length === 1 ? '' : 's'}</button>
          <button class="link-btn" data-act="lineup-clear">Clear</button>` : ''}
        </div>`;
  // Top-right corner of the menu: stats and settings, side by side.
  const corner = `<div class="corner-group">
          <button class="stats-btn" data-act="stats" aria-expanded="${statsOpen}">🏆 Stats</button>
          <button class="more-btn" data-act="more" aria-expanded="${moreOpen}">⚙ Settings</button>
        </div>`;
  const settings = `<div class="settings menu-foot cmd-bar">
          <div class="cmd-info">${lineupBar}</div>
          ${TEST_TOOLS ? `<span class="bot-tools">🤖 <button data-act="bots" data-n="1">+1 bot</button><button data-act="bots" data-n="3">+3</button>
            <button data-act="bots" data-n="3" data-speed="8">+3 fast</button>${state.players.some((/** @type {any} */ p) => p.bot) ? '<button data-act="nobots">Remove bots</button>' : ''}</span>` : ''}
          ${commands}
        </div>
        <div class="settings-more retro-box" role="dialog" aria-label="Settings" ${moreOpen ? '' : 'hidden'}>
          <h2>⚙ Settings</h2>
          <div class="more-group"><h3>Game</h3>
            <label class="more-select">🔁 Rounds <select id="set-rounds">${opt('', st.rounds == null ? '' : st.rounds, 'Default')}
              ${[3, 5, 8, 10].map((n) => opt(n, st.rounds, n)).join('')}</select></label>
            <label class="more-select">⏱ Timers <select id="set-timer">${opt(0.6, st.timerScale, 'Fast')}${opt(1, st.timerScale, 'Normal')}
              ${opt(1.5, st.timerScale, 'Relaxed')}${opt(2, st.timerScale, 'Extra slow')}</select></label>
            <label class="toggle ${st.spicy !== false ? 'spicy-on' : ''}"><input type="checkbox" id="set-spicy" ${st.spicy !== false ? 'checked' : ''}> 🌶 18+ prompts</label>
            <label class="toggle ${st.teams ? 'teams-on' : ''}"><input type="checkbox" id="set-teams" ${st.teams ? 'checked' : ''}> 👥 Teams (red vs blue)</label>
            <label class="toggle"><input type="checkbox" id="set-tutorial" ${st.tutorial !== false ? 'checked' : ''}> 🎓 Olympics how-to slides</label>
          </div>
          <div class="more-group"><h3>Sound &amp; screen</h3>
            <label class="more-select">🎵 Music <input type="range" data-vol="music" min="0" max="100" value="${Math.round(vols.music * 100)}"></label>
            <label class="more-select">🔔 Sounds <input type="range" data-vol="sfx" min="0" max="100" value="${Math.round(vols.sfx * 100)}"></label>
            <button class="link-btn" data-act="fullscreen">⛶ Fullscreen</button>
            <label class="toggle"><input type="checkbox" id="set-cb" ${document.body.classList.contains('cb') ? 'checked' : ''}> 👁 Colour-blind colours</label>
            <label class="toggle" title="No screen shakes, wipes, confetti or lightning flashes"><input type="checkbox" id="set-calm" ${document.body.classList.contains('calm') ? 'checked' : ''}> 🕊 Calm (no shakes or flashes)</label>
          </div>
          <div class="more-group"><h3>Narrator &amp; language</h3>
            <label class="toggle"><input type="checkbox" id="set-narrator" ${window.Rumpus.host.isEnabled() ? 'checked' : ''}> 🗣 Read things aloud</label>
            <label class="more-select">🎙 Voice <select id="set-voice">${window.Rumpus.host.voices().map((/** @type {string[]} */ v) => (v[2] ? `<option disabled>${esc(v[1])}</option>` : opt(esc(v[0]), esc(window.Rumpus.host.voice()), esc(v[1])))).join('')}</select></label>
            <small id="voice-status" class="voice-status">${window.Rumpus.host.voiceStatus()}</small>
            <label class="more-select">🌐 Language <select id="set-lang">${opt('en', st.lang || 'en', 'English')}${opt('fr', st.lang || 'en', 'Français')}</select></label>
          </div>
          <div class="more-group more-links"><h3>This cottage</h3>
            <a class="hl-link" href="/admin" target="_blank">⚙ House rules</a>
            ${/** @type {any} */ (window).CABIN ? '<button class="link-btn" data-act="lan-help">📶 Help phones find the TV</button>' : ''}
            <button class="link-btn" data-act="newroom">🔄 Fresh room (everyone rejoins)</button>
          </div>
          <button class="more-close" data-act="more">✓ Done</button>
        </div>
        <div class="stats-box retro-box" role="dialog" aria-label="Stats" ${statsOpen ? '' : 'hidden'}>
          <h2>🏆 Stats</h2>
          <a class="stats-link" href="/highlights?room=${esc(roomCode || '')}" target="_blank"><b>📸 Tonight</b><span>The best moments and scores of this room</span></a>
          <a class="stats-link" href="/highlights" target="_blank"><b>🏆 Hall of fame</b><span>All-time champions, records and ratings</span></a>
          <button class="more-close" data-act="stats">✓ Done</button>
        </div>`;
  return `<div class="game-menu">
      <div class="lobby-top">
        <h1 class="retro-title">${label}</h1>
        ${corner}
      </div>
      <div class="shelf-wrap">
        <nav class="genre-tabs" aria-label="Kinds of game">${GENRES.map(([g, name]) => {
          const n = g === 'all' ? gameList().length : gameList().filter((/** @type {any} */ x) => CART_LOOK[x.id] && CART_LOOK[x.id][2] === g).length;
          return `<button class="genre-tab" data-act="genre" data-genre="${g}" aria-pressed="${genre === g}">${name} <small>${n}</small></button>`;
        }).join('')}</nav>
        <div class="shelf">` +
    gameList().filter((/** @type {any} */ gm) => genre === 'all' || (CART_LOOK[gm.id] && CART_LOOK[gm.id][2] === genre)).map((/** @type {any} */ gm) => {
      const locked = count < gm.minPlayers;
      const sticker = locked ? `NEEDS ${gm.minPlayers}` : NEW_GAMES.includes(gm.id) ? 'NEW' : '';
      // An old-console cartridge: grey shell, grip ridges, a label with the art and the name. Nothing else.
      // Too few players: it looks like the others (no lock, no players-needed line; the user's call, Nov 13)
      // and a press says what it needs instead of starting.
      return `<button class="game-pick cart" data-key="${esc(gm.id)}" data-game-id="${esc(gm.id)}" data-blurb="${esc(gm.blurb)}"
          data-min="Needs ${gm.minPlayers}+ players" ${locked ? 'aria-disabled="true"' : ''}
>
        ${cartHtml(gm.id, gm.name)}
        ${sticker ? `<span class="cart-sticker">${sticker}</span>` : ''}
        ${lineup.includes(gm.id) ? `<span class="cart-num" aria-label="number ${lineup.indexOf(gm.id) + 1} in the lineup">${lineup.indexOf(gm.id) + 1}</span>` : ''}
        ${st.lang === 'fr' && !FRENCH_GAMES.includes(gm.id) ? '<span class="game-lang" title="Questions in English">EN</span>' : ''}
      </button>`;
    }).join('') + `</div>
        <div class="game-detail ${detailId ? 'on' : ''}" id="game-detail" style="--art-bg:${detailColour || 'var(--panel)'};${detailLeft}">${detailHtml}</div>
      </div>
      <aside class="lobby-side">
        ${joinCard}
        <h2 class="crew-head">👥 Players <span>${count}/${max}</span>
          ${count ? `<button class="edit-players" data-act="edit-players" aria-pressed="${editPlayers}">${editPlayers ? '✓ Done' : '✏️ Edit'}</button>` : ''}</h2>
        <div class="lobby-crew ${st.teams ? 'teams' : ''}" style="--rows:${Math.max(1, st.teams ? Math.ceil(Math.max(...['red', 'blue'].map((t) => state.players.filter((/** @type {any} */ p) => p.team === t).length)) / 2) : Math.ceil(count / 4))}">${crew || '<p class="hint">Scan the code with your phone to join.</p>'}</div>
      </aside>
      ${settings}
    </div>`;
}

function podium(/** @type {any} */ standings) {
  const top = standings.slice(0, 3);
  const order = [1, 0, 2].filter((i) => top[i]);
  return '<div class="podium">' + order.map((i) => {
    const s = top[i];
    const place = s.place || i + 1; // ties share the better placing
    return `<div class="step p${i + 1}">
      ${av(s.nickname, `avatar ${i === 0 ? 'huge' : 'big'} bob`)}
      <div class="who">${place === 1 ? '👑 ' : ''}${esc(s.nickname)}</div>
      <div class="pts">${s.score}</div>
      <div class="block">${place}</div>
    </div>`;
  }).join('') + '</div>' +
  (standings.length > 3 ? '<ol class="answers standings" start="4">' + standings.slice(3).map((/** @type {any} */ s) =>
    `<li value="${s.place || ''}">${av(s.nickname)} ${esc(s.nickname)} <span class="votes">${s.score}</span></li>`).join('') + '</ol>' : '');
}

const voterIcons = (/** @type {any} */ names) => names && names.length
  ? `<span class="voters">${names.map((/** @type {any} */ n) => av(n)).join('')}</span>` : '';

// The original four games' screens.
function legacyHost(/** @type {any} */ phase, /** @type {any} */ g) {
  const roundTag = g.round ? `<p class="round-tag">Question ${g.round} of ${g.totalRounds}${g.multiplier > 1 ? `<span class="double-badge">${g.multiplier}× POINTS</span>` : ''}</p>` : '';
  switch (phase) {
    case 'trivia-category':
      return `<p class="round-tag">Category round</p>
        <h1>${av(g.chooser, 'avatar big bob')} ${esc(g.chooser)} ${g.level ? 'gets the pick!' : 'is in last place…'}</h1>
        <p class="big-sub">${g.level ? 'All level, so luck chose who picks the category.' : '…so they pick the next category!'} ${T}</p>
        <div class="cat-card">${g.categoryOptions.map((/** @type {any} */ c) => `<div>${esc(c)}</div>`).join('')}</div>`;
    case 'trivia-question':
      return `${roundTag}${g.category ? `<span class="cat-banner">${esc(g.category)}</span>` : ''}<h1 class="prompt">${esc(g.question)}</h1>
        <p class="big-sub">Fast answers score more! ${T}</p>
        <ol class="answers">${g.choices.map((/** @type {any} */ c) => `<li>${esc(c)}</li>`).join('')}</ol>
        <p class="count">${g.answeredCount} / ${g.totalPlayers} answers in</p>`;
    case 'trivia-reveal':
      return `${roundTag}<h1 class="prompt">${esc(g.question)}</h1><ol class="answers results">` +
        g.choices.map((/** @type {any} */ c, /** @type {any} */ i) => `<li class="${i === g.correct ? 'winner' : ''}">${esc(c)}</li>`).join('') +
        '</ol><ul class="scored-list">' +
        g.scored.map((/** @type {any} */ s) => `<li class="${s.correct ? 'correct' : 'wrong'}">${av(s.nickname)} ${esc(s.nickname)} ${s.correct ? `+${s.gained}` : `✗${s.gained < 0 ? ` ${s.gained}` : ''}`}${s.double ? ' <span class="streak">🎲 DOUBLE DOWN</span>' : ''}${s.streak > 1 ? ` <span class="streak">🔥×${s.streak}</span>` : ''}</li>`).join('') + '</ul>';
    case 'cah-submit':
      return `${roundTag}<p class="round-tag">Card Czar: ${av(g.czarNickname)} ${esc(g.czarNickname)}${g.pickedBy ? ` · prompt chosen by ${av(g.pickedBy)} ${esc(g.pickedBy)}` : ''}</p>
        ${g.notice ? `<p class="big-sub">⟲ ${esc(g.notice)}</p>` : ''}<h1 class="prompt">${esc(g.blackCard)}</h1><p class="big-sub">Everyone else, play your worst card!</p>
        <p class="count">${g.submittedCount} / ${g.neededCount} cards in</p>`;
    case 'cah-czar':
      return `${roundTag}<p class="round-tag">Card Czar: ${av(g.czarNickname)} ${esc(g.czarNickname)}</p>
        <h1 class="prompt">${esc(g.blackCard)}</h1><p class="big-sub">${esc(g.czarNickname)} is picking a winner…</p><p class="big-sub">Everyone else: ❤ your favourite on your phone!</p>
        <ol class="answers">${g.submissions.map((/** @type {any} */ s) => `<li>${esc(s.text)}</li>`).join('')}</ol>
        <p class="count">${g.favCount || 0} / ${g.favNeeded || 0} favourites in</p>`;
    case 'cah-reveal':
      return `${roundTag}<h1 class="prompt">${esc(g.blackCard)}</h1>
        <p class="big-answer">${esc(g.winner.text)}</p>
        <p class="big-sub winner-line">${av(g.winner.nickname, 'avatar big bob')} ${esc(g.winner.nickname)} wins the round!</p>
        ${(g.favourites || []).length ? `<p class="big-sub fav-line"><span>❤ Room favourite</span> ${g.favourites.map((/** @type {any} */ f) => `${av(f.nickname)} ${esc(f.nickname)} “${esc(f.text)}”`).join(' · ')} <span class="votes">+${g.favPoints}</span></p>` : ''}`;
    case 'fib-bluff':
      return `${roundTag}<h1 class="prompt">${esc(g.prompt)}</h1>
        <p class="big-sub">Write a believable LIE on your phone! ${T}</p><p class="count">${g.submittedCount} / ${g.totalPlayers} lies in</p>`;
    case 'fib-choose':
      return `${roundTag}<h1 class="prompt">${esc(g.prompt)}</h1>
        <p class="big-sub">One of these is TRUE. Find it! ${T}</p>
        <ol class="answers">${g.options.map((/** @type {any} */ o) => `<li>${esc(o.text)}</li>`).join('')}</ol>
        <p class="count">${g.pickedCount} / ${g.totalPlayers} guesses in</p>`;
    case 'fib-reveal':
      return `${roundTag}<h1 class="prompt">${esc(g.prompt)}</h1><ol class="answers results">` +
        g.result.options.map((/** @type {any} */ o) => `<li class="${o.isTruth ? 'winner' : ''}">${esc(o.text)}
          <span class="byline">${o.isTruth ? '— THE TRUTH!' : (o.authors.length ? '— ' + o.authors.map((/** @type {any} */ n) => av(n) + ' ' + esc(n)).join(', ') + '\'s lie' : '')}</span>
          ${o.pickedBy.length ? `<span class="votes">${o.isTruth ? 'found by' : 'fooled'}</span>${voterIcons(o.pickedBy)}` : ''}
          ${o.likes ? `<span class="votes likes">👍 ${o.likes}</span>` : ''}</li>`).join('') +
        '</ol>' + window.Rumpus.scoredList(g.result.scored);
    default:
      return null;
  }
}

function renderSidebar(/** @type {any} */ phase) {
  const sorted = state.players.slice();
  if (phase !== 'lobby') sorted.sort((/** @type {any} */ a, /** @type {any} */ b) => b.score - a.score);
  const ts = state.teamScores;
  const teamBar = /** @type {HTMLElement} */ (document.getElementById('team-bar'));
  if (ts) {
    const total = Math.max(1, ts.red + ts.blue);
    const teamHtml = `<div class="tb red" style="flex:${Math.max(0.15, ts.red / total)}">🔴 ${ts.red}</div><div class="tb blue" style="flex:${Math.max(0.15, ts.blue / total)}">${ts.blue} 🔵</div>`;
    teamBar.hidden = false;
    if (teamHtml !== teamBarHtml) { teamBarHtml = teamHtml; morph(teamBar, teamHtml); }
  } else teamBar.hidden = true;
  const listHtml = sorted.map((/** @type {any} */ p, /** @type {any} */ i) => {
    const cls = [!p.connected && 'offline', i === 0 && p.score > 0 && phase !== 'lobby' && 'leader'].filter(Boolean).join(' ');
    return `<li data-id="${esc(p.id)}" data-key="${esc(p.id)}" class="${cls}${p.team ? ' team-' + p.team : ''}">${playerImg(p)}` +
      `<span class="pname">${esc(p.nickname)}${p.connected ? '' : ' <small>(zzz)</small>'}${p.net === 'relay' ? ' <small title="Connected through the internet (slower)">🌐</small>' : ''}${p.shy ? ' <small class="shy" title="Left out of votes and notes about people">🙈</small>' : ''}</span>` +
      `<span class="pscore">${p.score}</span><button class="kick" data-kick="${esc(p.id)}" title="Kick ${esc(p.nickname)}">✕</button></li>`;
  }).join('');
  const rosterChanged = listHtml !== playerListHtml;
  if (rosterChanged) { playerListHtml = listHtml; morph(playerList, listHtml); }
  // Score pop-ups (render() shows them once it knows whether the strip is on screen).
  /** @type {[Element, number][]} */
  const pops = [];
  if (rosterChanged) {
    for (const p of state.players) {
      const before = prevScores.get(p.id);
      if (before != null && p.score > before) {
        const el = playerList.querySelector(`li[data-id="${p.id}"] .pscore`);
        if (el) pops.push([el, p.score - before]);
      }
    }
    prevScores = new Map(state.players.map((/** @type {any} */ p) => [p.id, p.score]));
  }
  return pops;
}
/** "+300" next to each scorer in the player strip — only when the strip is on screen (in a game it's hidden,
 * and a hidden element's position is 0,0: the pops landed in the corner). Every position is read before any
 * pop is added, so it's one layout, not one per scorer. @param {[Element, number][]} pops */
function showScorePops(pops) {
  const b = document.body.classList;
  if (!pops.length || b.contains('lobby') || b.contains('picking') || (b.contains('in-game') && !b.contains('sidebar-peek'))) return;
  const rects = pops.map(([el]) => el.getBoundingClientRect());
  pops.forEach(([, d], i) => fx.scorePop(rects[i], d));
}

function updateTimerBar(/** @type {any} */ endsAt) {
  if (!endsAt) { timerbar.hidden = true; return; }
  if (timerTotal.endsAt !== endsAt) {
    const now = window.Rumpus.time.now();
    // HURRY UP moves the end earlier on the same screen: the bar keeps draining from where it is
    // (it used to refill to 100% for the last 10 s, just as the banner said time was running out).
    const prevEnd = timerTotal.endsAt;
    const same = prevEnd && timerTotal.key === lastPhaseKey && endsAt < prevEnd && timerTotal.start;
    timerTotal = same && prevEnd ? { endsAt, total: timerTotal.total * ((endsAt - now) / Math.max(1, prevEnd - now)), key: lastPhaseKey, start: timerTotal.start }
      : { endsAt, total: Math.max(1000, endsAt - now), key: lastPhaseKey, start: now };
  }
  timerbar.hidden = false;
}
// Timer bar drains smoothly on the shared 30 fps clock (transform, not width:
// no layout work per frame).
clock.add(() => {
  if (timerbar.hidden || !timerTotal.endsAt) return;
  const left = Math.max(0, timerTotal.endsAt - window.Rumpus.time.now());
  /** @type {HTMLElement} */ (timerbar.firstElementChild).style.transform = `scaleX(${(left / timerTotal.total).toFixed(4)})`;
  timerbar.classList.toggle('urgent', left < 5000);
});

function render() {
  const focusedBefore = /** @type {Element | null} */ (document.activeElement); // keepFocus rescues only a real focus
  window.Rumpus.i18n.setLang(state && state.settings && state.settings.lang);
  if (!state) return;
  const g = state.gameState || {};
  const phase = state.phase;
  // Loon Call books its whole song on the audio clock; only its own screen stopped it, so End (or
  // everyone leaving) mid-song left up to ~30 s of it playing over the menu.
  if (g.gameId !== 'looncall' && window.Rumpus.music && window.Rumpus.music.rhythm && window.Rumpus.music.rhythm.busy()) window.Rumpus.music.rhythm.stop();
  // Everyone sees, before anyone joins, whether tonight's prompts are 18+ (feel-plan.md §4).
  const spicyNote = /** @type {HTMLElement} */ (document.getElementById('start-spicy'));
  spicyNote.hidden = !(state.settings && state.settings.spicy !== false);
  if (phase !== 'lobby' && phase !== 'gameover' && !loadingEl.hidden) hideLoading();

  const pops = renderSidebar(phase);
  if (state.players.length > lastPlayerCount && phase === 'lobby') { sfx.join(); music.play(cueFor(state)); }
  lastPlayerCount = state.players.length;

  const inGame = phase !== 'lobby' && phase !== 'gameover';
  // Per-game look: colour scheme (CSS) + background scene; lobby/gameover use the default.
  const themeId = inGame && g.gameId !== 'night' ? g.gameId : 'lobby';
  if (document.body.dataset.theme !== themeId) {
    document.body.dataset.theme = themeId;
    scene.setTheme(themeId);
  }
  // In a game: hide the join clutter, and tuck the sidebar away after 10 s
  // (it pops back for 10 s whenever someone new joins).
  const wasInGame = document.body.classList.contains('in-game');
  document.body.classList.toggle('in-game', inGame);
  // Storm Watch takes over the whole screen with its own frame.
  document.body.classList.toggle('mode-storm', inGame && g.gameId === 'storm');
  document.body.classList.toggle('lobby', phase === 'lobby'); // the lobby shows the players itself
  if (phase !== 'gameover') pickNext = false;
  if (phase !== 'lobby' && phase !== 'gameover') { editPlayers = false; statsOpen = false; moreOpen = false; } // a game started: menu modes end
  // The game menu is on screen (lobby, or "choose the next game" after the scores): fixed layout, no scrolling.
  document.body.classList.toggle('picking', phase === 'lobby' || (phase === 'gameover' && pickNext && !state.night));
  if (!inGame || !wasInGame) { if (sidebarTimer) clearTimeout(sidebarTimer); document.body.classList.remove('sidebar-peek'); }
  // Someone joined, left or (re)connected → flash the player strip for 5 s.
  const roster = state.players.map((/** @type {any} */ p) => p.id + (p.connected ? '+' : '-')).sort().join(',');
  if (inGame && wasInGame && roster !== rosterKey) peekSidebar();
  rosterKey = roster;
  controls.hidden = !inGame;
  const pc = state.pace || { counts: {}, need: 0 };
  const paceTxt = ['skipq', 'hurry', 'wrap', 'ready'].filter((k) => pc.counts[k]).map((k) =>
    `<span class="pace-pill">${{ skipq: '🔄 skip', hurry: '⏩ hurry', wrap: '⏭ end round', ready: '▶ next' }[k]} ${pc.counts[k]}/${pc.need}</span>`).join('');
  const controlsNow = inGame
    ? `${paceTxt}<button data-act="skip" data-key="skip" ${state.canSkip ? '' : 'disabled'}>Skip ⏭</button><button data-act="end" data-key="end" class="danger">End</button>`
    : '';
  // Only when it changed, and morphed (the buttons stay the same elements): rebuilt on every update, a focused
  // Skip lost its focus each time, and the remote's focus was put back on it after every render.
  if (controlsNow !== controlsHtml) { controlsHtml = controlsNow; morph(controls, controlsNow); }
  showScorePops(pops);

  // Work out end-of-game awards before the game-over screen is drawn.
  if (phase === 'gameover' && lastPhaseKey && !lastPhaseKey.startsWith('gameover')) {
    if (gameStats) {
      // The last result screen usually has the final scores already: a second, equal snapshot made
      // every "last round" gain 0, so nobody ever got CLUTCH.
      const end = snapshotScores(), prev = gameStats.snaps[gameStats.snaps.length - 1];
      if (!prev || [...end].some(([id, v]) => v !== prev.get(id))) gameStats.snaps.push(end);
    }
    lastAwards = computeAwards();
    gameStats = null;
  }

  let html;
  if (phase === 'lobby') {
    html = gamePicker('Choose a game');
  } else if (phase === 'gameover') {
    const awards = lastAwards;
    const ts2 = state.teamScores;
    const teamWin = ts2 ? `<p class="team-win ${ts2.red === ts2.blue ? '' : ts2.red > ts2.blue ? 'red' : 'blue'}">${ts2.red === ts2.blue ? 'TEAMS TIED!' : (ts2.red > ts2.blue ? '🔴 RED' : '🔵 BLUE') + ' TEAM WINS!'} <small>${ts2.red} – ${ts2.blue}</small></p>` : '';
    html = '<h1>🏆 Final scores</h1>' + teamWin + podium(g.standings || []) +
      (awards.length ? '<div class="awards">' + awards.map((a, i) => `<div class="award" style="animation-delay:${1 + i * 0.5}s">
        ${av(a.name, 'avatar big')}<div><b>${esc(a.title)}</b><span>${esc(a.name)} — ${esc(a.desc)}</span></div></div>`).join('') + '</div>' : '') +
      `<p class="hint">📸 Best moments &amp; hall of fame: <span class="hl-link">${esc(joinUrl(false).replace(/^https?:\/\//, '').replace(/play$/, 'highlights'))}</span></p>` /* (no "/highlights" literal: the browser build's path rewrite turned it into "highlights" and dropped the slash) */ +
      (state.night ? window.Rumpus.nightTable(state.night, true) : '<p class="next-row"><button data-act="picknext" class="next-game-btn">🎮 Choose the next game</button></p>');
    // The picker takes the whole screen (it never scrolls): one press swaps the scores for it.
    if (pickNext && !state.night) html = gamePicker('Play again?');
  } else if (games[g.gameId]) {
    html = games[g.gameId].host(state);
    judgeAnswers(g);
    if (g.multiplier > 1 && !/× POINTS/.test(html)) {
      html = html.replace(/(<p class="round-tag">[^<]*)/, `$1<span class="double-badge">${g.multiplier}× POINTS</span>`);
    }
  } else {
    html = legacyHost(phase, g) || `<h1>${esc(phase)}</h1>`;
  }

  const key = [phase, g.round || 0, g.chainIndex || 0, g.matchIndex == null ? '' : g.matchIndex, g.skipSeq || 0].join(':');
  const phaseChanged = key !== lastPhaseKey;
  const joinedLate = lastPhaseKey === null; // this page just loaded: a game on screen started before it
  let freshGame = false;
  if (phaseChanged) {
    lastPhaseKey = key;
    // A game just started: title card + stinger, start tracking stats. ("Started" = a real game that
    // wasn't on before — in a lineup the game follows the NEXT GAME screen, which is no game itself.)
    const isGame = inGame && g.gameId !== 'night';
    const fresh = isGame && startedGame !== g.gameId;
    startedGame = isGame ? g.gameId : null;
    freshGame = fresh;
    endIntro();
    if (fresh) { gameStats = { gameId: g.gameId, start: snapshotScores(), snaps: [] }; leaderId = null; }
    if (fresh && !joinedLate) {
      // Storm Watch is its own mode: a storm rolls in before the title card.
      if (g.gameId === 'storm') { window.Rumpus.stormTransition(); introUntil = Date.now() + 7400; introTimer = window.setTimeout(() => showIntro(g.gameId), 3400); } else showIntro(g.gameId);
      // Loon Call's tune-up clicks start right after the title card: no jingle or narrator over them
      // (never talk over a rhythm game).
      if (g.gameId === 'looncall') music.play(cueFor(state));
      else { music.play('intro', { then: cueFor(state) }); narrateIntro(g.gameId); }
    } else if (phase === 'gameover') {
      sfx.win(); fx.confetti(240);
      if ((g.standings || [])[0] && g.standings[0].score > 0) window.Rumpus.host.cheer();
      music.play('victory', { then: 'scoreboard' });
      lastAwards.forEach((a, i) => setTimeout(() => sfx.award(), 1000 + i * 500));
    } else {
      // Sound starts one frame after the new screen: building the music cue's audio nodes
      // in the same task as the screen change made it one long freeze on a slow
      // TV (Cottage Lab, feel-plan.md). 40 ms later is not something anyone can hear.
      const st = state;
      setTimeout(() => {
        music.setIntensity(g.multiplier === 2 ? 2 : 1);
        music.play(cueFor(st));
        if (isRevealPhase(phase)) {
          window.Rumpus.host.cheer();
          if (['cg-reveal', 'mr-reveal', 'ml-reveal'].includes(phase)) sfx.drumroll();
          else sfx.reveal();
        } else if (inGame) sfx.phase();
      }, 40);
      const impl = window.Rumpus.games[g.gameId];
      // Big moments: a shake (and confetti) timed to the reveal.
      const m = impl && impl.moment ? impl.moment(state) : null;
      if (m && m.shakeAt != null) fx.shake(m.shakeAt);
      if (m && m.confettiAt != null) setTimeout(() => fx.confetti(120), m.confettiAt);
      if (isRevealPhase(phase)) {
        shake();
        if (gameStats) gameStats.snaps.push(snapshotScores());
      }
      if (phase === 'cah-reveal' || (phase === 'results' && g.result && g.result.sides.some((/** @type {any} */ sd) => sd.shutout))) fx.confetti(90);
      if (phase === 'results' && g.result && g.result.sides.some((/** @type {any} */ sd) => sd.shutout)) fx.banner('SHUTOUT!', 'gold');
      if (phase === 'trivia-category') fx.banner('CATEGORY ROUND!', 'gold');
      if (phase === 'cg-reveal' && g.result && g.result.list.some((/** @type {any} */ e) => e.exact)) { fx.banner('BULLSEYE!', 'gold'); fx.confetti(120); }
      if (phase === 'imp-reveal' && g.result) fx.banner(g.result.outcome === 'caught' ? 'GOTCHA!' : g.result.outcome === 'stole' ? 'STOLEN!' : 'GOT AWAY!', g.result.outcome === 'caught' ? 'gold' : '');
    }
    // Lead change alert (only mid-game, only when the leader actually changes).
    if (inGame && isRevealPhase(phase)) {
      const top = state.players.toSorted((/** @type {any} */ a, /** @type {any} */ b) => b.score - a.score)[0];
      if (top && top.score > 0 && leaderId && top.id !== leaderId) {
        setTimeout(() => { fx.banner(`NEW LEADER!\n${top.nickname}`, 'gold'); sfx.leader(); }, 900);
      }
      if (top && top.score > 0) leaderId = top.id;
    }
    if (phase === 'lobby') music.play(cueFor(state));
    // Stage title cards: ROUND 2 (×2) and FINAL QUESTION (×3).
    const mult = g.multiplier || 1;
    if (inGame && !isRevealPhase(phase) && mult !== lastRoundSeen) {
      if (mult === 2) fx.banner('ROUND 2!\nDOUBLE POINTS', 'gold');
      if (mult === 3) fx.banner('FINAL QUESTION!\nTRIPLE POINTS', 'gold');
      if (mult > 1) sfx.leader();
    }
    if (inGame && !isRevealPhase(phase)) lastRoundSeen = mult;
    if (!inGame) lastRoundSeen = 1;
    // Pixel wipe between screens (not between lobby re-renders).
    pendingHtml = html; pendingPhase = phase;
    if (!wiping) {
      wiping = true;
      wipeFocus = focusedBefore;
      fx.wipe(() => {
        // Whatever happens below, the wipe is over: a throw here must not leave `wiping` set, or
        // every later screen would queue behind it and the TV would freeze on this one.
        try {
          phaseView.innerHTML = pendingHtml || '';
          lastPhaseHtml = pendingHtml || '';
          syncDetailCache();
          phaseView.dataset.phase = pendingPhase; // what's on screen (the lab waits for it)
          // The countdown's text first, then the fit: fitted with the timer still empty (a line on its
          // own, e.g. Telephone's), the screen grew by that line right after and overflowed the stage.
          countdown((state.gameState || {}).endsAt, '.timer', tick);
          layoutStage(true);
          keepFocus(wipeFocus); // the remote's focused control was in the old screen
          wipeFocus = null;
          centreShelf();
        } finally {
          wiping = false;
        }
      });
    }
  } else if (wiping) {
    pendingHtml = html; pendingPhase = phase;
  } else {
    const phaseHtmlChanged = html !== lastPhaseHtml;
    if (phaseHtmlChanged) lastPhaseHtml = html;
    phaseView.dataset.phase = phase;
    // Small updates (counts, votes) without restarting animations; an identical screen is left alone.
    if (phaseHtmlChanged) morph(phaseView, html);
    syncDetailCache();
    countdown(g.endsAt, '.timer', tick); // (before the fit, as above: morph may have emptied the timer)
    if (phaseHtmlChanged) layoutStage();
  }
  narrateScreen(state, key, freshGame); // on every update: some screens change what they say (the next confession)
  updateTimerBar(inGame ? g.endsAt : null);
  // Content attribution for sourced questions (Wikidata, Open Trivia DB, …).
  const srcEl = /** @type {HTMLElement} */ (document.getElementById('source-line'));
  srcEl.hidden = !(inGame && g.source);
  if (inGame && g.source && srcEl.textContent !== 'Source: ' + g.source) srcEl.textContent = 'Source: ' + g.source;
  keepFocus(focusedBefore);
  centreShelf();
}

/** What was focused when the running wipe started (keepFocus after it). @type {Element | null} */
let wipeFocus = null;
/** An arrow was pressed with nothing to focus yet (before the menu was drawn). */
let wantFocus = false;
/** With the remote, on the menu: if the focused control just vanished (a dialog closed, the menu was
 * redrawn), the focus goes to the open dialog's first control or a cartridge rather than nowhere. Only on the
 * menu: in a game nothing is focused until an arrow is pressed — parked on Skip ⏭ (the first in-game button),
 * one OK skipped the question. */
function keepFocus(/** @type {Element | null} */ before) {
  const b = document.body.classList;
  if (!b.contains('kbd') || !b.contains('picking')) return;
  // Nothing was focused before the redraw (a mouse user, or the focus was let go): nothing to rescue,
  // unless an arrow asked for a focus before there was anything to focus. Focusing a cartridge here
  // otherwise would turn the wheel to it on its own.
  if ((!before || before === document.body) && !wantFocus) return;
  const a = /** @type {HTMLElement | null} */ (document.activeElement);
  if (a && a !== document.body && a.getClientRects().length) return;
  // The picked cartridge first: falling back to the shelf's first one spun the wheel back to the start.
  const t = /** @type {HTMLElement | null} */ (openBox() ? remoteTargets()[0]
    : document.querySelector(`.shelf .game-pick[data-game-id="${detailId}"]:not([aria-disabled="true"])`) || document.querySelector('.game-pick:not([aria-disabled="true"])'))
    || remoteTargets().find((el) => !el.closest('#controls, #topbar'));
  if (t) { t.focus({ preventScroll: true }); wantFocus = false; }
}

// Make the main question/prompt fill the stage (TV readability).
/** What the last fit was for: same words, same pictures, same screen size → the fit still holds.
 * Fitting forces many full layouts (the costliest thing the TV does: Cottage Lab profile, feel-plan.md),
 * so a small update that changes nothing visible (a phone's tap, a vote) must not redo it. */
let lastFitKey = '';
/** Avatars that were still loading at the last fit → their box then ("WxH"). @type {WeakMap<HTMLImageElement, string>} */
const loadingBoxes = new WeakMap();
/** @param {boolean} [force] something outside the text changed size (resize, fonts, images, a new screen) */
function layoutStage(force = false) {
  const inGame = state && !['lobby', 'gameover'].includes(state.phase);
  phaseView.classList.toggle('in-game', !!inGame);
  if (!inGame) { lastFitKey = ''; return; }
  // What decides the layout: the screen size, how many things are on it, and the words in the big
  // fitted text. A counter ticking ("3 of 6 answered") or a vote arriving doesn't.
  const big = [...phaseView.querySelectorAll('h1, .vs-card, .big-answer')].map((e) => e.textContent).join('|');
  const key = `${innerWidth}x${innerHeight}|${phaseView.getElementsByTagName('*').length}|${phaseView.querySelectorAll('img').length}|${big}`;
  if (!force && key === lastFitKey) return;
  lastFitKey = key;
  // A crowded screen (a results list for 6+ players) gets a smaller headline, so the list keeps its
  // size instead of the whole screen being zoomed down under the 28 px floor.
  const crowded = phaseView.querySelectorAll('ol.answers li, .bars .bar-row, .dd-dives li, .tt-wall li').length >= 6;
  // Answers to read or pick from: the headline leaves them room, and they grow into what is left.
  const list = /** @type {HTMLElement | null} */ (phaseView.querySelector(ANSWER_LISTS));
  const versus = phaseView.querySelector('.versus');
  /** @type {NodeListOf<HTMLElement>} */ (phaseView.querySelectorAll('h1.prompt, h1:not(.prompt)')).forEach((h, i) => { if (i === 0) h.dataset.fit = crowded ? '0.07,3' : list || versus ? '0.085,3' : '0.13,4'; });
  // One size for the whole list (marked, so morph keeps it): its CSS size first, grown below.
  if (list) { list.dataset.fit = 'fill'; list.style.fontSize = ''; }
  // Head to head, each answer fills its own card: a short one is huge, a long one still readable.
  /** @type {NodeListOf<HTMLElement>} */ (phaseView.querySelectorAll('.vs-text')).forEach((c) => { c.dataset.fit = c.closest('.voted') ? '0.1,5,0.24' : '0.16,6,0.42'; });
  /** @type {NodeListOf<HTMLElement>} */ (phaseView.querySelectorAll('.big-answer')).forEach((c) => { c.dataset.fit = '0.12,2'; });
  /** @type {NodeListOf<HTMLElement>} */ (phaseView.querySelectorAll('.chain-text')).forEach((c) => { c.dataset.fit = '0.08,8,0.26'; });
  phaseView.style.setProperty('--shrink', '1');
  fitAll(phaseView);
  if (list) growList(list);
  shrinkToStage();
  // The size each still-loading avatar's box has now (layout is fresh here: these reads are free).
  for (const img of /** @type {NodeListOf<HTMLImageElement>} */ (phaseView.querySelectorAll('img.avatar'))) if (!img.complete) loadingBoxes.set(img, `${img.offsetWidth}x${img.offsetHeight}`);
}

/** Lists of answers on the TV (their items are sized in em, so one font size scales them all). */
const ANSWER_LISTS = 'ol.answers, .herd-cards, .clue-list, .tt-wall, .dd-judge, .dd-dives';
/** Grow a list of answers until the screen is full: the free height is read once, the size is searched off-screen.
 * @param {HTMLElement} list */
function growList(list) {
  const cs = getComputedStyle(phaseView);
  const kids = /** @type {HTMLElement[]} */ ([...phaseView.children]).filter((k) => k.offsetHeight);
  if (!kids.length) return;
  const used = Math.max(...kids.map((k) => k.offsetTop + k.offsetHeight)) - Math.min(...kids.map((k) => k.offsetTop));
  const free = phaseView.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - used;
  if (free < 8) return; // full already (shrinkToStage takes it from here)
  const size = fillSize(list, { maxHeight: list.offsetHeight + free - 4, maxPx: innerHeight * 0.1, cls: 'phase-view in-game' });
  if (size) list.style.fontSize = size + 'px';
}

/** Never scroll during a game: if the screen's content is taller than the stage (long answers,
 * many players), scale it down until it fits (CSS zoom keeps it crisp and re-flows the text). */
function shrinkToStage() {
  const stage = /** @type {HTMLElement} */ (document.getElementById('stage'));
  const fits = () => stage.scrollHeight - stage.clientHeight <= 1;
  let z = 1;
  if (!fits()) {
    // Binary search for the biggest zoom that fits (gaps and padding don't scale, so ratios alone
    // undershoot — don't start the search from the overflow ratio: it can't reach the real answer).
    let lo = 0.45, hi = 1;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      phaseView.style.setProperty('--shrink', mid.toFixed(3));
      if (fits()) lo = mid; else hi = mid;
    }
    z = lo;
    phaseView.style.setProperty('--shrink', z.toFixed(3));
  }
  // One pixel too many can be plain rounding, or real (the screen could scroll by it): a hair smaller settles it.
  if (stage.scrollHeight - stage.clientHeight === 1) {
    phaseView.style.setProperty('--shrink', (z - 0.01).toFixed(3));
    if (stage.scrollHeight - stage.clientHeight <= 0) z -= 0.01;
    else if (z < 1) phaseView.style.setProperty('--shrink', z.toFixed(3));
    else phaseView.style.removeProperty('--shrink');
  }
  phaseView.classList.toggle('shrunk', z < 1);
}
window.addEventListener('resize', () => layoutStage(true));
// Refit when the stage changes size (sidebar sliding away, fonts loading, …).
let lastStageW = 0;
new ResizeObserver(() => {
  const w = phaseView.clientWidth;
  if (Math.abs(w - lastStageW) > 4) { lastStageW = w; layoutStage(true); }
}).observe(phaseView);
if (document.fonts) void document.fonts.ready.then(() => layoutStage(true));
// Avatars and drawings load after the screen is laid out and make it taller: fit again once they're in.
/** @type {number | null} */
let refitTimer = null;
// An avatar whose box already had its final size when the screen was fitted can't move anything: skip it.
// On a slow TV each refit is the whole fit + zoom search, and a reveal with a dozen avatars did it a dozen
// times. Not every avatar: one that's still loading can take no space (an <img alt=""> before its picture;
// skipping them all made the snapshot test overflow), so the box is compared, not assumed.
phaseView.addEventListener('load', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('avatar') && loadingBoxes.get(img) === `${img.offsetWidth}x${img.offsetHeight}`) return;
  if (refitTimer) return;
  refitTimer = window.setTimeout(() => { refitTimer = null; layoutStage(true); }, 50);
}, true);
/** Tests: the screen has nothing left that could change its size — no re-fit pending, fonts in,
 * every image decoded, no screen wipe running. A screen measured then is measured as it will stay. */
/** @type {any} */ (window).cfLayoutBusy = () => (refitTimer ? 'refit pending' : wiping ? 'wipe running'
  : document.fonts && document.fonts.status !== 'loaded' ? 'fonts loading'
    : [...phaseView.querySelectorAll('img')].filter((i) => !/** @type {HTMLImageElement} */ (i).complete).map((i) => 'image ' + /** @type {HTMLImageElement} */ (i).src.slice(0, 60)).join(', ') || '');
/** @type {any} */ (window).cfLayoutIdle = () => !(/** @type {any} */ (window).cfLayoutBusy());

function tick(/** @type {any} */ left) {
  const song = state && /^lc-(tune|song|compose)$/.test(state.phase); // Loon Call: no ticks across its beat
  if (left > 0 && left <= 5 && !song) sfx.tick();
  // Only while people are still answering: not on a reveal, a result (mg-result, lc-result…) or an intro card.
  const inputish = state && !/lobby|gameover|reveal|result|intro|night-next/.test(state.phase);
  music.setHurry(inputish && left > 0 && left <= 10);
}

function shake() {
  if (document.body.classList.contains('calm')) return;
  const st = /** @type {HTMLElement} */ (document.getElementById('stage'));
  st.classList.remove('shake'); void st.offsetWidth; st.classList.add('shake');
}

// The lobby shows what the narrator will really sound like (loading / ready / too slow → robot).
document.addEventListener('cf:voice', (e) => {
  const el = document.getElementById('voice-status');
  if (el) el.textContent = /** @type {CustomEvent} */ (e).detail || '';
});
// The browser's own voices arrive a moment after the page loads: refresh the 🎙 list when they do.
document.addEventListener('cf:voices', () => { if (state && document.body.classList.contains('picking') && document.activeElement !== document.getElementById('set-voice')) render(); });

// --- TV remote ------------------------------------------------------------------------------------
// A TV browser is driven by a remote: arrow keys + OK (Enter) + Back, no mouse (Samsung's pointer
// mode is slow). Arrows move the focus to the nearest control in that direction, OK presses it, and
// the focus ring is big enough to see from the couch (docs/future-features/feel-plan.md, M7).
const FOCUSABLE = 'button:not([disabled]), select:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
/** @type {Record<string, [number, number]>} key → direction */
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** The open ⚙ Settings / 🏆 Stats box on the menu, if any: the remote stays inside it until it closes. */
function openBox() {
  return /** @type {HTMLElement | null} */ (document.querySelector('.game-menu .retro-box:not([hidden])'));
}
/** Visible controls (inside the open dialog box, when there is one). */
function remoteTargets() {
  const box = openBox();
  return /** @type {HTMLElement[]} */ ([...(box || document).querySelectorAll(FOCUSABLE)]).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && !el.closest('[hidden]');
  });
}
/** The nearest control from `from` in direction (dx, dy): distance along it, plus sideways drift ×2.
 * @param {HTMLElement} from @param {number} dx @param {number} dy */
function nearest(from, dx, dy) {
  const a = from.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bestScore = Infinity;
  for (const el of remoteTargets()) {
    if (el === from) continue;
    const b = el.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const along = (bx - ax) * dx + (by - ay) * dy;
    if (along <= 1) continue;
    const score = along + 2 * Math.abs((bx - ax) * dy + (by - ay) * dx);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  return best;
}
// Back on a TV remote leaves the page (browser history): one stray press in the middle of a round would
// end the night. Like TV apps: the first press only says how to leave, a second one within 3 s leaves.
/** @type {number} */
let backAt = 0;
/** @param {KeyboardEvent} e */
function isBack(e) {
  const typing = e.target instanceof HTMLElement && e.target.matches('input[type="text"], input:not([type]), textarea');
  return e.key === 'XF86Back' || e.key === 'BrowserBack' || e.keyCode === 10009 || e.key === 'GoBack' || (e.key === 'Backspace' && !typing);
}
/** @type {number} */
let toastTimer = 0;
/** A short note at the bottom of the TV (Back hint, a setting that changed). @param {string} text */
function remoteToast(text) {
  let el = document.getElementById('remote-toast');
  if (!el) { el = document.createElement('div'); el.id = 'remote-toast'; el.className = 'remote-toast'; document.body.appendChild(el); }
  el.textContent = text;
  el.hidden = false;
  el.classList.remove('tap'); void el.offsetWidth; el.classList.add('tap');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { if (el) el.hidden = true; }, 2500);
}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  // Back / Escape with ⚙ Settings open: close it (that's what "back" means there).
  if ((moreOpen || statsOpen) && (isBack(e) || e.key === 'Escape')) {
    e.preventDefault();
    const was = moreOpen ? '.more-btn' : '.stats-btn';
    moreOpen = false; statsOpen = false;
    render();
    const btn = /** @type {HTMLElement | null} */ (document.querySelector(was));
    if (btn) btn.focus();
    return;
  }
  if (isBack(e)) {
    e.preventDefault();
    // Second press: leave. Done here rather than left to the browser, which doesn't go back on every key
    // that means Back (desktop Chrome ignores Backspace; TV browsers differ).
    if (Date.now() - backAt < 3000) { history.back(); return; }
    backAt = Date.now();
    remoteToast('Press BACK again to leave Cabin Fever');
    return;
  }
  document.body.classList.add('kbd');
  if (!overlay.hidden) {
    if (e.key === 'Enter' || e.key === ' ' || e.key in ARROWS) { e.preventDefault(); overlay.click(); }
    return;
  }
  const cur = /** @type {HTMLElement | null} */ (document.activeElement);
  const onControl = cur && cur !== document.body && cur.matches(FOCUSABLE);
  if (e.key in ARROWS) {
    if (cur && cur.matches('input[type="text"], input:not([type])')) return; // typing: arrows move the caret
    const [dx, dy] = ARROWS[e.key];
    if (dx && cur && cur.matches('input[type="range"]')) return; // ◀ ▶ turn a volume slider (the browser fires input/change); ▲ ▼ leave it
    if (dx && cur instanceof HTMLSelectElement) { e.preventDefault(); stepSelect(cur, dx, false); return; } // ◀ ▶ step a dropdown's choices
    e.preventDefault();
    // Along the cartridge shelf: the next one in line. The shelf stops at its first and last cartridge
    // (going round from the last to the first flung the whole wheel back across the screen).
    const shelf = cur && dx && cur.matches('.game-pick') ? [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.shelf .game-pick'))] : null;
    const along = shelf && cur ? shelf[Math.max(0, Math.min(shelf.length - 1, shelf.indexOf(cur) + dx))] : null;
    const next = along || (onControl ? nearest(/** @type {HTMLElement} */ (cur), dx, dy)
      : ((openBox() ? null : /** @type {HTMLElement | null} */ (document.querySelector('.game-pick:not([aria-disabled="true"]), .next-game-btn'))) || remoteTargets()[0] || null));
    wantFocus = !next; // nothing to focus yet (the menu isn't drawn): it lands as soon as it is (keepFocus)
    if (next && next !== cur) {
      // Onto a cartridge, focusin turns the wheel (its clicks are the sound): no scrollIntoView on top of it.
      next.focus({ preventScroll: true });
      if (!next.matches('.game-pick')) { next.scrollIntoView({ block: 'nearest', inline: 'center', behavior: document.body.classList.contains('calm') ? 'auto' : 'smooth' }); sfx.select(); }
      else if (!along) sfx.select();
    }
  } else if (e.key === 'Enter' && !onControl && document.body.classList.contains('picking') && !openBox()) {
    // OK on the menu with nothing focused (back from a game, or the mouse showed a game's description):
    // the highlighted game starts. Nothing highlighted yet: OK lands on a cartridge, as an arrow would.
    e.preventDefault();
    const lit = /** @type {HTMLElement | null} */ (detailId ? document.querySelector(`.shelf .game-pick[data-game-id="${detailId}"]`) : null);
    const card = lit || /** @type {HTMLElement | null} */ (document.querySelector(`.shelf .game-pick[data-game-id="${pickId}"]`) || document.querySelector('.game-pick:not([aria-disabled="true"])'));
    if (!card) { wantFocus = true; return; }
    card.focus({ preventScroll: true });
    if (lit) card.click(); else sfx.select();
  } else if (e.key === 'Enter' && !onControl && document.querySelector('.next-game-btn')) {
    // The final scores: OK goes on to the menu (its one button), without hunting for the focus first.
    e.preventDefault();
    /** @type {HTMLElement} */ (document.querySelector('.next-game-btn')).click();
  } else if (e.key === 'Enter' && onControl && cur instanceof HTMLSelectElement) {
    // OK on a dropdown: open its list where the browser can (Chrome won't open a <select> on Enter), else
    // step to the next choice (older TV browsers have no showPicker()).
    e.preventDefault();
    const sel = /** @type {HTMLSelectElement & { showPicker?: () => void }} */ (cur);
    let opened = false;
    if (typeof sel.showPicker === 'function') { try { sel.showPicker(); opened = true; } catch (er) { /* not allowed here */ } }
    if (!opened) stepSelect(sel, 1, true);
    pressFx(cur);
  } else if (e.key === 'Enter' && onControl && cur && cur.matches('input[type="checkbox"]')) {
    e.preventDefault(); cur.click(); // OK toggles a switch (browsers only do that for Space)
    pressFx(cur.closest('.toggle'));
  } else if (e.key === 'Enter' && onControl && cur) pressFx(cur);
});
/** Move a dropdown to its next/previous choice (skipping disabled ones) and tell the page, as a pick would.
 * @param {HTMLSelectElement} sel @param {number} dir @param {boolean} round go round from the last to the first */
function stepSelect(sel, dir, round) {
  const n = sel.options.length;
  let i = sel.selectedIndex;
  for (let k = 0; k < n; k++) {
    i += dir;
    if (i < 0 || i >= n) { if (!round) return; i = (i + n) % n; }
    if (!sel.options[i].disabled) break;
  }
  if (i === sel.selectedIndex || sel.options[i].disabled) return;
  sel.selectedIndex = i;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  sfx.select();
}
document.addEventListener('mousedown', () => { document.body.classList.remove('kbd'); wantFocus = false; });

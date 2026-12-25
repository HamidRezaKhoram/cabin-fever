/*
 * GitHub Pages build — the HOST side (TV page, plus /admin and /highlights on the same browser).
 * The game server (core/rooms.js and every game) runs right here in the page:
 *  - window.io() returns a socket wired to the in-page server (no network for the TV itself);
 *  - once the room has a code, phones can reach it through the transport (PeerJS or local tabs);
 *  - fetch('/api/...') is answered locally (house rules, content editor, highlights, info);
 *  - saved data (history, stats, house rules) lives in this browser's localStorage.
 * AGPLv3 — see LICENSE.
 */
'use strict';

const fsShim = require('./shims/fs');
const { Sock, pairWires, pickTransport, fastChannel, showLanAddress, lanAllowed, guardPeer, PREFIX } = require('./net');
const { qrDataUrl } = require('./qr');
const { offline } = require('./offline');

offline('tv');

/** The page's folder ("/cabin-fever/" on GitHub Pages, "/" elsewhere). */
const BASE = location.pathname.replace(/[^/]*$/, '');

/** Is this the TV page (not /admin or /highlights, which share this file)? */
const IS_TV = /\/host(\.html)?$/.test(location.pathname);
/** True when this page must not own the saved room: /admin and /highlights, or a second TV tab. */
let secondTab = !IS_TV;
/**
 * The room is saved (core/rooms.js) so a reload of the TV page brings it back. Only ONE tab may
 * own that saved room: the first TV tab holds a browser lock for as long as it lives; a second TV
 * tab starts its own, unsaved room instead of adopting the first one's.
 * @returns {Promise<void>}
 */
function claimRoom() {
  const locks = /** @type {any} */ (navigator).locks;
  if (!IS_TV || !locks) return Promise.resolve();
  return new Promise((resolve) => {
    locks.request('cf-tv-room', { ifAvailable: true }, (/** @type {unknown} */ lock) => {
      if (!lock) {
        // Taken — but a reload's old page may still be letting go of it: wait up to 2 s before
        // deciding this is a second tab (which would start a new, unsaved room).
        locks.request('cf-tv-room', { signal: AbortSignal.timeout(2000) }, () => { resolve(); return new Promise(() => {}); })
          .catch(() => { secondTab = true; resolve(); });
        return undefined;
      }
      resolve();
      return new Promise(() => {}); // held until this tab closes or reloads
    }).catch(() => resolve());
  });
}

/** @type {Promise<void> | null} */
let ready = null;
/** boot() has finished (pools loaded, second-tab flag set): only then may core modules load. */
let booted = false;
/** Content pools come with the build (one JSON file); everything waits for them. */
function boot() {
  if (!ready) {
    ready = Promise.all([fetch(BASE + 'content/pools.json').then((r) => r.json()), claimRoom()]).then(([map]) => {
      fsShim.preload(/** @type {Record<string, string>} */ (map));
      // Read by core/rooms.js when it loads (after this): don't save or restore rooms here.
      if (secondTab) /** @type {any} */ (globalThis).CF_SECOND_TAB = true;
      if (secondTab && IS_TV) secondTabNote();
      booted = true;
    });
  }
  return ready;
}
/** A second TV tab gets its own room that isn't saved (so it can't take the first tab's): say so,
 * or a reload here looks like it "lost" the room. */
function secondTabNote() {
  const show = () => {
    const el = document.createElement('div');
    el.className = 'second-tab-note';
    el.textContent = 'Another tab is hosting your saved room. This tab has its own room, and it won\'t be kept after a reload.';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 15000); // said once; then it gets out of the way of the room code
  };
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
}
// The game modules are required lazily so they read the pools only after boot().
const core = () => /** @type {typeof import('../core/rooms')} */ (require('../core/rooms'));
const admin = () => /** @type {typeof import('../core/admin')} */ (require('../core/admin'));
const stats = () => /** @type {typeof import('../games/stats')} */ (require('../games/stats'));
const house = () => /** @type {typeof import('../games/house')} */ (require('../games/house'));

// ---- the TV's own socket + listening for phones
const transport = pickTransport();
/** @type {(() => void) | null} */
let stopListening = null;
let peerSeq = 0;

/** Phones can join room `code` from now on. After a reload the broker may still hold the room's
 * name for the page that just went away: try again for a few seconds.
 * @param {string} code @param {number} [attempt] */
function listen(code, attempt = 0) {
  if (stopListening) stopListening();
  stopListening = transport.listen(code, (wire, path) => {
    const s = new Sock('phone-' + (++peerSeq));
    guardPeer(s); // a phone's messages: no TV commands, no fake link events (web/net.js)
    core().connection(/** @type {any} */ (s));
    s.attach(wire);
    s.fire('connect');
    // The phone went quiet (asleep) and is back on the same direct link: no new connection needed,
    // just ask it to take its seat again.
    wire.onRevive(() => { s.attach(wire); s.emit('net:resync'); });
    // Note how this phone is linked (straight over the Wi-Fi, or through an internet relay): the TV
    // marks relayed phones, since that path is the slow one.
    if (path) {
      setTimeout(() => {
        path().then((p) => {
          if (!p) return;
          s.data.net = p.type;
          if (p.type === 'relay') console.warn('[cabin fever] a phone is connected through an internet relay (slower): is it on the same Wi-Fi?');
        }).catch(() => {});
      }, 2000);
    }
  }, (err) => {
    // After a crash the broker can hold the room's name for about a minute: keep trying (capped
    // backoff, no limit) and tell the TV once, so it doesn't sit there looking ready.
    if (err === 'unavailable-id') {
      if (attempt === 8) document.dispatchEvent(new CustomEvent('cf:room-taken', { detail: code }));
      setTimeout(() => listen(code, attempt + 1), Math.min(5000, 1500 + attempt * 300));
      return;
    }
    console.warn('[cabin fever] could not open the room for phones:', err);
  });
}

/** socket.io's io() for the TV page: a socket to the server running in this page. */
function io() {
  const tv = new Sock('tv');
  void boot().then(() => {
    const server = new Sock('server-tv');
    const [a, b] = pairWires();
    core().connection(/** @type {any} */ (server));
    server.attach(a);
    tv.attach(b);
    tv.on('host:roomCreated', (/** @type {{ code: string }} */ m) => listen(m.code));
    server.fire('connect');
    tv.fire('connect');
  });
  return tv;
}

// ---- /api/* answered in the page
/** @param {number} status @param {unknown} body */
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** @param {string} rel path after the base, e.g. "api/admin/rules" @param {URLSearchParams} q @param {RequestInit | undefined} init */
function api(rel, q, init) {
  const method = (init && init.method) || 'GET';
  /** @type {Record<string, any>} */
  let body = {};
  try { body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {}; } catch (e) { body = {}; }
  if (rel === 'api/info') return json(200, { publicUrl: location.origin + BASE, lan: [], https: [], httpsPort: null, p2p: true });
  if (rel === 'api/highlights') {
    const code = String(q.get('room') || '').toUpperCase();
    /** @type {any} */
    let tonight = null;
    try { tonight = code ? JSON.parse(localStorage.getItem(TONIGHT_KEY) || 'null') : null; } catch (e) { tonight = null; }
    // The hall of fame and players come from this browser's own stats; only tonight's list is copied.
    const base = stats().summary(null);
    return json(200, tonight && tonight.code === code ? { ...base, tonight: tonight.tonight } : base);
  }
  if (rel === 'api/content-stats') return json(200, /** @type {any} */ (require('../games/library')).stats());
  if (rel === 'api/admin/rules') {
    const r = method === 'POST' ? admin().setRules(body) : admin().getRules(core().GAME_LIST);
    return json(r.status, r.body);
  }
  const m = /^api\/admin\/content\/([\w-]+)(?:\/([\w-]+)(\/disabled)?)?$/.exec(rel);
  if (m) {
    const [, pool, id, dis] = m;
    const r = id && dis ? admin().setDisabled(pool, id, !!body.disabled)
      : id && method === 'DELETE' ? admin().removeContent(pool, id)
        : method === 'POST' ? admin().addContent(pool, body)
          : admin().listContent(pool, String(q.get('q') || ''), Number(q.get('page')) || 0);
    return json(r.status, r.body);
  }
  return json(404, { error: 'not available in the browser version' });
}

const realFetch = window.fetch.bind(window);
/** @param {RequestInfo | URL} input @param {RequestInit} [init] */
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  const rel = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : url.pathname.replace(/^\//, '');
  // Music lists and the voice flag are static files in the build; every other /api call is answered here.
  if (rel.startsWith('api/') && !rel.startsWith('api/music') && rel !== 'api/voice') { await boot(); return api(rel, url.searchParams, init); }
  return realFetch(input, init);
};

// ---- keep tonight's highlights readable from the /highlights tab; follow /admin edits
// The summary carries every highlight's drawing, so it is only built and written when it could have
// changed: every stats change is saved to stats.json (games/stats.js) and a room's own highlights are
// added at the front of room.highlights — a cheap fingerprint of both, instead of a big write every 5 s.
// One key, the open room's own list only (drawings capped like rooms.json's): a key per room code, each
// a full summary with the all-time drawings, was never removed and filled the ~5 MB localStorage within
// a few nights — after which every save (rooms.json included: a TV reload lost the room) failed silently.
const TONIGHT_KEY = 'cf.tonight';
try {
  for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith('cf.tonight.')) localStorage.removeItem(k); }
} catch (e) { /* storage blocked */ }
let tonightSaved = '';
setInterval(() => {
  if (!booted) return;
  const room = [.../** @type {Map<string, any>} */ (core().rooms).values()].find((r) => !r.closed);
  if (!room) return;
  const hl = room.highlights || [];
  const mark = `${room.code}|${hl.length}|${hl.length ? hl[0].at : ''}`;
  if (tonightSaved === mark) return;
  try { localStorage.setItem(TONIGHT_KEY, JSON.stringify({ code: room.code, tonight: core().fewerImages(hl) })); tonightSaved = mark; } catch (e) { /* full: try again next time */ }
}, 5000);
addEventListener('storage', (e) => {
  if (e.key && e.key.endsWith('/house-rules.json') && booted) house().reload();
});

/** @type {any} */ (window).io = io;

// ---- Android phones that can't reach the TV (web/net.js showLanAddress)
if (IS_TV) void showLanAddress(false);
/** @type {HTMLElement | null} */
let lanBox = null;
/** "Not now", or the browser refused: the box doesn't come back by itself. */
let lanAnswered = false;
/** Puts away a box nobody answered once no phone has been stuck for a while (it got in, or gave up). A
 * different phone getting in doesn't: the stuck one still needs the help. @type {ReturnType<typeof setTimeout> | null} */
let lanIdle = null;
const LAN_IDLE_MS = 60000;
function stopLanIdle() { if (lanIdle) clearTimeout(lanIdle); lanIdle = null; }
function closeLan() { stopLanIdle(); if (lanBox) lanBox.remove(); lanBox = null; }
/** @param {boolean} asked opened from ⚙ Settings (not by a phone that failed) */
function offerLan(asked) {
  // Asked for again while the last answer still shows (allowed it since?): start over. It did nothing for 25 s.
  if (lanBox && asked && !lanBox.querySelector('[data-lan="allow"]')) closeLan();
  if (lanBox) return;
  const box = lanBox = document.createElement('div');
  box.className = 'lan-help retro-box';
  box.setAttribute('role', 'alert');
  box.innerHTML = `<p><b>${asked ? 'Can\'t get a phone in?' : 'A phone can\'t reach the TV.'}</b> Android phones often can't see this computer on the Wi-Fi.</p>
    <p>Press the button, then <b>Allow</b>: the browser then shows phones where the TV is. (The microphone is never used — it is switched off straight away.)</p>
    <p><button type="button" data-lan="allow">📶 Help phones find the TV</button> <button type="button" data-lan="close">Not now</button></p>`;
  document.body.appendChild(box);
  box.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('[data-lan]') : null);
    if (!b || lanBox !== box) return;
    if (b.dataset.lan !== 'allow') { lanAnswered = true; closeLan(); return; }
    stopLanIdle(); // the browser's question can take a while: leave the box for the answer
    void showLanAddress(true).then((ok) => {
      lanAnswered = !ok;
      box.innerHTML = ok ? '<p>✓ Done — ask the phone to tap <b>Join</b> again.</p>' : '<p>The browser didn\'t allow it (or this computer has no microphone). Click the icon left of the web address → Site settings → Microphone → <b>Allow</b>, then ask the phone to tap <b>Join</b> again. Phones on the same Wi-Fi as the TV may still fail: try the Docker version, or another Wi-Fi.</p>';
      setTimeout(() => { if (lanBox === box) closeLan(); }, ok ? 6000 : 25000);
    });
  });
  const first = /** @type {HTMLElement | null} */ (asked ? box.querySelector('[data-lan="allow"]') : null);
  if (first) first.focus(); // the remote carries on from here
}
document.addEventListener('cf:phone-stuck', () => {
  if (lanAnswered || secondTab) return;
  void lanAllowed().then((ok) => {
    if (ok || lanAnswered) return; // the address is already shown: this button wouldn't help
    if (!lanBox) { offerLan(false); lanIdle = setTimeout(closeLan, LAN_IDLE_MS); }
    else if (lanIdle) { clearTimeout(lanIdle); lanIdle = setTimeout(closeLan, LAN_IDLE_MS); }
  });
});
document.addEventListener('cf:lan-help', () => offerLan(true));
// Leaving the page: save the room as it is now, and free its name at the broker for the reload.
addEventListener('pagehide', () => {
  if (ready && !secondTab) { try { core().flushRooms(); } catch (e) { /* not booted */ } }
  if (stopListening) { try { stopListening(); } catch (e) { /* gone */ } stopListening = null; }
});

/** @type {any} */ (window).CABIN = { p2p: true, prefix: PREFIX, qrDataUrl, boot, fastChannel, secondTab: () => secondTab };

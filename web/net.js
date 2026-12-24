/*
 * The browser build's networking: a socket with the socket.io surface the game uses (on/emit/acks/
 * onAny/connected/disconnect/volatile/timeout), carried over one of two transports:
 *  - PeerJS (WebRTC data channels): the TV's browser is the server, phones connect to it directly;
 *    the free PeerJS broker only introduces them (game traffic never goes through it).
 *  - BroadcastChannel ("?net=local"): tabs of one browser talk to each other — used by the tests
 *    and handy for trying a game on one computer. No internet needed.
 * AGPLv3 — see LICENSE.
 */
'use strict';

const PREFIX = 'cabinfever-';
/** Messages a socket holds while its link is down. */
const MAX_QUEUE = 64;
/** Acks waiting for a reply (a reply that never comes would otherwise stay forever). */
const MAX_ACKS = 256;

/** @typedef {{ t: 'e', ev: string, args: unknown[], ack?: number } | { t: 'a', id: number, args: unknown[] } | { t: 'p' }} Msg */
/** One piece of a big message (see chunker). @typedef {{ t: 'c', id: number, i: number, n: number, d: string }} Piece */

/** PeerJS's JSON channel refuses any message of 16,300 bytes or more ("message-too-big", which
 * also closed the link): a drawing (~60 KB) never got through. Bigger messages go as pieces of
 * CHUNK UTF-16 units (≤ 3 bytes each once encoded, so a piece stays well under the limit). */
const CHUNK = 4000;
/** Big messages being put back together at once (a half-sent one is dropped past this). */
const MAX_PARTS = 8;

/** Wraps a message sender/receiver pair so big messages travel in pieces.
 * @param {(m: Msg | Piece) => void} sendOne @returns {{ send(m: Msg): void, receive(m: any, deliver: (m: Msg) => void): void }} */
function chunker(sendOne) {
  let nextId = 0;
  /** @type {Map<number, string[]>} */
  const parts = new Map();
  return {
    send(m) {
      const s = JSON.stringify(m);
      if (s.length <= CHUNK) return sendOne(m);
      const id = ++nextId, n = Math.ceil(s.length / CHUNK);
      for (let i = 0; i < n; i++) sendOne({ t: 'c', id, i, n, d: s.slice(i * CHUNK, (i + 1) * CHUNK) });
    },
    receive(m, deliver) {
      if (!m || m.t !== 'c') return deliver(m);
      const { id, i, n, d } = m;
      if (!Number.isInteger(id) || !Number.isInteger(i) || !Number.isInteger(n) || i < 0 || i >= n || n > 1000 || typeof d !== 'string' || d.length > CHUNK) return; // (an oversized piece could fill the TV's memory)
      let got = parts.get(id);
      if (!got) {
        if (parts.size >= MAX_PARTS) parts.delete(/** @type {number} */ (parts.keys().next().value));
        got = new Array(n); parts.set(id, got);
      }
      got[i] = d;
      for (let k = 0; k < n; k++) if (got[k] === undefined) return;
      parts.delete(id);
      let whole;
      try { whole = JSON.parse(got.join('')); } catch (e) { return; }
      deliver(whole);
    },
  };
}
/** A link to one peer: send a message, hear messages and the close. `sendFast` (WebRTC only) sends
 * on the unordered, no-retransmit channel: newest-wins traffic that must never wait behind a lost packet.
 * @typedef {{ send(m: Msg): void, sendFast?: (m: Msg) => void, onMessage(fn: (m: Msg) => void): void, onClose(fn: () => void): void, close(): void }} Wire */

class Sock {
  /** @param {string} id */
  constructor(id) {
    this.id = id;
    /** @type {Record<string, any>} */
    this.data = {};
    this.connected = false;
    /** @type {Map<string, ((...a: any[]) => void)[]>} */
    this.handlers = new Map();
    /** @type {((ev: string, ...a: any[]) => void)[]} */
    this.anyIn = [];
    /** @type {((ev: string, ...a: any[]) => void)[]} */
    this.anyOut = [];
    /** @type {Map<number, (...a: any[]) => void>} */
    this.acks = new Map();
    this.seq = 0;
    /** @type {Wire | null} */
    this.wire = null;
    /** @type {Msg[]} queued while not connected */
    this.queue = [];
    /** @type {WeakSet<Wire>} wires this socket already listens to */
    this.wired = new WeakSet();
  }

  /** @param {string} ev @param {(...a: any[]) => void} fn */
  on(ev, fn) { const l = this.handlers.get(ev) || []; l.push(fn); this.handlers.set(ev, l); return this; }
  /** @param {string} ev @param {(...a: any[]) => void} fn */
  once(ev, fn) { const w = (/** @type {any[]} */ ...a) => { this.off(ev, w); fn(...a); }; return this.on(ev, w); }
  /** @param {string} ev @param {(...a: any[]) => void} [fn] */
  off(ev, fn) { this.handlers.set(ev, fn ? (this.handlers.get(ev) || []).filter((x) => x !== fn) : []); return this; }
  /** @param {string} ev */
  listeners(ev) { return [...(this.handlers.get(ev) || [])]; }
  /** @param {(ev: string, ...a: any[]) => void} fn */
  onAny(fn) { this.anyIn.push(fn); return this; }
  /** @param {(ev: string, ...a: any[]) => void} fn */
  onAnyOutgoing(fn) { this.anyOut.push(fn); return this; }
  /** socket.io's volatile: sent now or dropped, never queued, no ack (tilt, keep-warm pings, 30 fps
   * frames). Over WebRTC it travels on the fast channel (see fastChannel below). */
  get volatile() {
    return {
      emit: (/** @type {string} */ ev, /** @type {any[]} */ ...args) => {
        if (!this.connected || !this.wire) return this;
        if (typeof args[args.length - 1] === 'function') args.pop();
        for (const f of this.anyOut) f(ev, ...args);
        const m = /** @type {Msg} */ ({ t: 'e', ev, args });
        if (this.wire.sendFast) this.wire.sendFast(m); else this.wire.send(m);
        return this;
      },
    };
  }
  /** socket.io's `socket.timeout(ms).emit(ev, ..., cb)`: cb(err) if no reply in time. @param {number} ms */
  timeout(ms) {
    return {
      emit: (/** @type {string} */ ev, /** @type {any[]} */ ...args) => {
        const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
        if (!cb) return this.emit(ev, ...args);
        let done = false;
        // emit reserves its ack id before notifying listeners. Arm the deadline first so even
        // a transport that replies immediately can safely cancel it.
        const id = this.seq + 1;
        const t = setTimeout(() => {
          if (done) return;
          done = true;
          this.acks.delete(id);
          // A request that already failed must not turn into a late answer on reconnect.
          this.queue = this.queue.filter((m) => m.t !== 'e' || m.ack !== id);
          cb(new Error('timeout'));
        }, ms);
        this.emit(ev, ...args, (/** @type {any[]} */ ...r) => { if (!done) { done = true; clearTimeout(t); cb(null, ...r); } });
        return this;
      },
    };
  }

  /** Send an event to the other side (a trailing function is an ack callback). @param {string} ev @param {any[]} args */
  emit(ev, ...args) {
    /** @type {number | undefined} */
    let ack;
    if (typeof args[args.length - 1] === 'function') {
      ack = ++this.seq;
      this.acks.set(ack, args.pop());
      if (this.acks.size > MAX_ACKS) this.acks.delete(/** @type {number} */ (this.acks.keys().next().value));
    }
    for (const f of this.anyOut) f(ev, ...args);
    const m = /** @type {Msg} */ ({ t: 'e', ev, args, ack });
    if (this.wire && this.connected) this.wire.send(m);
    else {
      this.queue.push(m);
      // Offline for a long time: keep only the latest messages (older taps are stale anyway).
      if (this.queue.length > MAX_QUEUE) for (const old of this.queue.splice(0, this.queue.length - MAX_QUEUE)) if (old.t === 'e' && old.ack !== undefined) this.acks.delete(old.ack);
    }
    return this;
  }

  /** Fire local listeners (connect/disconnect and incoming events). @param {string} ev @param {any[]} args */
  fire(ev, ...args) { for (const f of this.listeners(ev)) { try { f(...args); } catch (e) { console.error(e); } } }

  /** @param {Msg} m */
  receive(m) {
    if (m.t === 'p') return; // heartbeat (handled by the wire)
    if (m.t === 'a') { const f = this.acks.get(m.id); this.acks.delete(m.id); if (f) f(...m.args); return; }
    if (m.t === 'e' && typeof m.ev !== 'string') return;
    const args = Array.isArray(m.args) ? [...m.args] : []; // (a peer's junk `args` threw here)
    if (m.ack !== undefined) { const id = m.ack; args.push((/** @type {any[]} */ ...r) => { if (this.wire) this.wire.send({ t: 'a', id, args: r }); }); }
    for (const f of this.anyIn) f(m.ev, ...args);
    this.fire(m.ev, ...args);
  }

  /** Attach a live wire and flush anything queued. @param {Wire} wire */
  attach(wire) {
    this.wire = wire;
    this.connected = true;
    if (!this.wired.has(wire)) { // a revived link is attached again: listen only once
      this.wired.add(wire);
      wire.onMessage((m) => { if (this.wire === wire) this.receive(m); });
      wire.onClose(() => { if (this.wire !== wire) return; this.connected = false; this.wire = null; this.fire('disconnect', 'transport close'); });
    }
    const q = this.queue; this.queue = [];
    for (const m of q) wire.send(m);
  }

  disconnect() { const w = this.wire; this.connected = false; this.wire = null; if (w) w.close(); this.fire('disconnect', 'io client disconnect'); return this; }
}

/** Two in-memory wires joined back to back (the TV talking to the server in its own page). */
function pairWires() {
  /** @type {((m: Msg) => void)[]} */ const toA = [];
  /** @type {((m: Msg) => void)[]} */ const toB = [];
  /** @type {(() => void)[]} */ const closeA = [];
  /** @type {(() => void)[]} */ const closeB = [];
  // JSON round trip + a macrotask: behaves like a network (no shared objects, no re-entrancy).
  const deliver = (/** @type {((m: Msg) => void)[]} */ to, /** @type {Msg} */ m) => { const copy = JSON.parse(JSON.stringify(m)); setTimeout(() => to.forEach((f) => f(copy)), 0); };
  /** @type {Wire} */
  const a = { send: (m) => deliver(toB, m), onMessage: (f) => { toA.push(f); }, onClose: (f) => { closeA.push(f); }, close: () => { closeA.concat(closeB).forEach((f) => f()); } };
  /** @type {Wire} */
  const b = { send: (m) => deliver(toA, m), onMessage: (f) => { toB.push(f); }, onClose: (f) => { closeB.push(f); }, close: () => { closeA.concat(closeB).forEach((f) => f()); } };
  return [a, b];
}

/** How often each side of a network link says "still here", and how long silence means it's dead.
 * A phone that goes to sleep stops sending; without this the TV would wait ~30 s for WebRTC to
 * notice, and a woken phone would sit on a dead link. */
const BEAT_MS = 2000;
const DEAD_MS = 7000;
/** The TV keeps a silent phone's direct link open this long: a phone waking from a short nap picks
 * up the same Wi-Fi link (no trip to the internet broker). */
const REVIVE_MS = 45000;
/** @typedef {Wire & { check(): void, onRevive(fn: () => void): void }} LiveWire */
/**
 * Wrap a network wire with a heartbeat. After DEAD_MS of silence it reports "closed" (the player
 * shows as asleep); with `revive` (the TV side) the link itself stays open for REVIVE_MS, and if the
 * phone speaks again `onRevive` fires instead of a costly reconnect. A side that was itself frozen
 * (a sleeping phone's timers stop) gives the link a moment to answer before judging it.
 * @param {Wire} raw @param {{ revive?: boolean }} [opts] @returns {LiveWire}
 */
function heartbeat(raw, opts = {}) {
  let last = Date.now();
  let tick = Date.now();
  /** @type {'live' | 'stale' | 'closed'} */
  let state = 'live';
  /** @type {(() => void)[]} */
  const onClose = [];
  /** @type {(() => void)[]} */
  const onRevive = [];
  /** @type {((m: Msg) => void)[]} */
  const onMsg = [];
  const hardClose = () => {
    if (state === 'closed') return;
    const wasLive = state === 'live';
    state = 'closed';
    clearInterval(timer);
    try { raw.close(); } catch (e) { /* already closed */ }
    if (wasLive) onClose.forEach((f) => f());
  };
  const goStale = () => {
    if (!opts.revive) return hardClose();
    state = 'stale';
    onClose.forEach((f) => f());
  };
  /** We were frozen (asleep): don't judge the link on old news, give it a moment to answer. */
  const grace = () => { last = Math.max(last, Date.now() - DEAD_MS + 2500); raw.send({ t: 'p' }); };
  const timer = setInterval(() => {
    const now = Date.now();
    if (now - tick > BEAT_MS * 2.5) grace();
    tick = now;
    const quiet = now - last;
    if (state === 'live' && quiet > DEAD_MS) goStale();
    else if (state === 'stale' && quiet > REVIVE_MS) hardClose();
    if (state !== 'closed') raw.send({ t: 'p' });
  }, BEAT_MS);
  raw.onMessage((m) => {
    last = Date.now();
    if (state === 'stale') { state = 'live'; onRevive.forEach((f) => f()); }
    if (state === 'live' && m.t !== 'p') onMsg.forEach((f) => f(m));
  });
  raw.onClose(hardClose);
  return {
    send: (m) => { if (state !== 'closed') raw.send(m); },
    sendFast: (m) => { if (state !== 'closed') (raw.sendFast || raw.send)(m); },
    onMessage: (f) => { onMsg.push(f); },
    onClose: (f) => { onClose.push(f); },
    onRevive: (f) => { onRevive.push(f); },
    close: hardClose,
    /** Waking up: ping and give the link a couple of seconds before deciding it's gone. */
    check: () => { if (state === 'live') grace(); },
  };
}

// ------------------------------------------------------------------ transports
/** @typedef {{ listen(code: string, onConn: (w: LiveWire, path?: () => Promise<{ type: string, rtt: number | null } | null>) => void, onError: (e: string) => void): () => void, connect(code: string, onOpen: (w: Wire) => void, onFail: (why: string) => void): void }} Transport */

/** The fast channel's fixed id (both ends create it themselves; PeerJS's own channel gets 0 or 1). */
const FAST_ID = 77;
/** Don't pile up behind a slow link: past this much unsent data, fast messages are dropped. */
const FAST_BUFFER = 16 * 1024;
/**
 * A second data channel on an open WebRTC link: unordered and never retransmitted (like UDP), so a
 * lost packet is simply gone instead of holding up everything behind it. For newest-wins traffic
 * (tilt 15×/s). "Negotiated": both ends create it with the same id — announcing it the normal way
 * would be picked up by PeerJS as its own channel.
 * @param {RTCPeerConnection} pc @param {(m: Msg) => void} onMessage
 * @returns {{ send(m: Msg): boolean, ready(): boolean, props(): { ordered: boolean, maxRetransmits: number | null }, close(): void } | null}
 */
function fastChannel(pc, onMessage) {
  try {
    const ch = pc.createDataChannel('cf-fast', { negotiated: true, id: FAST_ID, ordered: false, maxRetransmits: 0 });
    ch.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { /* not ours */ } };
    return {
      /** True if it went out (or was deliberately dropped); false if this channel can't carry it. */
      send: (m) => {
        if (ch.readyState !== 'open') return false;
        if (ch.bufferedAmount > FAST_BUFFER) return true; // congested: drop — a newer one is coming
        try { ch.send(JSON.stringify(m)); return true; } catch (e) { return false; }
      },
      ready: () => ch.readyState === 'open',
      props: () => ({ ordered: ch.ordered, maxRetransmits: ch.maxRetransmits }),
      close: () => { try { ch.close(); } catch (e) { /* closed */ } },
    };
  } catch (e) { return null; } // an old browser: everything stays on the reliable channel
}

/** ICE servers for every WebRTC link. Google's STUN works; PeerJS's free relay (TURN) servers hand
 * out no relay address any more (checked Nov 2026), so a phone on another network than the TV
 * (Ethernet vs Wi-Fi, a guest network, mobile data) has no way through. A working relay can be baked
 * into the build: CF_ICE_SERVERS='[{"urls":"turn:…","username":"…","credential":"…"}]' when running
 * tools/build-pages.js (a GitHub secret in the Pages workflow). @returns {RTCIceServer[]} */
function iceServers() {
  const extra = /** @type {any} */ (globalThis).CF_ICE_SERVERS;
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }, ...(Array.isArray(extra) ? extra : [])];
}

/** A phone knocking this long without a link is stuck (the phone itself gives up at 10 s). */
const STUCK_MS = 8000;
/** This TV tab has had a phone linked (kept over a reload). */
const LINKED_KEY = 'cf.linked';

/**
 * Notices phones that can't reach the TV: the broker introduced them but no direct link opened — almost
 * always Android phones that can't look up the TV's hidden (".local") address (host-entry.js offers help).
 * Every phone counts for itself: an iPhone getting in says nothing about the Android phone next to it.
 * A phone that slept or reloaded mid-attempt looks the same once (PeerJS fires no 'close' for a link that
 * never opened), so when phones have got in before, a phone is stuck only at its second failure in a row.
 * One that has been in since this page loaded can reach the TV: it is never reported.
 * @param {() => void} onStuck */
function stuckWatch(onStuck) {
  let reached = false;
  try { reached = sessionStorage.getItem(LINKED_KEY) === '1'; } catch (e) { /* storage blocked */ }
  /** @type {Map<string, Set<ReturnType<typeof setTimeout>>>} */
  const waiting = new Map();
  /** Failures in a row, by phone. @type {Map<string, number>} */
  const failed = new Map();
  /** @type {Set<string>} */
  const been = new Set();
  return {
    /** A phone asked for a link. @param {string} [id] the same for every attempt of one phone page */
    knock(id = '') {
      if (been.has(id)) return;
      const mine = waiting.get(id) || new Set();
      waiting.set(id, mine);
      const t = setTimeout(() => {
        mine.delete(t);
        const n = (failed.get(id) || 0) + 1;
        failed.set(id, n);
        if (n >= (reached ? 2 : 1)) onStuck();
      }, STUCK_MS);
      mine.add(t);
    },
    /** A phone's link opened. @param {string} [id] */
    linked(id = '') {
      (waiting.get(id) || new Set()).forEach((t) => clearTimeout(t));
      waiting.delete(id);
      failed.delete(id);
      been.add(id);
      if (reached) return;
      reached = true;
      try { sessionStorage.setItem(LINKED_KEY, '1'); } catch (e) { /* storage blocked */ }
    },
  };
}
/** This phone's name for the TV's stuck check: kept over a reload. Not the seat's device id — that is a
 * credential, and this one goes through the public broker. */
function knockId() {
  const fresh = Math.random().toString(36).slice(2) + Date.now().toString(36);
  try {
    const old = localStorage.getItem('cf.knock');
    if (old) return old;
    localStorage.setItem('cf.knock', fresh);
  } catch (e) { /* storage blocked: this page only */ }
  return fresh;
}
const sayStuck = () => { document.dispatchEvent(new CustomEvent('cf:phone-stuck')); };

/** Is the microphone (or camera: Chrome accepts either) permission there right now? ("Allow this time" runs out, and can be taken back.) */
async function lanAllowed() {
  for (const name of ['microphone', 'camera']) {
    try { if ((await navigator.permissions.query(/** @type {any} */ ({ name }))).state === 'granted') return true; } catch (e) { /* this browser doesn't know it */ }
  }
  return false;
}

/**
 * Chrome hides this computer's Wi-Fi address in WebRTC behind a random "<id>.local" name, which other
 * devices must look up on the network. iPhones and computers can; many Android phones can't, so they
 * find the TV at the broker but never reach it ("Found the TV, but can't reach it"), unless the router
 * loops traffic back (many don't). Chrome shows the real address once the page has microphone
 * permission (it is never used: the stream is stopped at once). Returns true if it is unlocked.
 * @param {boolean} [ask] show the permission prompt (only from a click); otherwise only if already allowed */
async function showLanAddress(ask = false) {
  try {
    const md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) return false;
    // Chrome only looks at the permission, not at a stream: once it is there, nothing needs opening.
    if (await lanAllowed()) return true;
    if (!ask) return false;
    for (const want of [{ audio: true }, { video: true }]) {
      try {
        const s = await md.getUserMedia(want);
        s.getTracks().forEach((t) => t.stop());
        return true;
      } catch (e) { if (!(e instanceof DOMException && e.name === 'NotFoundError')) return false; } // no microphone here: a camera will do
    }
    return false;
  } catch (e) { return false; }
}

/** PeerJS (WebRTC). @returns {Transport} */
function peerTransport() {
  const PeerCtor = /** @type {any} */ (window).Peer;
  /** @param {any} conn @returns {Wire} */
  const wrap = (conn) => {
    /** @type {((m: Msg) => void)[]} */
    const hear = [];
    const ch = chunker((/** @type {Msg | Piece} */ m) => { try { conn.send(m); } catch (e) { /* closing */ } });
    const send = (/** @type {Msg} */ m) => ch.send(m);
    const fast = conn.peerConnection ? fastChannel(conn.peerConnection, (m) => hear.forEach((f) => f(m))) : null;
    conn.on('data', (/** @type {any} */ m) => ch.receive(m, (whole) => hear.forEach((f) => f(whole))));
    return {
      send,
      // Not open (yet) or not supported: the reliable channel carries it instead.
      sendFast: (m) => { if (!fast || !fast.send(m)) send(m); },
      onMessage: (f) => { hear.push(f); },
      onClose: (f) => { conn.on('close', f); conn.on('error', f); },
      close: () => { if (fast) fast.close(); try { conn.close(); } catch (e) { /* closed */ } },
    };
  };
  /** The phone's one Peer (re-made only if the broker drops it for good). @type {any} */
  let mine = null;
  /** @type {string | null} */
  let phoneId = null;
  /** The broker didn't answer: its connection may be dead without saying so (a nap, another Wi-Fi).
   * The next attempt starts with a new Peer. @param {any} p */
  const drop = (p) => { if (mine === p) mine = null; try { p.destroy(); } catch (e) { /* gone */ } };
  /** Connection attempts waiting on the phone's Peer. @type {Set<(why: string) => void>} */
  const pending = new Set();
  return {
    listen(code, onConn, onError) {
      const phones = stuckWatch(sayStuck);
      const peer = new PeerCtor(PREFIX + code, { config: { iceServers: iceServers() } });
      peer.on('connection', (/** @type {any} */ conn) => {
        // The phone's own id (kept over a reload); a phone still on an older saved version: its Peer id.
        const m = conn.metadata;
        const phone = m && typeof m.phone === 'string' ? m.phone.slice(0, 40) : String(conn.peer);
        phones.knock(phone);
        // A link that never opens isn't closed by anyone (the phone gives up silently): Chrome allows ~500.
        const giveUp = setTimeout(() => { if (!conn.open) try { conn.close(); } catch (e) { /* gone */ } }, 20000);
        conn.on('open', () => { clearTimeout(giveUp); phones.linked(phone); onConn(heartbeat(wrap(conn), { revive: true }), () => linkType(conn.peerConnection)); });
      });
      peer.on('error', (/** @type {any} */ e) => onError(String(e && e.type || e)));
      // Broker blip: stay reachable — but back off. Offline, every reconnect fails at once and
      // fires 'disconnected' again: retrying straight away spun as fast as the failures came.
      let tries = 0;
      /** @type {ReturnType<typeof setTimeout> | null} */
      let again = null;
      peer.on('open', () => { tries = 0; });
      peer.on('disconnected', () => {
        if (again || peer.destroyed) return;
        const wait = Math.min(30000, 1000 * 2 ** Math.min(tries++, 5));
        again = setTimeout(() => { again = null; try { if (!peer.destroyed) peer.reconnect(); } catch (e) { /* destroyed */ } }, wait);
      });
      return () => { if (again) clearTimeout(again); peer.destroy(); };
    },
    connect(code, onOpen, onFail) {
      let settled = false;
      /** @param {string} why */
      const fail = (why) => { if (settled) return; settled = true; clearTimeout(deadline); pending.delete(fail); onFail(why); };
      if (mine && (mine.destroyed || mine.disconnected)) { try { mine.destroy(); } catch (e) { /* gone */ } mine = null; }
      if (!mine) {
        mine = new PeerCtor({ config: { iceServers: iceServers() } });
        mine.on('error', (/** @type {any} */ e) => {
          const type = e && e.type;
          if (type === 'peer-unavailable') { [...pending].forEach((f) => f('no-room')); return; }
          // Broker trouble (the phone slept, an internet blip): PeerJS keeps the direct links open on
          // purpose, so must we — destroying the Peer here closed the live game link to the TV too.
          // The next connect() starts over with a new Peer (it sees this one disconnected/destroyed).
          [...pending].forEach((f) => f(String(type || e)));
        });
      }
      pending.add(fail);
      // A deadline for the whole attempt: a broker that never opens (and never errors) must not
      // leave the phone "connecting" forever.
      const peer = mine;
      const deadline = setTimeout(() => { if (!settled && !peer.open) drop(peer); fail('timeout'); }, 15000);
      const go = () => {
        if (settled) return;
        // JSON is several times faster than PeerJS's default binary packing for our state objects.
        const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'json', metadata: { phone: phoneId || (phoneId = knockId()) } });
        // The broker knew the TV (no peer-unavailable) but no direct link opened in time: the phone
        // and the TV can't reach each other (different networks and no relay).
        const t = setTimeout(() => {
          const pc = conn.peerConnection;
          const answered = !!(pc && pc.remoteDescription); // the TV replied through the broker
          try { conn.close(); } catch (e) { /* closed */ }
          if (!answered && !settled) drop(peer);
          fail(answered ? 'no-path' : 'timeout');
        }, 10000);
        conn.on('open', () => {
          clearTimeout(t);
          if (settled) { conn.close(); return; }
          settled = true; clearTimeout(deadline); pending.delete(fail);
          onOpen(heartbeat(wrap(conn)));
        });
      };
      if (peer.open) go(); else peer.once('open', go);
    },
  };
}

/** Which way a WebRTC link actually goes: 'lan' (straight over the Wi-Fi), 'nat' (through the
 * router's public address) or 'relay' (through an internet TURN server — slow; happens when the
 * phone and TV can't see each other on the network). @param {RTCPeerConnection | undefined} pc
 * @returns {Promise<{ type: 'lan' | 'nat' | 'relay', rtt: number | null } | null>} */
async function linkType(pc) {
  if (!pc || !pc.getStats) return null;
  const stats = await pc.getStats();
  /** @type {any} */
  let pair = null;
  stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId); });
  if (!pair) stats.forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r; });
  if (!pair) return null;
  const types = [stats.get(pair.localCandidateId), stats.get(pair.remoteCandidateId)].map((c) => c && c.candidateType);
  const type = types.includes('relay') ? 'relay' : types.every((t) => t === 'host') ? 'lan' : 'nat';
  return { type, rtt: typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null };
}

/** BroadcastChannel between tabs of one browser. @returns {Transport} */
function localTransport() {
  return {
    listen(code, onConn) {
      const bc = new BroadcastChannel(PREFIX + code);
      /** @type {Map<string, { msg: ((m: Msg) => void)[], close: (() => void)[] }>} */
      const peers = new Map();
      bc.onmessage = (e) => {
        const { from, kind, data } = e.data || {};
        if (kind === 'hello') {
          const h = { msg: /** @type {((m: Msg) => void)[]} */ ([]), close: /** @type {(() => void)[]} */ ([]) };
          peers.set(from, h);
          bc.postMessage({ to: from, kind: 'welcome' });
          onConn(heartbeat({ send: (m) => bc.postMessage({ to: from, kind: 'msg', data: m }), onMessage: (f) => { h.msg.push(f); }, onClose: (f) => { h.close.push(f); }, close: () => { bc.postMessage({ to: from, kind: 'bye' }); h.close.forEach((f) => f()); peers.delete(from); } }, { revive: true }));
        } else if (kind === 'msg' && peers.has(from)) /** @type {any} */ (peers.get(from)).msg.forEach((/** @type {(m: Msg) => void} */ f) => f(data));
        else if (kind === 'bye' && peers.has(from)) { /** @type {any} */ (peers.get(from)).close.forEach((/** @type {() => void} */ f) => f()); peers.delete(from); }
      };
      return () => bc.close();
    },
    connect(code, onOpen, onFail) {
      const bc = new BroadcastChannel(PREFIX + code);
      const me = Math.random().toString(36).slice(2);
      /** @type {((m: Msg) => void)[]} */ const msg = [];
      /** @type {(() => void)[]} */ const close = [];
      let open = false;
      const t = setTimeout(() => { if (!open) { bc.close(); close.forEach((f) => f()); onFail('no-room'); } }, 1500);
      bc.onmessage = (e) => {
        const { to, kind, data } = e.data || {};
        if (to !== me) return;
        if (kind === 'welcome' && !open) {
          open = true; clearTimeout(t);
          onOpen(heartbeat({ send: (m) => bc.postMessage({ from: me, kind: 'msg', data: m }), onMessage: (f) => { msg.push(f); }, onClose: (f) => { close.push(f); }, close: () => { bc.postMessage({ from: me, kind: 'bye' }); bc.close(); close.forEach((f) => f()); } }));
        } else if (kind === 'msg') msg.forEach((f) => f(data));
        else if (kind === 'bye') close.forEach((f) => f());
      };
      const bye = () => { try { bc.postMessage({ from: me, kind: 'bye' }); } catch (e) { /* closed */ } };
      addEventListener('pagehide', bye, { once: true });
      close.push(() => removeEventListener('pagehide', bye));
      bc.postMessage({ from: me, kind: 'hello' });
    },
  };
}

/** Real WebRTC between tabs of one browser, with the offer/answer passed over a BroadcastChannel
 * instead of the PeerJS broker: the same data channels (and fast channel) the website version uses,
 * with no internet needed — for timing the browser-to-browser path in tests (`?net=rtc-local`, todo 4.1).
 * @returns {Transport} */
function rtcLocalTransport() {
  /** @param {RTCDataChannel} ch @param {RTCPeerConnection} pc @returns {Wire} */
  const wrap = (ch, pc) => {
    /** @type {((m: Msg) => void)[]} */ const hear = [];
    /** @type {(() => void)[]} */ const closed = [];
    // Same pieces as over PeerJS, so the browser tests carry big messages the way phones do.
    const big = chunker((m) => { if (ch.readyState === 'open') ch.send(JSON.stringify(m)); });
    ch.onmessage = (e) => { let m; try { m = JSON.parse(String(e.data)); } catch (x) { return; } big.receive(m, (whole) => hear.forEach((f) => f(whole))); };
    ch.onclose = () => closed.forEach((f) => f());
    const fast = fastChannel(pc, (m) => hear.forEach((f) => f(m)));
    const send = (/** @type {Msg} */ m) => big.send(m);
    return {
      send,
      sendFast: (m) => { if (!fast || !fast.send(m)) send(m); },
      onMessage: (f) => { hear.push(f); },
      onClose: (f) => { closed.push(f); },
      close: () => { if (fast) fast.close(); try { ch.close(); pc.close(); } catch (e) { /* closed */ } },
    };
  };
  /** No trickle ICE: wait until this side has gathered its candidates, so the one description sent
   * carries them all (trickled ones could arrive before the offer/answer and be lost).
   * @param {RTCPeerConnection} pc @returns {Promise<RTCSessionDescription | null>} */
  const gathered = (pc) => new Promise((res) => {
    if (pc.iceGatheringState === 'complete') return res(pc.localDescription);
    const t = setTimeout(() => res(pc.localDescription), 2000);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(pc.localDescription); } });
  });
  /** This page, over all its attempts (PeerJS: the phone's Peer id). */
  const phone = Math.random().toString(36).slice(2);
  return {
    listen(code, onConn) {
      const phones = stuckWatch(sayStuck);
      const bc = new BroadcastChannel(PREFIX + 'rtc-' + code);
      /** @type {Map<string, RTCPeerConnection>} */ const pcs = new Map();
      bc.onmessage = async (e) => {
        const { from, to, kind, data, phone } = e.data || {};
        if (to !== 'tv') return;
        if (kind === 'offer') {
          const pc = new RTCPeerConnection();
          pcs.set(from, pc);
          phones.knock(phone);
          pc.ondatachannel = (ev) => {
            if (ev.channel.label !== 'main') return;
            const ch = ev.channel;
            ch.onopen = () => { phones.linked(phone); onConn(heartbeat(wrap(ch, pc), { revive: true }), () => linkType(pc)); };
          };
          await pc.setRemoteDescription(data);
          await pc.setLocalDescription(await pc.createAnswer());
          const answer = await gathered(pc);
          bc.postMessage({ from: 'tv', to: from, kind: 'answer', data: answer && { type: answer.type, sdp: answer.sdp } });
        }
      };
      return () => { bc.close(); pcs.forEach((pc) => pc.close()); };
    },
    connect(code, onOpen, onFail) {
      const bc = new BroadcastChannel(PREFIX + 'rtc-' + code);
      const me = Math.random().toString(36).slice(2);
      const pc = new RTCPeerConnection();
      const ch = pc.createDataChannel('main', { ordered: true });
      let open = false, answered = false;
      const t = setTimeout(() => { if (!open) { bc.close(); pc.close(); onFail(answered ? 'no-path' : 'no-room'); } }, 5000);
      ch.onopen = () => { open = true; clearTimeout(t); bc.close(); onOpen(heartbeat(wrap(ch, pc))); };
      bc.onmessage = (e) => {
        const { to, kind, data } = e.data || {};
        if (to !== me) return;
        if (kind === 'answer' && data) { answered = true; void pc.setRemoteDescription(data).catch(() => {}); }
      };
      void pc.createOffer().then((o) => pc.setLocalDescription(o)).then(() => gathered(pc))
        .then((d) => bc.postMessage({ from: me, to: 'tv', kind: 'offer', phone, data: d && { type: d.type, sdp: d.sdp } }));
    },
  };
}

/** `?net=local` (remembered for this tab) picks the tab-to-tab transport; otherwise PeerJS. */
function pickTransport() {
  let local = false;
  try {
    const q = new URLSearchParams(location.search).get('net');
    if (q) sessionStorage.setItem('cf.net', q);
    const net = q || sessionStorage.getItem('cf.net');
    if (net === 'rtc-local') return rtcLocalTransport();
    local = net === 'local';
  } catch (e) { /* storage blocked: PeerJS */ }
  return local || !(/** @type {any} */ (window).Peer) ? localTransport() : peerTransport();
}

/** Event names only the TV page's own sockets fire (never a phone's message). */
const PEER_RESERVED = new Set(['connect', 'disconnect', 'connect_error', 'disconnecting', 'net:resync']);
/** The TV's socket for one phone: anyone on the internet can reach a room code (the public broker
 * introduces them), so what a phone sends is filtered — no TV commands (host:*), and none of the
 * socket's own event names (a phone sending "disconnect" reached the TV's listeners as if its link
 * had dropped). @param {Sock} s */
function guardPeer(s) {
  const hear = s.receive.bind(s);
  s.receive = (/** @type {any} */ m) => {
    if (m && m.t === 'e' && (typeof m.ev !== 'string' || m.ev.startsWith('host:') || PEER_RESERVED.has(m.ev))) return;
    hear(m);
  };
  return s;
}

module.exports = { Sock, pairWires, pickTransport, heartbeat, fastChannel, chunker, peerTransport, stuckWatch, guardPeer, CHUNK, iceServers, showLanAddress, lanAllowed, PREFIX, BEAT_MS, DEAD_MS, REVIVE_MS };

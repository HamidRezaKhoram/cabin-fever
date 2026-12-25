/*
 * Shared plumbing for Rumpus game modules: timers (scaled by host settings),
 * skip support, standings, content-pack loading. AGPLv3 — see LICENSE.
 */
'use strict';

const house = require('./house');
const answers = require('../public/answer-text.js');

const fs = require('fs');
const path = require('path');
const flow = require('./flow');
const { makeRng, newSeed } = require('./rng');
const { roundsFor, timerScaleFor } = require('./play-options');

/** A phone gone this long no longer holds the room up (its seat is kept much longer: core/rooms.js). */
const AWAY_MS = parseInt(process.env.RUMPUS_AWAY_MS || '20000', 10);

const CONTENT_DIR = process.env.RUMPUS_CONTENT_DIR || path.join(__dirname, '..', 'content');

// Merge a built-in list with an optional content/<name>.json array, so people
// can add their own prompts without rebuilding the image (mount ./content).
/** @template T @param {string} name @param {T[]} builtin @returns {T[]} */
function loadContent(name, builtin) {
  const file = path.join(CONTENT_DIR, `${name}.json`);
  try {
    const extra = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(extra) && extra.length) {
      const mode = process.env.RUMPUS_CONTENT_MODE === 'replace' ? 'replace' : 'append';
      return mode === 'replace' ? extra : builtin.concat(extra);
    }
  } catch (err) {
    const e = /** @type {NodeJS.ErrnoException} */ (err);
    if (e.code !== 'ENOENT') console.warn(`[content] could not load ${file}: ${e.message}`);
  }
  return builtin;
}

/** Run a timer's work; a bug in one game is logged instead of crashing the server (a throw in a
 * timer is an uncaught exception). With a game, its `onGlitch` hook is told too, so the TV can say
 * "something went wrong — press Skip" instead of sitting silently.
 * @param {() => void} fn @param {string} what
 * @param {{ onGlitch?: ((what: string, e: unknown) => void) | null, timerFn?: (() => void) | null, endsAt?: number | null }} [game]
 * @param {boolean} [retry] a phase timer: on a throw, leave it pending so Skip can retry it */
function guarded(fn, what, game, retry = false) {
  try { fn(); } catch (e) {
    console.error(`[game] ${what} failed:`, e);
    // A phase timer threw before setting the next one: keep it as the pending timer, so the TV's
    // Skip (and the phones' vote) can try it again instead of the screen sitting there for good.
    if (retry && game && !game.timerFn) { game.timerFn = fn; game.endsAt = Date.now(); }
    if (game && game.onGlitch) { try { game.onGlitch(what, e); } catch (e2) { /* never throw from here */ } }
  }
}

/** Player text: trimmed, single-spaced, capped, house-rule banned words masked. */
/** @param {unknown} v @param {number} [max] */
function cleanText(v, max = 120) {
  return typeof v === 'string' ? house.mask(v.trim().replace(/\s+/g, ' ').slice(0, max)) : '';
}

/** A written answer, as every screen shows it: lower case, letters, numbers and single spaces only
 * (public/answer-text.js, the same rules as the phone's answer box), capped, banned words masked.
 * '' = nothing in it: refuse it. @param {unknown} v @param {number} [max] */
function answerText(v, max = 120) {
  return typeof v === 'string' ? house.mask(answers.normalize(v.slice(0, 1000), max)) : '';
}

/** @implements {GameLike} */
class BaseGame {
  /** @param {Room} room @param {() => void} push */
  constructor(room, push) {
    /** @type {number} */ this.totalRounds = 0;
    /** @type {boolean | undefined} game has no rounds of its own → always ×1 */ this.doubleFinal = undefined;
    /** @type {number} */ this.skipSeq = 0;
    /** @type {number} when the question was last replaced (see madeBeforeSkip) */ this.skippedAt = 0;
    this.room = room;
    this.push = push;
    /** @type {Partial<RoomSettings>} */
    this.settings = room.settings || {};
    this.phase = 'starting';
    this.round = 0;
    this.timer = null;
    this.timerFn = null;
    this.endsAt = null;
    this.destroyed = false;
    /** @type {((what: string, e: unknown) => void) | null} set by the room: a game error reached the TV */ this.onGlitch = null;
    /** Every random choice in this game comes from here (seeded, replayable: see games/rng.js). */
    this.seed = newSeed();
    this.rng = makeRng(this.seed);
  }

  /** @param {number} def */
  rounds(def) {
    return roundsFor(this.gameId(), this.settings, def);
  }

  /** This game's id (its meta). */
  gameId() {
    const m = /** @type {any} */ (this.constructor).meta;
    return m ? String(m.id) : '';
  }

  /** The answer-timer speed for this game: its own choice, else the room's (1 for real-time games). */
  timerScale() {
    return timerScaleFor(this.gameId(), this.settings);
  }

  destroy() {
    this.destroyed = true;
    this.clearTimer();
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.timerFn = null;
    this.endsAt = null;
  }

  // Phase timers scale with the host's "timer speed"; reveal/results pauses
  // pass scale=false so they stay snappy.
  /** @param {number} ms @param {() => void} fn @param {boolean} [scale] */
  setTimer(ms, fn, scale = true) {
    this.clearTimer();
    const id = /** @type {any} */ (this.constructor).meta ? /** @type {any} */ (this.constructor).meta.id : '';
    const real = Math.round(scale ? ms * this.timerScale() * house.timerFor(id) : ms);
    this.endsAt = Date.now() + real;
    this.timerFn = fn;
    /** whether the pending timer was scaled (flow.hurry keeps it that way) */
    this.timerScaled = scale;
    // Small grace so phones that auto-submit at 0s still make it in.
    this.timer = setTimeout(() => {
      if (this.destroyed) return;
      this.timer = null;
      this.timerFn = null;
      guarded(fn, `${id} timer`, this, true);
    }, real + (scale ? 1200 : 0));
  }

  // Host pressed "skip": fire the pending timer right now.
  skip() {
    if (!this.timerFn || this.destroyed) return;
    const fn = this.timerFn;
    this.clearTimer();
    // Like the timer itself: a phase that throws stays pending, so the next Skip can retry it
    // (unguarded, the room was left with no timer and no Skip button).
    const id = /** @type {any} */ (this.constructor).meta ? /** @type {any} */ (this.constructor).meta.id : '';
    guarded(fn, `${id} skip`, this, true);
  }

  /** @param {string} id */
  player(id) {
    return this.room.players.get(id);
  }

  /** @param {string} id */
  nick(id) {
    const p = this.room.players.get(id);
    return p ? p.nickname : '(left)';
  }

  // Escalating stakes: first half ×1, second half ×2, final question ×3.
  // Games without rounds of their own (doubleFinal = false) always score ×1.
  mult() {
    return this.doubleFinal === false ? 1 : flow.stage(this.round, this.totalRounds);
  }

  // Majority voted to skip: replay this round with fresh content.
  skipQuestion() {
    if (!(this.skippablePhases || []).includes(this.phase)) return;
    this.skipSeq = (this.skipSeq || 0) + 1;
    this.skippedAt = Date.now();
    this.clearTimer();
    this.round -= 1;
    this.nextRound();
  }

  /** Was this written answer sent for the question that was just skipped? It was on its way when the vote
   * passed (or the phone hadn't drawn the new question yet: nobody types an answer in 0.4 s), and it must
   * not count on the new question. Buttons can say which question they are for (`q`); a form can't.
   * (Only the last 3 s before the skip: a phone whose clock is far off isn't locked out.)
   * @param {{ at: number | null }} [meta] when the phone sent it (synced clock) */
  madeBeforeSkip(meta) {
    const at = meta && typeof meta.at === 'number' ? meta.at : 0;
    return !!at && at > this.skippedAt - 3000 && at < this.skippedAt + 400;
  }

  // Returns the points actually awarded (after the final-round multiplier).
  /** @param {string} id @param {number} pts */
  award(id, pts) {
    if (this.phase === 'gameover') return 0; // a late timer (a Loon Call bar) mustn't move the final scores
    const p = this.room.players.get(id);
    const real = pts * this.mult();
    if (p) p.score += real;
    return real;
  }

  spicy() {
    return this.settings.spicy !== false;
  }

  playerIds() {
    return [...this.room.players.keys()];
  }

  /** Who may be singled out (voted the answer, sent a note): everyone but the 🙈 "leave me out"
   * players — unless that leaves fewer than two, then everyone (the game must stay playable). */
  targetIds() {
    const ok = this.playerIds().filter((id) => !(this.room.players.get(id) || {}).shy);
    return ok.length >= 2 ? ok : this.playerIds();
  }
  /** @param {string} id */
  targetable(id) {
    return this.targetIds().includes(id);
  }

  /** Who the room waits for: everyone but phones gone for AWAY_MS or more (their seat, and their answer
   * if they are back in time, still count). Everybody away: everyone, so the clock runs as usual. */
  waitingIds() {
    const all = [...this.room.players.values()];
    const here = all.filter((p) => p.connected !== false || !p.awayAt || Date.now() - p.awayAt < AWAY_MS);
    return (here.some((p) => p.connected !== false) ? here : all).map((p) => p.id);
  }

  // True once every *currently present* player has an entry in `set` (a Map/Set
  // keyed by playerId), optionally excluding some ids.
  /** @param {{ has(id: string): boolean }} set @param {string[]} [exclude] */
  allIn(set, exclude = []) {
    const ex = new Set(exclude);
    return this.waitingIds().every((id) => ex.has(id) || set.has(id));
  }

  /** Final order. Ties share the better placing (900, 900, 100 → 1st, 1st, 3rd), like night points. */
  standings() {
    const rows = [...this.room.players.values()]
      .map((p) => ({ nickname: p.nickname, score: p.score, place: 0 }))
      .sort((a, b) => b.score - a.score);
    rows.forEach((r, i) => { r.place = i > 0 && r.score === rows[i - 1].score ? rows[i - 1].place : i + 1; });
    return rows;
  }

  gameOver() {
    if (this.phase === 'gameover') return; // (again would cancel the lineup's timer to the next game)
    this.phase = 'gameover';
    this.clearTimer();
    this.push();
  }

  base() {
    return {
      gameId: /** @type {any} */ (this.constructor).meta.id,
      round: this.round,
      totalRounds: this.totalRounds,
      endsAt: this.endsAt,
      doublePoints: this.mult() > 1,
      multiplier: this.mult(),
      stage: this.doubleFinal === false ? 0 : flow.stage(this.round, this.totalRounds),
      skipSeq: this.skipSeq || 0,
    };
  }

  /** Real-time games stream compact frames to the TV only (set by the server). @param {Record<string, any>} data */
  frame(data) {}

  // ---- implemented by each game -------------------------------------------
  /** @returns {string[]} phases where a majority may vote to skip the question */
  get skippablePhases() { return []; }
  start() {}
  nextRound() {}
  /** @param {string} id @param {Record<string, any>} payload @param {{ at: number | null }} [meta] when the phone sent it (synced clock) @returns {void | boolean} `false` = turned down */ handleSubmit(id, payload, meta) {}  
  /** @param {string} id */ onPlayerLeft(id) {}  
  /** @returns {Record<string, any>} */ hostView() { return {}; }
  /** @param {string} id @returns {{ gameState?: Record<string, any>, you?: Record<string, any> }} */ playerOnly(id) { return {}; }  
  hostGameState() {
    if (this.phase === 'gameover') return { ...this.base(), standings: this.standings() };
    return { ...this.base(), ...this.hostView() };
  }

  /** @param {string} id */
  playerView(id) {
    if (this.phase === 'gameover') {
      return { gameState: { ...this.base(), standings: this.standings() }, you: {} };
    }
    const v = this.playerOnly(id) || {};
    return { gameState: { ...this.base(), ...(v.gameState || {}) }, you: v.you || {} };
  }
}

module.exports = { BaseGame, AWAY_MS, loadContent, cleanText, answerText, guarded };

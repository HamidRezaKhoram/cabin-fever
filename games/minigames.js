/*
 * "Cottage Olympics" — a series of short real-time phone challenges.
 * Team mode (Red vs Blue) when teams are on, otherwise every player for themselves.
 * The server is the referee: tap rates are capped, times are measured on the server clock (it's a
 * local network, so latency is a few ms), and every random thing (which minis, how long to hold,
 * where the mosquitoes are) comes from the game's seed, always between set bounds (games/rng.js).
 * AGPLv3 — see LICENSE.
 */
'use strict';

const { BaseGame } = require('./base');

const env = (/** @type {string} */ k, /** @type {number} */ d) => parseInt(process.env[k] || String(d), 10);
const INTRO_MS = env('RUMPUS_MG_INTRO_MS', 3500);
// How-to slides (room setting `tutorial`): three per event, instead of the short intro. The game's first event, slides
// or not, waits for the title card (4 s, public/host.js showIntro) to leave. Both follow INTRO_MS, so fast tests stay fast.
const SLIDE_MS = env('RUMPUS_MG_SLIDE_MS', Math.round(INTRO_MS * 0.8));
const CARD_WAIT_MS = Math.round(INTRO_MS * 1.15);
// Playtest: 6 s result screens were the main dead air between minis.
const RESULT_MS = env('RUMPUS_MG_RESULT_MS', 4500);
const TUG_MS = env('RUMPUS_MG_TUG_MS', 15000);
const DRAW_WAIT_MIN = env('RUMPUS_MG_DRAW_MIN', 2000);
const DRAW_WAIT_MAX = env('RUMPUS_MG_DRAW_MAX', 5000);
const DRAW_WINDOW_MS = env('RUMPUS_MG_DRAW_WINDOW', 4000);
const FLY_SHOW_MS = env('RUMPUS_MG_FLY_SHOW_MS', 5000);
const FLY_GUESS_MS = env('RUMPUS_MG_FLY_GUESS_MS', 10000);
const ROAST_MS = env('RUMPUS_MG_ROAST_MS', 12000);
const PLAY_MS = env('RUMPUS_MG_PLAY_MS', 12000);      // most of the new minis
const SHOW_MS = env('RUMPUS_MG_SHOW_MS', 800);        // one step of the campfire sequence (the spark shows 0.6 s, then a gap, so repeats stand apart)
// Tap caps (anti-cheat, not a speed limit): the fastest people manage ~12–16 taps/s on one button and
// more with two thumbs on two. The old 15/s (and 10/s strokes) cut the best player's score down to
// the cap — "the top tapper didn't get their score".
const MAX_TAPS_PER_SEC = 25;
const MAX_STROKES_PER_SEC = 20;
const TAP_BURST = 10;
/** After the clock runs out, taps already on their way (phones send every 100 ms) still count. */
const TAP_GRACE_MS = env('RUMPUS_MG_TAP_GRACE_MS', 400);
// Anti-cheat on results the phone reports (a time, a %, a count): what a real round could have produced.
/** The most of a tap's trip from the phone a reaction time is credited (see handleSubmit). */
const MAX_LAG_MS = 150;
const CLOCK_SLACK_MS = 300; // network + clock-sync wiggle
const THROW_GAP_MS = 250;   // Skip Stones: one throw at a time
const MAX_LOGS_PER_SEC = 4; // Woodpile Stack: a log has to slide over before it can drop

const TRACK_GUESS_MS = env('RUMPUS_MG_TRACK_GUESS_MS', 10000);

/** @typedef {'tug'|'quickdraw'|'fireflies'|'roast'|'skip'|'spot'|'swat'|'balance'|'paddle'|'simon'|'stack'|'track'|'angle'|'split'} MiniId */
/** @type {Record<MiniId, { name: string, rule: string, better: 'low' | 'high' }>} */
const MINIS = {
  tug: { name: 'Tug of Lake', rule: 'TAP AS FAST AS YOU CAN!', better: 'high' },
  quickdraw: { name: 'Quick Draw', rule: 'Wait for GO… then tap first. Too early = SPLASH!', better: 'low' },
  fireflies: { name: 'Firefly Count', rule: 'Count the fireflies on the TV before they fly off. Some barely glow! Closest guess wins.', better: 'low' },
  roast: { name: 'Marshmallow Roast', rule: 'Hold to roast, let go at the target time — no clock to help you. Too long = burnt!', better: 'low' },
  skip: { name: 'Skip Stones', rule: 'Three throws: tap when the swinging arrow is in the green. Most skips wins.', better: 'high' },
  spot: { name: 'Loon Spotting', rule: 'One loon is hiding among the ducks on the TV. Tap its spot on your phone — first right answer wins!', better: 'low' },
  swat: { name: 'Mosquito Swat', rule: 'Mosquitoes land on your phone. Swat as many as you can!', better: 'high' },
  balance: { name: 'Dock Balance', rule: 'Keep your finger inside the drifting ring. Longest inside wins.', better: 'high' },
  paddle: { name: 'Canoe Sprint', rule: 'Paddle LEFT, RIGHT, LEFT, RIGHT… only alternating strokes count!', better: 'high' },
  simon: { name: 'Campfire Sequence', rule: 'Watch the 4 sparks on the TV, then repeat the colours on your phone. Right and fast wins.', better: 'low' },
  stack: { name: 'Woodpile Stack', rule: 'Tap to drop the sliding log on the pile. Miss the edge and it gets smaller. Tallest pile wins!', better: 'high' },
  track: { name: 'Track the Ball', rule: 'Watch the ball fly on the TV until it vanishes into the fog. Tap where it will land. Closest wins.', better: 'low' },
  angle: { name: 'Angle Match', rule: 'Swing the arm on your phone to make the angle shown. No protractor! Closest wins.', better: 'low' },
  split: { name: 'Split the Rope', rule: 'The rope runs from 1 to 1000. Cut it at the number shown. Closest cut wins.', better: 'low' },
};
/** The "closest wins" minis: a guess per player against a hidden answer. */
const AIMED = ['fireflies', 'track', 'angle', 'split'];
/** Track the Ball: where the ball is at t (0 = thrown, 1 = landed), in % of the field (y up). @param {{ x0: number, land: number, apex: number }} p @param {number} t */
function ballAt(p, t) { return { x: p.x0 + (p.land - p.x0) * t, y: p.apex * 4 * t * (1 - t) }; }
/** Angle Match: the angle between the two arms (0–180°), from the moving arm's direction. @param {number} base @param {number} arm */
function between(base, arm) { const d = Math.abs((((arm - base) % 360) + 360) % 360); return d > 180 ? 360 - d : d; }
const ORDER = /** @type {MiniId[]} */ ((process.env.RUMPUS_MG_ORDER || '').split(',').filter((x) => x in MINIS));
const SPOT_CELLS = 12;
const COLOURS = 4;
const SEQ_LEN = 4; // sparks to remember in Campfire Sequence (5–7 was too hard at the cottage)

/** Skip Stones: where the arrow is (0–1) at a time, swinging back and forth. @param {number} t ms since start @param {number} period */
function swing(t, period) {
  const x = ((t % period) + period) % period / period;
  return x < 0.5 ? x * 2 : 2 - x * 2;
}
/** Skips for a throw that landed at `v` with the green zone centred on `sweet`. @param {number} v @param {number} sweet */
function skipsFor(v, sweet) {
  return Math.max(0, Math.round(8 - Math.abs(v - sweet) / 0.035));
}

class MinigamesGame extends BaseGame {
  /** @param {Room} room @param {() => void} push */
  constructor(room, push) {
    super(room, push);
    this.totalRounds = this.rounds(9);
    this.realtime = true; // phones vote to end a round (games/flow.js), not to hurry answers
    /** @type {MiniId[]} */
    this.queue = [];
    /** @type {MiniId | null} */
    this.mini = null;
    this.sub = '';
    /** @type {Map<string, number>} taps (tug) / strokes (paddle) */
    this.taps = new Map();
    /** @type {Map<string, number>} reaction ms (quickdraw, spot, simon) */
    this.reactions = new Map();
    /** @type {Set<string>} too early / wrong answer */
    this.early = new Set();
    /** @type {Map<string, number>} number guesses / hold ms / skips / swats / balance % / stack height */
    this.entries = new Map();
    /** @type {Map<string, number>} Dock Balance / Woodpile Stack so far (phones report as they go), used
     * if the round is ended early — the final result only comes at the end */
    this.partial = new Map();
    /** @type {Map<string, number>} throws used (skip) */
    this.throws = new Map();
    /** @type {Map<string, number>} when each player's last throw was (skip) */
    this.throwAt = new Map();
    /** @type {Map<string, { tokens: number, at: number }>} taps/strokes each player may still send (tug, paddle) */
    this.bucket = new Map();
    /** @type {Map<string, string>} the side of each player's last stroke (paddle) */
    this.lastSide = new Map();
    /** @type {Map<string, Set<number>>} mosquitoes swatted */
    this.swatted = new Map();
    /** @type {Map<string, number>} skips of each player's latest throw (shown on their phone) */
    this.lastThrow = new Map();
    this.goAt = 0;
    this.playStart = 0;
    /** The how-to slides: when the first one starts and how long each stays. @type {{ at: number, ms: number } | null} */
    this.how = null;
    /** @type {{x:number,y:number,d:number}[]} */
    this.flies = [];
    /** Per-mini random parameters (seeded, bounded), sent to phones that need them. @type {Record<string, any>} */
    this.params = {};
    this.result = null;
    /** @type {NodeJS.Timeout | null} */
    this.pushTimer = null;
  }

  teamsOn() { return !!(this.room.settings && this.room.settings.teams); }
  /** @param {string} id */
  teamOf(id) { const p = this.room.players.get(id); return p && p.team; }

  start() { this.nextRound(); }

  nextMini() {
    if (ORDER.length) return ORDER[(this.round - 1) % ORDER.length];
    if (!this.queue.length) this.queue = this.rng.shuffle(/** @type {MiniId[]} */ (Object.keys(MINIS)));
    if (this.queue[0] === this.mini && this.queue.length > 1) this.queue.push(/** @type {MiniId} */ (this.queue.shift()));
    return /** @type {MiniId} */ (this.queue.shift());
  }

  nextRound() {
    if (this.round >= this.totalRounds) return this.gameOver();
    this.round += 1;
    this.mini = this.nextMini();
    this.taps = new Map(); this.reactions = new Map(); this.early = new Set(); this.entries = new Map(); this.partial = new Map();
    this.throws = new Map(); this.swatted = new Map(); this.lastThrow = new Map(); this.throwAt = new Map();
    this.bucket = new Map(); this.lastSide = new Map();
    this.result = null; this.sub = ''; this.params = this.makeParams(this.mini);
    this.phase = 'mg-intro';
    const wait = this.round === 1 ? CARD_WAIT_MS : 0;
    this.how = this.room.settings && this.room.settings.tutorial !== false ? { at: Date.now() + wait, ms: SLIDE_MS } : null;
    this.setTimer(wait + (this.how ? SLIDE_MS * 3 : INTRO_MS), () => this.play(), false);
    this.push();
  }

  /** The random parts of a mini, all within bounds. @param {MiniId} mini */
  makeParams(mini) {
    const r = this.rng;
    switch (mini) {
      case 'roast': {
        const target = Math.round(r.range(2000, 6000) / 100) * 100; // 2.0–6.0 s
        return { target, burn: target + Math.round(target * 0.2) };
      }
      case 'skip': return { period: r.int(1100, 1700), sweet: Math.round(r.range(0.25, 0.75) * 100) / 100, zone: 0.1 };
      case 'spot': return { loon: r.int(0, SPOT_CELLS - 1), cells: SPOT_CELLS, ducks: Array.from({ length: SPOT_CELLS }, () => r.int(0, 2)) };
      case 'swat': {
        const n = r.int(14, 20);
        return { bugs: Array.from({ length: n }, (_, i) => ({ at: Math.round((i * (PLAY_MS - 1800)) / n + r.range(0, 500)), x: r.int(8, 88), y: r.int(10, 86), life: r.int(700, 1100) })) };
      }
      case 'balance': return { ax: r.range(0.6, 1.1), ay: r.range(0.8, 1.4), px: r.range(0, 6.28), py: r.range(0, 6.28), radius: r.range(0.16, 0.2) };
      case 'simon': return { seq: Array.from({ length: SEQ_LEN }, () => r.int(0, COLOURS - 1)) };
      case 'stack': return { speed: Math.round(r.range(0.9, 1.3) * 100) / 100, speedUp: 1.08 };
      case 'tug': return { ms: r.int(Math.round(TUG_MS * 0.75), TUG_MS) };
      case 'paddle': return { ms: r.int(Math.round(PLAY_MS * 0.7), PLAY_MS) };
      case 'fireflies': {
        // Harder and less predictable (playtest: "too easy"): 18–64 of them, 3–5 s to count, some in
        // clumps, three sizes and three glows — the faint ones are easy to miss.
        const n = r.int(18, 64);
        /** @type {Set<string>} */
        const taken = new Set(); // never two on the same spot: one would count but nobody could see it
        const clumps = Array.from({ length: r.int(1, 3) }, () => ({ x: r.int(15, 85), y: r.int(15, 80) }));
        const flies = Array.from({ length: n }, () => {
          const c = r.next() < 0.5 ? clumps[r.int(0, clumps.length - 1)] : null;
          let x = 0, y = 0;
          do {
            x = Math.max(2, Math.min(97, c ? c.x + r.int(-9, 9) : r.int(4, 95)));
            y = Math.max(3, Math.min(94, c ? c.y + r.int(-9, 9) : r.int(6, 91)));
          } while (taken.has(`${x},${y}`));
          taken.add(`${x},${y}`);
          return { x, y, d: r.int(0, 9), s: r.int(0, 2), b: r.int(0, 2) };
        });
        return { flies, showMs: r.int(Math.round(FLY_SHOW_MS * 0.6), FLY_SHOW_MS) };
      }
      case 'track': {
        // Thrown from the left; it vanishes into the fog while still climbing (before the top of its
        // arc), so the landing has to be worked out from the curve so far.
        const land = Math.round(r.range(38, 96) * 10) / 10;
        return { x0: Math.round(r.range(3, 10) * 10) / 10, land, apex: Math.round(r.range(35, 85)), flight: r.int(2600, 3800), seen: Math.round(r.range(0.3, 0.45) * 100) / 100 };
      }
      case 'angle': return { target: r.int(10, 170), base: r.int(0, 359) };
      case 'split': return { target: r.int(1, 1000), flip: r.int(0, 1) === 1 };
      default: return {};
    }
  }

  play() {
    this.phase = 'mg-play';
    this.playStart = Date.now();
    const done = () => this.finish();
    const p = this.params;
    switch (this.mini) {
      case 'tug': this.sub = 'go'; this.setTimer(p.ms, () => this.lastTaps(), false); break;
      case 'quickdraw': {
        this.sub = 'wait';
        const wait = this.rng.int(DRAW_WAIT_MIN, Math.max(DRAW_WAIT_MIN, DRAW_WAIT_MAX));
        this.setTimer(wait, () => { this.sub = 'go'; this.goAt = Date.now(); this.setTimer(DRAW_WINDOW_MS, done, false); this.push(); }, false);
        break;
      }
      case 'fireflies': {
        this.sub = 'show';
        this.flies = p.flies;
        this.setTimer(p.showMs, () => { this.sub = 'guess'; this.setTimer(FLY_GUESS_MS, done, false); this.push(); }, false);
        break;
      }
      case 'track': {
        this.sub = 'show';
        this.setTimer(Math.round(p.flight * p.seen) + 900, () => { this.sub = 'guess'; this.setTimer(TRACK_GUESS_MS, done, false); this.push(); }, false);
        break;
      }
      case 'spot': this.sub = 'go'; this.goAt = Date.now(); this.setTimer(PLAY_MS, done, false); break;
      case 'simon': {
        // The TV shows the sequence, then phones repeat it.
        this.sub = 'show';
        this.setTimer(SHOW_MS * (p.seq.length + 1), () => { this.sub = 'go'; this.goAt = Date.now(); this.setTimer(PLAY_MS, done, false); this.push(); }, false);
        break;
      }
      case 'roast': this.sub = 'go'; this.setTimer(ROAST_MS, done, false); break;
      case 'paddle': this.sub = 'go'; this.setTimer(p.ms, () => this.lastTaps(), false); break;
      case 'stack': this.sub = 'go'; this.setTimer(PLAY_MS + 8000, done, false); break;
      default: this.sub = 'go'; this.setTimer(PLAY_MS, done, false);
    }
    this.push();
  }

  /** Tug / Canoe: time's up on the phones (they stop counting at the same synced moment); the last
   * batches still in the air count for a moment more, then the round ends. */
  lastTaps() {
    if (this.phase !== 'mg-play') return;
    this.sub = 'closing';
    this.setTimer(TAP_GRACE_MS, () => this.finish(), false);
  }

  // Throttled push (10/s) for rapid tap updates.
  pushSoon() {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => { this.pushTimer = null; if (!this.destroyed) this.push(); }, 100);
  }

  /** Everyone has a final result (or is out): end early. */
  maybeDone() {
    if (this.waitingIds().every((p) => this.entries.has(p) || this.reactions.has(p) || this.early.has(p))) { this.finish(); return true; }
    return false;
  }

  /** @param {string} id @param {Record<string, any>} payload */
  /** @param {string} id @param {Record<string, any>} payload @param {{ at: number | null }} [meta] */
  handleSubmit(id, payload, meta) {
    if (this.phase !== 'mg-play') return;
    const now = Date.now();
    const p = this.params;
    // A reaction time, less the trip from the phone (its send time on the synced clock), up to
    // MAX_LAG_MS: timed on arrival alone, a phone on the internet relay or weak Wi-Fi lost its
    // 100–300 ms round trip — the whole margin in Quick Draw. (Capped: a phone can't claim more.)
    const sentAt = meta && Number.isFinite(meta.at) ? Number(meta.at) : now;
    const lag = Math.max(0, Math.min(MAX_LAG_MS, now - sentAt));
    const reaction = () => Math.max(0, now - lag - this.goAt);
    switch (this.mini) {
      case 'tug': case 'paddle': {
        // Canoe Sprint: the phone says which side each stroke was on; only a change of side is a
        // stroke (the phone's own count was trusted: a modified phone paddled one side at 20/s).
        let n = 0;
        if (this.mini === 'tug') n = payload.tap;
        else if (typeof payload.sides === 'string') {
          let last = this.lastSide.get(id) || '';
          for (const c of payload.sides.slice(0, 20)) if ((c === 'L' || c === 'R') && c !== last) { n++; last = c; }
          this.lastSide.set(id, last);
        }
        if (!Number.isInteger(n) || n <= 0) return;
        // Rate cap: an allowance that refills at the top human rate and holds at most a second of
        // it. (A running total since the start let a phone that sat idle send a burst to catch up.)
        const rate = this.mini === 'paddle' ? MAX_STROKES_PER_SEC : MAX_TAPS_PER_SEC;
        const b = this.bucket.get(id) || { tokens: TAP_BURST, at: this.playStart };
        b.tokens = Math.min(rate, b.tokens + ((now - b.at) / 1000) * rate);
        b.at = now;
        const take = Math.min(n, 20, Math.floor(b.tokens));
        b.tokens -= take;
        this.bucket.set(id, b);
        if (take <= 0) return;
        this.taps.set(id, (this.taps.get(id) || 0) + take);
        if (this.mini === 'tug' && this.teamsOn()) {
          const { red, blue } = this.tugTotals();
          if (Math.abs(red - blue) >= this.tugGoal()) return this.finish();
        }
        return this.pushSoon();
      }
      case 'quickdraw':
        if (!payload.tap || this.early.has(id) || this.reactions.has(id)) return;
        // (A tap made before GO that arrived just after it — a slow link — is early too, not a perfect 0 ms.)
        if (this.sub === 'wait' || now - lag < this.goAt) this.early.add(id); else this.reactions.set(id, reaction());
        if (!this.maybeDone()) this.push();
        return;
      case 'fireflies': { // lock in while they're still on screen, or after
        const n = Number(payload.number);
        if (this.entries.has(id)) return; // already locked in
        if (!Number.isFinite(n) || n < 0 || n > 999) return false;
        this.entries.set(id, Math.round(n));
        if (!this.maybeDone()) this.push();
        return;
      }
      case 'track': case 'angle': case 'split': {
        // One locked-in guess: a landing spot (0–100 m), an angle (0–180°) or a cut (1–1000).
        const v = Number(payload[this.mini]);
        const [lo, hi] = this.mini === 'track' ? [0, 100] : this.mini === 'angle' ? [0, 180] : [1, 1000];
        if (this.entries.has(id)) return; // already locked in
        if (!Number.isFinite(v) || v < lo || v > hi) return false;
        this.entries.set(id, this.mini === 'track' ? Math.round(v * 10) / 10 : Math.round(v));
        if (!this.maybeDone()) this.push();
        return;
      }
      case 'roast': {
        const ms = Number(payload.hold);
        if (!Number.isFinite(ms) || ms < 0 || ms > 20000 || this.entries.has(id)) return;
        if (ms > now - this.playStart + CLOCK_SLACK_MS) return false; // held longer than the round has run
        this.entries.set(id, Math.round(ms));
        if (!this.maybeDone()) this.push();
        return;
      }
      case 'skip': {
        // A throw at server time `at` (phones send their synced clock): the server reads the arrow.
        const at = Number(payload.throw);
        const used = this.throws.get(id) || 0;
        // The throw time is the phone's, but it must be about now (not a perfect moment worked out
        // after the fact) and one at a time.
        if (used >= 3) return;
        // (Turned down out loud: on a slow link the throw just vanished and the phone still had three left.)
        if (!Number.isFinite(at) || at < this.playStart - 200 || at > now + CLOCK_SLACK_MS || at < now - 600) return false;
        const prev = this.throwAt.get(id);
        if (prev !== undefined && at - prev < THROW_GAP_MS) return;
        this.throwAt.set(id, at);
        const skips = skipsFor(swing(at - this.playStart, p.period), p.sweet);
        this.throws.set(id, used + 1);
        this.lastThrow.set(id, skips);
        this.entries.set(id, (this.entries.get(id) || 0) + skips);
        if (this.waitingIds().every((x) => (this.throws.get(x) || 0) >= 3)) return this.finish();
        return this.push();
      }
      case 'spot': {
        const cell = Number(payload.cell);
        if (!Number.isInteger(cell) || this.early.has(id) || this.reactions.has(id)) return;
        if (cell === p.loon) this.reactions.set(id, reaction()); else this.early.add(id);
        if (!this.maybeDone()) this.push();
        return;
      }
      case 'swat': {
        const i = Number(payload.swat);
        const bug = Number.isInteger(i) ? p.bugs[i] : null;
        if (!bug) return;
        const t = now - lag - this.playStart; // (when the finger landed: the phone already showed it squashed)
        if (t < bug.at - 150 || t > bug.at + bug.life + 300) return; // it wasn't there
        const mine = this.swatted.get(id) || new Set();
        if (mine.has(i)) return;
        mine.add(i);
        this.swatted.set(id, mine);
        return this.pushSoon();
      }
      case 'balance': case 'stack': {
        const v = Number(payload[this.mini]);
        const max = this.mini === 'balance' ? 100 : 40;
        if (!Number.isFinite(v) || v < 0 || v > max || this.entries.has(id)) return;
        const ran = now - this.playStart;
        if (this.mini === 'stack' && v > (ran / 1000) * MAX_LOGS_PER_SEC + 1) return; // stacked faster than logs can slide
        // Balance runs to the end of the clock: a "final" % long before then is only progress.
        const early = this.mini === 'balance' && this.endsAt && now < this.endsAt - 2000;
        if (payload.partial === true || early) { this.partial.set(id, Math.round(v)); return; } // progress, not done
        this.entries.set(id, Math.round(v));
        if (!this.maybeDone()) this.push();
        return;
      }
      case 'simon': {
        if (this.sub !== 'go' || !Array.isArray(payload.seq) || this.reactions.has(id) || this.early.has(id)) return;
        const ok = payload.seq.length === p.seq.length && payload.seq.every((/** @type {unknown} */ c, /** @type {number} */ k) => c === p.seq[k]);
        if (ok) this.reactions.set(id, reaction()); else this.early.add(id);
        if (!this.maybeDone()) this.push();
        return;
      }
      default:
    }
  }

  tugTotals() {
    const t = { red: 0, blue: 0 };
    const size = { red: 0, blue: 0 };
    for (const id of this.playerIds()) { const team = this.teamOf(id); if (team === 'red' || team === 'blue') size[team]++; }
    for (const [id, n] of this.taps) { const team = this.teamOf(id); if (team === 'red' || team === 'blue') t[team] += n; }
    // Uneven teams (2 v 1): each side pulls with its average, scaled to the average team size, so
    // the bigger team doesn't win just by having more thumbs.
    if (size.red && size.blue && size.red !== size.blue) {
      const k = (size.red + size.blue) / 2;
      t.red = Math.round((t.red / size.red) * k);
      t.blue = Math.round((t.blue / size.blue) * k);
    }
    return t;
  }

  tugGoal() {
    const per = Math.max(1, Math.ceil(this.room.players.size / 2));
    return 25 * per; // ~ a 2-second lead of hard tapping per player
  }

  /** One number per player: the raw result. @param {string} id @returns {number | null} */
  raw(id) {
    switch (this.mini) {
      case 'tug': case 'paddle': return this.taps.get(id) || 0;
      case 'quickdraw': case 'spot': case 'simon': return this.reactions.has(id) ? /** @type {number} */ (this.reactions.get(id)) : null;
      case 'swat': return (this.swatted.get(id) || new Set()).size;
      // Ended early ("End this round", Skip): what they had so far counts.
      default: return this.entries.has(id) ? /** @type {number} */ (this.entries.get(id)) : this.partial.has(id) ? /** @type {number} */ (this.partial.get(id)) : null;
    }
  }

  /** Lower score = better. Returns [id, score][] for everyone who has a valid result. */
  ranking() {
    /** @type {[string, number][]} */
    const rows = [];
    for (const id of this.playerIds()) {
      const v = this.raw(id);
      if (v === null) continue;
      const answer = this.answer();
      if (answer !== null) rows.push([id, Math.round(Math.abs(v - answer) * 10) / 10]);
      // Letting go at once isn't a roast: it has to reach half the target and not burn.
      else if (this.mini === 'roast') { if (v <= this.params.burn && v >= this.params.target / 2) rows.push([id, Math.abs(v - this.params.target)]); }
      else if (MINIS[/** @type {MiniId} */ (this.mini)].better === 'high') { if (v > 0) rows.push([id, -v]); }
      else rows.push([id, v]);
    }
    return rows.sort((a, b) => a[1] - b[1]);
  }

  /** The hidden answer of a "closest wins" mini (null for the others). @returns {number | null} */
  answer() {
    switch (this.mini) {
      case 'fireflies': return this.flies.length;
      case 'track': return this.params.land;
      case 'angle': case 'split': return this.params.target;
      default: return null;
    }
  }

  finish() {
    if (this.phase !== 'mg-play') return;
    this.clearTimer();
    const rank = this.ranking();
    const gained = new Map();
    /** @type {'red'|'blue'|'tie'|null} */
    let winnerTeam = null;
    if (this.teamsOn()) {
      if (this.mini === 'tug') {
        const { red, blue } = this.tugTotals();
        // Nobody pulled: nobody scores (not a 100-each tie).
        winnerTeam = red === 0 && blue === 0 ? null : red === blue ? 'tie' : red > blue ? 'red' : 'blue';
      } else if (!rank.length) {
        winnerTeam = null; // nobody has a valid result: nobody scores (as in solo play), not a 100-each "tie"
      } else {
        // The team that placed better on average wins (no result = last place). Going by the single
        // best result handed the bigger team the win most of the time: more chances to hold the top spot.
        /** @type {Map<string, number>} */
        const place = new Map();
        rank.forEach((row, i) => { place.set(row[0], i > 0 && row[1] === rank[i - 1][1] ? /** @type {number} */ (place.get(rank[i - 1][0])) : i); });
        const avg = (/** @type {string} */ team) => {
          const ids = this.playerIds().filter((id) => this.teamOf(id) === team);
          return ids.length ? ids.reduce((a, id) => a + (place.has(id) ? /** @type {number} */ (place.get(id)) : rank.length), 0) / ids.length : Infinity;
        };
        const r = avg('red'), b = avg('blue');
        winnerTeam = r === b ? 'tie' : r < b ? 'red' : 'blue';
      }
      // Each team wins the same pot, split among its members: 200 a head on the bigger team paid it
      // more for the same win (team scores are the members' sum).
      const size = { red: 0, blue: 0 };
      for (const id of this.playerIds()) { const t = this.teamOf(id); if (t === 'red' || t === 'blue') size[t]++; }
      const perHead = (/** @type {'red'|'blue'} */ t, /** @type {number} */ pts) => Math.round((pts * (size.red + size.blue)) / 2 / Math.max(1, size[t]));
      for (const id of this.playerIds()) {
        const t = this.teamOf(id);
        if (t !== 'red' && t !== 'blue') continue;
        const pts = !winnerTeam ? 0 : winnerTeam === 'tie' ? perHead(t, 100) : t === winnerTeam ? perHead(t, 200) : 0;
        if (pts) gained.set(id, this.award(id, pts));
      }
    } else {
      const POINTS = [300, 200, 100];
      let r = 0;
      rank.forEach((row, i) => {
        if (i > 0 && row[1] !== rank[i - 1][1]) r = i;
        if (POINTS[r]) gained.set(row[0], this.award(row[0], POINTS[r]));
      });
    }
    /** @type {Record<MiniId, string>} */
    const UNIT = { tug: 'taps', quickdraw: 'ms', fireflies: '', roast: 'ms', skip: 'skips', spot: 'ms', swat: 'swats', balance: '%', paddle: 'strokes', simon: 'ms', stack: 'logs', track: 'm', angle: '°', split: '' };
    const valueOf = (/** @type {string} */ id) => {
      if (this.early.has(id)) return this.mini === 'quickdraw' ? 'SPLASH' : this.mini === 'spot' ? 'WRONG BIRD' : 'WRONG';
      const v = this.raw(id);
      return v === null ? '—' : v;
    };
    this.result = {
      winnerTeam,
      answer: this.mini === 'roast' ? this.params.target : this.answer(),
      // Track the Ball: the whole flight and where everyone said it would land (the TV draws it).
      track: this.mini === 'track' ? { ...this.trackPath(1), land: this.params.land } : null,
      guesses: this.mini && AIMED.includes(this.mini) ? this.playerIds().filter((id) => this.entries.has(id)).map((id) => ({ nickname: this.nick(id), v: this.entries.get(id) })) : null,
      tug: this.mini === 'tug' && this.teamsOn() ? this.tugTotals() : null,
      rows: this.playerIds()
        .map((id) => ({ nickname: this.nick(id), team: this.teamOf(id) || null, value: valueOf(id), unit: UNIT[/** @type {MiniId} */ (this.mini)],
          burnt: this.mini === 'roast' && (this.entries.get(id) || 0) > this.params.burn, gained: gained.get(id) || 0 }))
        .sort((a, b) => b.gained - a.gained),
    };
    this.phase = 'mg-result';
    this.setTimer(RESULT_MS, () => this.nextRound(), false);
    this.push();
  }

  /** Track the Ball: points along the flight up to `upto` (0–1), and how long that part takes. @param {number} upto */
  trackPath(upto) {
    const p = { x0: Number(this.params.x0), land: Number(this.params.land), apex: Number(this.params.apex) }, steps = 24, flight = Number(this.params.flight);
    const pts = Array.from({ length: steps + 1 }, (_, i) => { const b = ballAt(p, (upto * i) / steps); return [Math.round(b.x * 10) / 10, Math.round(b.y * 10) / 10]; });
    return { pts, ms: Math.round(flight * upto), fog: pts[pts.length - 1][0] };
  }

  /** @param {string} id */
  onPlayerLeft(id) {
    this.taps.delete(id); this.entries.delete(id); this.reactions.delete(id); this.partial.delete(id);
    // (These count towards the TV's "done" tally too: a leaver's wrong bird read "2/2 spotters".)
    this.early.delete(id); this.swatted.delete(id); this.throws.delete(id);
    if (this.phase !== 'mg-play' || !this.room.players.size) return;
    if (this.mini === 'skip') { if (this.waitingIds().every((x) => (this.throws.get(x) || 0) >= 3)) this.finish(); }
    else if (!['tug', 'paddle', 'swat'].includes(String(this.mini))) this.maybeDone();
  }

  /** "End this round" / the TV's Skip during play ends the minigame — not just its current step
   * (a watch or wait step used to only move on to the next step). */
  skip() {
    if (this.phase === 'mg-play' && !this.destroyed) return this.finish();
    super.skip();
  }

  /** Pace votes (hurry / end this round) start over at each step of a minigame. */
  get subject() { return this.sub; }

  destroy() {
    super.destroy();
    if (this.pushTimer) clearTimeout(this.pushTimer);
  }

  common() {
    const m = this.mini ? MINIS[this.mini] : { name: '', rule: '' };
    // Phones get the random parameters they need to draw (the TV keeps the answers it reveals).
    const p = this.params;
    /** @type {Record<string, unknown>} */
    const pub = this.mini === 'roast' ? { target: p.target } : this.mini === 'skip' ? { period: p.period, sweet: p.sweet, zone: p.zone }
      : this.mini === 'swat' ? { bugs: p.bugs } : this.mini === 'balance' ? { ax: p.ax, ay: p.ay, px: p.px, py: p.py, radius: p.radius }
        : this.mini === 'stack' ? { speed: p.speed, speedUp: p.speedUp } : this.mini === 'spot' ? { cells: SPOT_CELLS } : this.mini === 'simon' ? { colours: COLOURS, length: (p.seq || []).length }
          : this.mini === 'angle' ? { target: p.target, base: p.base } : this.mini === 'split' ? { target: p.target, flip: p.flip } : {};
    // Marshmallow Roast hides the clock: no countdown on the TV or the phones while roasting.
    // Quick Draw hides it while waiting: the clock then runs to the (random) moment of GO.
    const noClock = this.phase === 'mg-play' && (this.mini === 'roast' || (this.mini === 'quickdraw' && this.sub === 'wait')) ? { endsAt: null } : {};
    return { mini: this.mini, miniName: m.name, rule: m.rule, sub: this.sub, teams: this.teamsOn(), playStart: this.phase === 'mg-play' ? this.playStart : null, ...pub, ...noClock };
  }

  hostView() {
    const c = this.common();
    if (this.phase === 'mg-result') return { ...c, result: this.result };
    if (this.phase === 'mg-intro') return { ...c, how: this.how };
    if (this.phase === 'mg-play' && (this.mini === 'tug' || this.mini === 'paddle')) {
      return this.teamsOn() && this.mini === 'tug'
        ? { ...c, tug: { ...this.tugTotals(), goal: this.tugGoal() } }
        : { ...c, taps: this.playerIds().map((id) => ({ nickname: this.nick(id), taps: this.taps.get(id) || 0 })).sort((a, b) => b.taps - a.taps) };
    }
    if (this.phase === 'mg-play' && this.mini === 'fireflies' && this.sub === 'show') return { ...c, flies: this.flies };
    // The TV gets the part of the flight it shows — not the landing spot.
    if (this.phase === 'mg-play' && this.mini === 'track') return { ...c, track: this.trackPath(this.params.seen), doneCount: this.entries.size, totalPlayers: this.room.players.size };
    if (this.phase === 'mg-play' && this.mini === 'spot') return { ...c, loon: this.params.loon, ducks: this.params.ducks, doneCount: this.reactions.size + this.early.size, totalPlayers: this.room.players.size };
    if (this.phase === 'mg-play' && this.mini === 'simon' && this.sub === 'show') return { ...c, seq: this.params.seq, showMs: SHOW_MS };
    if (this.phase === 'mg-play' && this.mini === 'swat') return { ...c, board: this.playerIds().map((id) => ({ nickname: this.nick(id), n: (this.swatted.get(id) || new Set()).size })).sort((a, b) => b.n - a.n) };
    if (this.phase === 'mg-play' && this.mini === 'skip') return { ...c, board: this.playerIds().map((id) => ({ nickname: this.nick(id), n: this.entries.get(id) || 0, throws: this.throws.get(id) || 0 })).sort((a, b) => b.n - a.n) };
    return { ...c, doneCount: this.entries.size + this.reactions.size + this.early.size, totalPlayers: this.room.players.size };
  }

  /** @param {string} id */
  playerOnly(id) {
    const c = this.common();
    if (this.phase === 'mg-result') return { gameState: { ...c, result: this.result }, you: { gained: ((this.result && this.result.rows.find((/** @type {{ nickname: string }} */ r) => r.nickname === this.nick(id))) || { gained: 0 }).gained || 0 } };
    return {
      gameState: c,
      you: {
        team: this.teamOf(id) || null,
        early: this.early.has(id),
        done: (this.entries.has(id) && this.mini !== 'skip') || this.reactions.has(id) || (this.mini === 'skip' && (this.throws.get(id) || 0) >= 3),
        throws: this.throws.get(id) || 0,
        skips: this.mini === 'skip' ? this.entries.get(id) || 0 : null,
        lastSkips: this.mini === 'skip' ? this.lastThrow.get(id) ?? null : null,
        swats: this.mini === 'swat' ? [...(this.swatted.get(id) || [])] : null,
      },
    };
  }
}

MinigamesGame.meta = {
  id: 'minigames',
  name: 'Cottage Olympics',
  blurb: 'Fourteen quick real-time phone challenges: tap, react, count, roast, swat, paddle, stack, aim. Best with Teams on!',
  minPlayers: 2,
};
MinigamesGame.MINIS = MINIS;
MinigamesGame.swing = swing;
MinigamesGame.skipsFor = skipsFor;
MinigamesGame.between = between;

module.exports = MinigamesGame;

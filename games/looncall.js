/*
 * "Loon Call" — a call-and-response rhythm party game (design: docs/design/rhythm-game-plan.md).
 * The lead loon sings a one-bar call; everyone echoes it on their phone in the next bar.
 * Phones timestamp taps in server time (Rumpus.time); a tune-up at the start measures each
 * phone's delay (TV audio + touch + clock), and judging subtracts it.
 * Mechanics only are genre-standard; names, music and art are original. AGPLv3 — see LICENSE.
 */
'use strict';

const { BaseGame, guarded } = require('./base');

const env = (/** @type {string} */ k, /** @type {number} */ d) => Number(process.env[k] || d);
const LEAD_MS = env('RUMPUS_LC_LEAD_MS', 1800);      // time for every screen to get the schedule
const INTRO_MS = env('RUMPUS_LC_INTRO_MS', 4500);    // the TV's title card, before the tune-up clicks
const RESULT_MS = env('RUMPUS_LC_RESULT_MS', 5000);
const GRACE_MS = env('RUMPUS_LC_GRACE_MS', 600);     // late taps/batches after a window closes
const TEMPO = env('RUMPUS_LC_TEMPO', 1);              // tests/playtest speed everything up
const PHRASES = env('RUMPUS_LC_PHRASES', 6);          // phrases per song
const CALL_REPEATS = env('RUMPUS_LC_CALL_REPEATS', 3);

// Judging windows (after calibration). Party-sized: tighter would punish phones, not players.
// (Widened from 70/140/220 after the Nov 2026 cottage night: "hard and easy to mess up".)
const PERFECT = 80, GOOD = 150, MATCH = 240;
// A stray tap costs half a good hit: at −5, mashing every step scored 55–75% of a perfect song unheard.
const PTS = { perfect: 30, good: 15, extra: -15, clean: 20, sync: 10, callNote: 10 };
const STEPS = 8; // a caller's own call: 8th-note grid, one bar of 4/4
// The alignment costs: a missed note costs more than any real match, a stray tap a bit less.
const MISS_COST = MATCH + 40, EXTRA_COST = 150;

/** A song: tempo, metre (beats per bar) and grid (steps per bar: 6/8 = 8ths, 12 = triplets,
 * 16 = 16ths). Tier 1 is easy, 3 is hard; a game plays one song of each tier, picked by its seed.
 * @typedef {{ name: string, bpm: number, root: number, beats: number, steps: number, tier: 1 | 2 | 3, feel: string, patterns: number[][] }} Song */
/** @type {Song[]} */
const SONGS = [
  { name: 'Dawn Chorus', bpm: 92, root: 392, beats: 4, steps: 8, tier: 1, feel: 'straight 8ths', patterns: [[0, 2, 4, 6], [0, 4], [0, 2, 4], [0, 4, 6], [0, 1, 2, 4], [0, 2, 3, 4], [0, 2, 4, 5, 6], [0, 6]] },
  { name: 'Loon Waltz', bpm: 100, root: 349, beats: 3, steps: 6, tier: 1, feel: 'a waltz in 3', patterns: [[0, 2, 4], [0, 4], [0, 2, 3, 4], [0, 1, 2], [0, 4, 5], [0, 2, 4, 5]] },
  { name: 'Paddle Groove', bpm: 108, root: 440, beats: 4, steps: 8, tier: 2, feel: 'off-beats', patterns: [[0, 3, 6], [0, 3, 4, 6], [0, 2, 3, 5, 6], [0, 1, 4, 5], [0, 3, 5], [2, 4, 6], [0, 2, 5, 6], [1, 2, 4]] },
  { name: 'Swamp Swing', bpm: 88, root: 330, beats: 4, steps: 12, tier: 2, feel: 'swung triplets', patterns: [[0, 3, 6, 9], [0, 2, 3, 6], [0, 3, 5, 6, 9], [0, 2, 6, 8], [3, 5, 6, 9], [0, 1, 2, 6], [0, 3, 6, 8, 9], [0, 2, 3, 5, 6]] },
  { name: 'Rain on the Roof', bpm: 96, root: 415, beats: 4, steps: 16, tier: 2, feel: 'quick rolls', patterns: [[0, 1, 2, 4], [0, 4, 5, 6, 8], [0, 8, 9, 10], [0, 2, 4, 5, 6], [4, 5, 6, 8, 12], [0, 1, 2, 3, 4], [0, 6, 7, 8], [0, 4, 8, 9, 10, 12]] },
  { name: 'Moonlight Remix', bpm: 120, root: 494, beats: 4, steps: 8, tier: 3, feel: 'fast and busy', patterns: [[0, 1, 2, 3, 4], [0, 3, 6, 7], [0, 2, 5, 6], [1, 2, 4, 6], [0, 1, 3, 4, 6], [0, 3, 4, 7], [0, 2, 3, 6, 7], [0, 1, 2, 4, 6]] },
  { name: 'Firefly Funk', bpm: 94, root: 370, beats: 4, steps: 16, tier: 3, feel: 'syncopated 16ths', patterns: [[0, 3, 6, 8], [0, 3, 6, 10, 12], [0, 2, 3, 6, 9], [0, 6, 8, 11, 12], [0, 3, 4, 7, 10], [2, 4, 8, 10, 14], [0, 3, 6, 9, 12, 14], [0, 1, 4, 6, 10]] },
  { name: 'Northern Lights', bpm: 84, root: 311, beats: 3, steps: 12, tier: 3, feel: '16ths in 3', patterns: [[0, 3, 4, 8], [0, 2, 4, 6, 8], [0, 3, 6, 9, 10], [0, 1, 2, 6, 8], [0, 4, 7, 8], [2, 4, 6, 10], [0, 3, 5, 8, 11], [0, 6, 7, 8, 10]] },
];
const TUNE = { name: 'Tune-up', bpm: 100, clicks: 8 };

/** @typedef {'perfect' | 'good' | 'miss'} HitKind */
/** @typedef {{ steps: number[], by: string | null, callAt: number, echoAt: number }} Phrase */
/** @typedef {{ kind: 'tune' | 'song' | 'call', name: string, bpm: number, root: number, startAt: number, barMs: number, beats: number, steps: number, feel: string, countIn: number, phrases: Phrase[], clicks: number[], caller: string | null, callerName: string | null, endAt: number }} Schedule */

/**
 * Judge one echoed bar. Taps (server ms, already calibrated) are lined up with the notes by the
 * best overall alignment (a dynamic-programming match, in time order): a tap between two notes
 * goes where it makes the whole bar make most sense, not just to the nearest note. Taps that
 * match nothing are extras (anti-mash).
 * @param {number[]} notes expected times @param {number[]} taps
 */
function judge(notes, taps) {
  const N = [...notes].sort((a, b) => a - b), T = [...taps].sort((a, b) => a - b);
  const n = N.length, m = T.length;
  // cost[i][j]: best cost for the first i notes and j taps; how[i][j]: 0 match, 1 miss, 2 extra.
  const cost = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
  const how = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(-1));
  cost[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const c = cost[i][j];
      if (c === Infinity) continue;
      if (i < n && c + MISS_COST < cost[i + 1][j]) { cost[i + 1][j] = c + MISS_COST; how[i + 1][j] = 1; }
      if (j < m && c + EXTRA_COST < cost[i][j + 1]) { cost[i][j + 1] = c + EXTRA_COST; how[i][j + 1] = 2; }
      if (i < n && j < m) {
        const d = Math.abs(T[j] - N[i]);
        if (d <= MATCH && c + d < cost[i + 1][j + 1]) { cost[i + 1][j + 1] = c + d; how[i + 1][j + 1] = 0; }
      }
    }
  }
  /** @type {{ kind: HitKind, d: number | null }[]} */
  const sorted = N.map(() => ({ kind: /** @type {HitKind} */ ('miss'), d: null }));
  let extras = 0;
  for (let i = n, j = m; i > 0 || j > 0;) {
    const h = how[i][j];
    if (h === 0) {
      const d = Math.round(T[j - 1] - N[i - 1]);
      sorted[i - 1] = { kind: Math.abs(d) <= PERFECT ? 'perfect' : Math.abs(d) <= GOOD ? 'good' : 'miss', d };
      i--; j--;
    } else if (h === 1) i--;
    else { extras++; j--; }
  }
  // Report hits in the caller's note order.
  const hits = notes.map((t) => sorted[N.indexOf(t)]);
  const clean = extras === 0 && hits.every((h) => h.kind !== 'miss');
  const raw = hits.reduce((s, h) => s + (h.kind === 'perfect' ? PTS.perfect : h.kind === 'good' ? PTS.good : 0), 0);
  const points = Math.max(0, raw + extras * PTS.extra + (clean ? PTS.clean : 0));
  return { hits, extras, clean, points };
}

/**
 * A phone's delay: the median of (tap − its click). Delays are mostly late (a Bluetooth speaker adds
 * up to 0.3 s, about half a beat), so a tap belongs to the click up to 7/12 of a beat before it (350 ms
 * in the tune-up) or 5/12 after it. (The nearest click read a 320 ms delay as 280 ms early.)
 * Needs 3+ usable taps.
 * @param {number[]} clicks @param {number[]} taps
 */
function calibrate(clicks, taps) {
  const beat = clicks.length > 1 ? clicks[1] - clicks[0] : 600;
  const ds = taps.flatMap((t) => clicks.map((c) => t - c).filter((d) => d >= (-beat * 5) / 12 && d < (beat * 7) / 12))
    .sort((a, b) => a - b);
  if (ds.length < 3) return 0;
  const mid = ds.length % 2 ? ds[(ds.length - 1) / 2] : (ds[ds.length / 2 - 1] + ds[ds.length / 2]) / 2;
  return Math.round(Math.max(-350, Math.min(350, mid)));
}

/**
 * A player's own call: taps → 8th-note steps of the bar starting at `barStart`.
 * @param {number[]} taps @param {number} barStart @param {number} barMs
 */
function quantise(taps, barStart, barMs, steps = STEPS) {
  const step = barMs / steps;
  const out = new Set();
  for (const t of taps) {
    const s = Math.round((t - barStart) / step);
    if (s >= 0 && s < steps) out.add(s);
  }
  return [...out].sort((a, b) => a - b);
}

class LoonCallGame extends BaseGame {
  /** @param {Room} room @param {() => void} push */
  constructor(room, push) {
    super(room, push);
    this.totalRounds = Math.min(3, this.rounds(3));
    this.realtime = true; // phones vote to end a round (games/flow.js), not to hurry answers
    /** @type {Map<string, number>} per-phone delay from the tune-up */
    this.calib = new Map();
    /** @type {Schedule | null} */
    this.sched = null;
    /** @type {Map<string, number[]>} this schedule's raw taps per player */
    this.taps = new Map();
    /** @type {Map<string, { kind: HitKind | 'extra', d: number | null, seq: number }>} last tap feedback (TV) */
    this.last = new Map();
    this.tapSeq = 0;
    /** @type {Map<string, Map<number, ReturnType<typeof judge>>>} judged phrases per player */
    this.judged = new Map();
    /** @type {Set<number>} phrases already scored */
    this.scored = new Set();
    /** @type {{ phrase: number, sync: boolean }[]} */
    this.phraseLog = [];
    /** @type {Map<string, number>} points this schedule */
    this.gained = new Map();
    /** @type {Set<string>} who has already been a caller */
    this.callers = new Set();
    /** @type {string | null} */
    this.composer = null;
    /** @type {NodeJS.Timeout[]} */
    this.phraseTimers = [];
    this.result = null;
    /** @type {NodeJS.Timeout | null} */
    this.pushTimer = null;
    /** @type {Song[] | null} */
    this.songs = null;
  }

  /** ×1, ×2, ×3 for the three songs (a Your Call scores at the stake of the song it leads into). */
  mult() {
    if (this.totalRounds === 3) return this.round >= 3 ? 3 : this.round === 2 ? 2 : 1;
    return super.mult();
  }

  destroy() {
    this.phraseTimers.forEach(clearTimeout);
    super.destroy();
  }

  /** Also when the room ends a song half-way (too few players left): its bars must not score any more. */
  gameOver() {
    this.phraseTimers.forEach(clearTimeout);
    this.phraseTimers = [];
    super.gameOver();
  }

  start() { this.tune(); }

  // --- schedules -------------------------------------------------------------

  /** @param {Omit<Schedule, 'startAt' | 'barMs' | 'endAt' | 'callerName' | 'phrases' | 'clicks' | 'beats' | 'steps' | 'feel'> & { phrases?: number[][], clicks?: number, beats?: number, steps?: number, feel?: string, lead?: number }} spec */
  schedule(spec) {
    const bpm = spec.bpm * TEMPO;
    const beats = spec.beats || 4, steps = spec.steps || STEPS;
    const barMs = (beats * 60000) / bpm;
    const callerName = spec.caller ? this.nick(spec.caller) : null; // (kept: the caller may leave)
    const startAt = Date.now() + LEAD_MS + (spec.lead || 0);
    const beat = barMs / beats;
    const firstBar = startAt + spec.countIn * barMs;
    /** @type {Phrase[]} */
    const phrases = (spec.phrases || []).map((steps, i) => ({
      steps, by: callerName,
      callAt: firstBar + 2 * i * barMs, echoAt: firstBar + (2 * i + 1) * barMs,
    }));
    // Clicks start right away: the count-in of a song, the tune-up beats, or a caller's metronome.
    const clicks = Array.from({ length: spec.clicks || 0 }, (_, i) => startAt + i * beat);
    const endAt = phrases.length ? phrases[phrases.length - 1].echoAt + barMs : (clicks.length ? clicks[clicks.length - 1] + beat : firstBar + barMs);
    this.sched = { kind: spec.kind, name: spec.name, bpm, root: spec.root, caller: spec.caller, callerName, countIn: spec.countIn, startAt, barMs, beats, steps, feel: spec.feel || '', phrases, clicks, endAt };
    this.taps = new Map();
    this.last = new Map();
    this.judged = new Map();
    this.scored = new Set();
    this.phraseLog = [];
    this.gained = new Map();
    this.phraseTimers.forEach(clearTimeout);
    this.phraseTimers = phrases.map((p, i) => setTimeout(() => { if (!this.destroyed) guarded(() => this.scorePhrase(i), 'loon call scoring', this); }, Math.max(0, p.echoAt + barMs + GRACE_MS - Date.now())));
    // Push when each echo bar ends, so bots (and the TV) see the phrase is done.
    for (const at of [...phrases.map((p) => p.echoAt + barMs), endAt]) this.phraseTimers.push(setTimeout(() => { if (!this.destroyed) this.push(); }, Math.max(0, at - Date.now() + 5)));
    return this.sched;
  }

  tune() {
    this.phase = 'lc-tune';
    // The first clicks wait for the title card to go (they used to start under it).
    const s = this.schedule({ kind: 'tune', name: TUNE.name, bpm: TUNE.bpm, root: 392, countIn: 0, clicks: TUNE.clicks, caller: null, lead: INTRO_MS });
    this.setTimer(s.endAt + GRACE_MS - Date.now(), () => this.endTune(), false);
    this.push();
  }

  endTune() {
    const s = /** @type {Schedule} */ (this.sched);
    for (const id of this.playerIds()) this.calib.set(id, calibrate(s.clicks, this.taps.get(id) || []));
    this.nextRound();
  }

  nextRound() {
    if (this.round >= this.totalRounds) return this.gameOver();
    this.round += 1;
    // Before songs 2 and 3: the trailing player writes a call (players are the content + a comeback).
    if (this.round > 1 && this.room.players.size >= 2) return this.compose();
    this.song();
  }

  /** This game's songs: one easy, one medium, one hard (by its seed), easiest first. */
  playlist() {
    if (!this.songs) this.songs = [1, 2, 3].map((tier) => this.rng.pick(SONGS.filter((x) => x.tier === tier)));
    return this.songs;
  }

  /** The song of the current round. */
  current() {
    const list = this.playlist();
    return list[(this.round - 1) % list.length];
  }

  song() {
    const song = this.current();
    // Ramp: easier half first, then the rest, each half shuffled.
    const half = Math.ceil(song.patterns.length / 2);
    const order = [...this.rng.shuffle(song.patterns.slice(0, half)), ...this.rng.shuffle(song.patterns.slice(half))];
    const phrases = Array.from({ length: PHRASES }, (_, i) => order[Math.floor((i * order.length) / PHRASES)]);
    this.phase = 'lc-song';
    const s = this.schedule({ kind: 'song', name: song.name, bpm: song.bpm, root: song.root, beats: song.beats, steps: song.steps, feel: song.feel, countIn: 1, clicks: song.beats, phrases, caller: null });
    this.setTimer(s.endAt + GRACE_MS + 100 - Date.now(), () => this.results(), false);
    this.push();
  }

  compose() {
    // A phone that's asleep (or a player who's gone) can't write a call: pick from the awake ones.
    const all = this.playerIds();
    const awake = all.filter((id) => (this.player(id) || { connected: false }).connected !== false);
    const ids = awake.length ? awake : all;
    const fresh = ids.filter((id) => !this.callers.has(id));
    const pool = fresh.length ? fresh : ids;
    const low = Math.min(...pool.map((id) => (this.player(id) || { score: 0 }).score));
    const caller = this.rng.pick(pool.filter((id) => (this.player(id) || { score: 0 }).score === low));
    this.callers.add(caller);
    this.composer = caller;
    const song = this.current();
    this.phase = 'lc-compose';
    // One bar of count-in clicks, then the caller taps their call over the second bar — in the
    // song's own metre (a waltz is 3 beats a bar) and on its own grid: snapped to 8ths, a call tapped
    // with triplets or 16ths came back as a different rhythm from the one the caller played.
    const beats = song.beats;
    const s = this.schedule({ kind: 'call', name: 'Your Call', bpm: song.bpm, root: song.root, beats, steps: song.steps, countIn: 0, clicks: beats * 2, caller });
    this.setTimer(s.endAt + GRACE_MS - Date.now(), () => this.callSong(), false);
    this.push();
  }

  callSong() {
    const s = /** @type {Schedule} */ (this.sched);
    const caller = /** @type {string} */ (this.composer);
    const recStart = s.startAt + s.barMs; // the second bar of clicks
    let steps = quantise((this.taps.get(caller) || []).map((t) => t - (this.calib.get(caller) || 0)), recStart, s.barMs, s.steps);
    if (steps.length < 2) steps = Array.from({ length: s.beats }, (_, i) => (i * s.steps) / s.beats); // too shy: the loon helps out (one per beat)
    const song = this.current();
    this.phase = 'lc-song';
    const next = this.schedule({ kind: 'call', name: `${this.nick(caller)}'s Call`, bpm: song.bpm, root: song.root, beats: s.beats, steps: s.steps, countIn: 1, clicks: s.beats, phrases: Array(CALL_REPEATS).fill(steps), caller });
    this.setTimer(next.endAt + GRACE_MS + 100 - Date.now(), () => this.results(), false);
    this.push();
  }

  // --- taps -------------------------------------------------------------------

  /** @param {string} id @param {Record<string, any>} payload */
  handleSubmit(id, payload) {
    if (!this.sched || !['lc-tune', 'lc-song', 'lc-compose'].includes(this.phase)) return;
    const now = Date.now();
    // Phones send one tap at a time ({tap: serverMs}); bots send a finished bar ({taps: [...]}).
    const list = Array.isArray(payload.taps) ? payload.taps.slice(0, 16) : [payload.tap];
    const s = this.sched;
    const mine = this.taps.get(id) || [];
    let added = 0;
    for (const raw of list) {
      const t = Number(raw);
      // Taps must be in this schedule and not from the future (a little clock slack allowed).
      if (!Number.isFinite(t) || t < s.startAt - 500 || t > now + 300 || t > s.endAt + GRACE_MS) continue;
      // A tap sent long after its echo bar was over is turned down: the note times are on every
      // phone, so a whole song of perfect taps sent at the end scored 100%. (A bar's taps sent
      // right after it — the way bots play, and a phone catching up — still count.)
      const bar = (s.phrases || []).find((/** @type {{ echoAt: number }} */ ph) => t >= ph.echoAt - GRACE_MS && t <= ph.echoAt + s.barMs + GRACE_MS);
      if (bar && now > bar.echoAt + s.barMs * 2 + GRACE_MS) continue;
      // Full (someone drumming all through the song): forget the oldest, long scored, not the newest.
      if (mine.length >= 200) mine.shift();
      mine.push(t);
      added++;
      if (list.length === 1) this.feedback(id, t);
    }
    if (!added) return;
    this.taps.set(id, mine);
    this.pushSoon();
  }

  /** Live TV feedback for one tap: nearest note in the current echo bar. @param {string} id @param {number} t */
  feedback(id, t) {
    const s = /** @type {Schedule} */ (this.sched);
    if (s.kind === 'tune' || (s.kind === 'call' && this.phase === 'lc-compose')) {
      this.last.set(id, { kind: 'good', d: null, seq: ++this.tapSeq });
      return;
    }
    const ct = t - (this.calib.get(id) || 0);
    const notes = s.phrases.flatMap((p) => p.steps.map((st) => p.echoAt + (st * s.barMs) / s.steps));
    const near = notes.reduce((a, b) => (Math.abs(b - ct) < Math.abs(a - ct) ? b : a), Infinity);
    const d = Math.round(ct - near);
    const kind = Math.abs(d) <= PERFECT ? 'perfect' : Math.abs(d) <= GOOD ? 'good' : Math.abs(d) <= MATCH ? 'miss' : 'extra';
    this.last.set(id, { kind, d: kind === 'extra' ? null : d, seq: ++this.tapSeq });
  }

  pushSoon() {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => { this.pushTimer = null; if (!this.destroyed) this.push(); }, 80);
  }

  /** Score echo bar `i` for everyone once its window (plus grace) has passed. @param {number} i */
  scorePhrase(i) {
    const s = this.sched;
    if (!s || this.destroyed || this.scored.has(i) || !s.phrases[i]) return;
    this.scored.add(i);
    const p = s.phrases[i];
    const notes = p.steps.map((st) => p.echoAt + (st * s.barMs) / s.steps);
    const from = p.echoAt - MATCH, to = p.echoAt + s.barMs + MATCH;
    // Everyone echoes — the caller too (playtest: sitting out their own call left them idle 33 s).
    const echoers = this.playerIds();
    // A sleeping phone (its seat is held for half an hour) doesn't count as part of the room: it kept
    // everyone else from ever being IN SYNC. Its taps, if it sent any before it went, do count.
    const here = new Set(echoers.filter((id) => (this.player(id) || { connected: false }).connected !== false || (this.taps.get(id) || []).some((t) => t >= from && t < to)));
    const others = echoers.filter((id) => id !== s.caller && here.has(id));
    let allClean = here.size > 1;
    let hitsForCaller = 0;
    for (const id of echoers) {
      const off = this.calib.get(id) || 0;
      const taps = (this.taps.get(id) || []).map((t) => t - off).filter((t) => t >= from && t < to);
      const j = judge(notes, taps);
      if (!this.judged.has(id)) this.judged.set(id, new Map());
      /** @type {Map<number, ReturnType<typeof judge>>} */ (this.judged.get(id)).set(i, j);
      if (!j.clean && here.has(id)) allClean = false;
      // Keep tuning each phone as it plays: if a clean-ish bar was consistently early or late,
      // nudge its delay halfway towards it (speakers and phones drift; the tune-up is 8 taps).
      // Every note matched and all off by about the same: that's a delay too, even one so long that
      // they were all misses (a phone that slept through the tune-up was "too late" all game).
      const off1 = j.hits.filter((h) => h.d !== null).map((h) => /** @type {number} */ (h.d));
      const steady = off1.length === j.hits.length && Math.max(...off1) - Math.min(...off1) <= 2 * PERFECT;
      const ds = steady ? off1 : j.hits.filter((h) => h.d !== null && h.kind !== 'miss').map((h) => /** @type {number} */ (h.d));
      if (!j.extras && ds.length >= 2) {
        const mean = ds.reduce((a, b) => a + b, 0) / ds.length;
        if (Math.abs(mean) >= 15) this.calib.set(id, Math.max(-350, Math.min(350, Math.round(off + mean / 2))));
      }
      if (id !== s.caller && here.has(id)) hitsForCaller += j.hits.filter((h) => h.kind !== 'miss').length;
      this.give(id, j.points);
    }
    if (allClean) for (const id of here) this.give(id, PTS.sync);
    // The caller earns for every note the room echoed back: tricky-but-fair calls pay best.
    if (s.caller && others.length) this.give(s.caller, Math.round((PTS.callNote * hitsForCaller) / others.length));
    this.phraseLog.push({ phrase: i, sync: allClean });
    this.push();
  }

  /** @param {string} id @param {number} pts */
  give(id, pts) {
    if (!pts) return;
    this.gained.set(id, (this.gained.get(id) || 0) + this.award(id, pts));
  }

  results() {
    const s = /** @type {Schedule} */ (this.sched);
    // Score the bars that were played. Ended early (Skip, "end the round"): the bars that never came
    // aren't counted as all-miss — that made everyone "Off the beat".
    const now = Date.now();
    this.phraseTimers.forEach(clearTimeout); // (an unplayed bar's timer must not score it after this)
    this.phraseTimers = [];
    s.phrases.forEach((p, i) => { if (p.echoAt + s.barMs <= now) this.scorePhrase(i); });
    const rows = this.playerIds().map((id) => {
      const js = [...(this.judged.get(id) || /** @type {Map<number, ReturnType<typeof judge>>} */ (new Map())).values()];
      const notes = js.reduce((n, j) => n + j.hits.length, 0);
      const hit = js.reduce((n, j) => n + j.hits.filter((h) => h.kind !== 'miss').length, 0);
      const perfect = js.reduce((n, j) => n + j.hits.filter((h) => h.kind === 'perfect').length, 0);
      const pct = notes ? Math.round((100 * hit) / notes) : null;
      const offs = js.flatMap((j) => j.hits.filter((h) => h.d !== null).map((h) => /** @type {number} */ (h.d)));
      const lean = offs.length >= 3 ? Math.round(offs.reduce((a, b) => a + b, 0) / offs.length) : 0;
      return {
        nickname: this.nick(id), caller: id === s.caller, pct, perfect,
        grade: pct === null ? null : pct >= 85 ? 'Nailed it!' : pct >= 55 ? 'Close enough' : 'Off the beat',
        lean: Math.abs(lean) < 35 ? null : lean > 0 ? 'late' : 'early',
        gained: this.gained.get(id) || 0,
      };
    }).sort((a, b) => b.gained - a.gained);
    this.result = { name: s.name, kind: s.kind, rows, sync: this.phraseLog.filter((x) => x.sync).length, phrases: s.phrases.length };
    this.phase = 'lc-result';
    this.setTimer(RESULT_MS, () => (s.kind === 'call' ? this.song() : this.nextRound()), false);
    this.push();
  }

  /** Timers drive every phase and leavers simply stop scoring — but a call needs its writer.
   * @param {string} id */
  onPlayerLeft(id) {
    if (this.phase === 'lc-compose' && this.composer === id && this.room.players.size >= 2) this.compose();
  }

  // --- views --------------------------------------------------------------------

  schedView() {
    const s = this.sched;
    if (!s) return null;
    return { kind: s.kind, name: s.name, bpm: s.bpm, root: s.root, startAt: s.startAt, barMs: s.barMs, countIn: s.countIn, endAt: s.endAt,
      clicks: s.clicks, phrases: s.phrases, caller: s.callerName, steps: s.steps, beats: s.beats, feel: s.feel,
      // The judging windows, so a phone's instant feedback says what the server will.
      win: { perfect: PERFECT, good: GOOD, match: MATCH } };
  }

  hostView() {
    return {
      sched: ['lc-tune', 'lc-song', 'lc-compose'].includes(this.phase) ? this.schedView() : null,
      choir: this.playerIds().map((id) => {
        const l = this.last.get(id);
        return { nickname: this.nick(id), hit: l ? l.kind : null, d: l ? l.d : null, seq: l ? l.seq : 0, score: (this.player(id) || { score: 0 }).score };
      }),
      syncs: this.phraseLog.filter((x) => x.sync).map((x) => x.phrase),
      scoredPhrases: this.scored.size,
      composer: this.phase === 'lc-compose' && this.composer ? this.nick(this.composer) : null,
      result: this.phase === 'lc-result' ? this.result : null,
      // (No serverNow here or on the phones: a fresh timestamp in every view made each one "changed",
      // so every phone got its full view every 80 ms while anyone tapped. Phones have Rumpus.time.)
    };
  }

  /** @param {string} id */
  playerOnly(id) {
    const s = this.sched;
    const me = this.result && this.result.rows.find((r) => r.nickname === this.nick(id));
    return {
      gameState: { sched: ['lc-tune', 'lc-song', 'lc-compose'].includes(this.phase) ? this.schedView() : null,
        composer: this.phase === 'lc-compose' && this.composer ? this.nick(this.composer) : null, result: this.phase === 'lc-result' ? this.result : null },
      you: {
        calib: this.calib.get(id) || 0,
        isCaller: !!(s && s.caller === id),
        taps: (this.taps.get(id) || []).length,
        // Echo bars this phone has tapped in (bots use it to answer each bar once).
        tapped: s ? s.phrases.map((p, i) => ((this.taps.get(id) || []).some((t) => t >= p.echoAt - MATCH && t < p.echoAt + s.barMs + MATCH) ? i : -1)).filter((i) => i >= 0) : [],
        judged: [...((this.judged.get(id) || new Map()).keys())],
        last: this.last.get(id) || null,
        result: me || null,
      },
    };
  }
}

LoonCallGame.meta = {
  id: 'looncall',
  name: 'Loon Call',
  blurb: 'A rhythm game for the whole room: listen to the loon, then echo the call on your phone — together.',
  minPlayers: 2,
};
LoonCallGame.judge = judge;
LoonCallGame.calibrate = calibrate;
LoonCallGame.quantise = quantise;
LoonCallGame.SONGS = SONGS;

module.exports = LoonCallGame;

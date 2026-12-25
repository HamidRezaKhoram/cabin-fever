/*
 * "Campfire Consensus" — type the answer you think most people will type.
 * Points for every other player who matched you. AGPLv3 — see LICENSE.
 */
'use strict';

const { BaseGame, answerText } = require('./base');
const library = require('./library');

const BUILTIN = [
  'Name a fruit that is yellow',
  'Name something you bring to the beach',
  'Name a famous wizard',
  'Name an animal you might see at a cottage',
  'Name a pizza topping',
  'Name something people are afraid of',
  'Name a breakfast food',
  'Name a board game',
  'Name a superhero',
  'Name something that is cold',
  'Name a color of the rainbow',
  'Name a sport played with a ball',
  'Name something you do on a rainy day',
  'Name a vegetable kids hate',
  'Name a planet',
  'Name a famous painter',
  'Name something you roast over a campfire',
  'Name a musical instrument',
  'Name a dog breed',
  'Name something in a junk drawer',
  'Name a holiday',
  'Name a candy bar',
  'Name a kitchen appliance',
  'Name something that has wheels',
  'Name a type of weather',
  'Name a cartoon character',
  'Name an ice cream flavor',
  'Name something you find in a forest',
  'Name a country in Europe',
  'Name a word that rhymes with "cat"',
];

const ANSWER_MS = parseInt(process.env.RUMPUS_MR_ANSWER_MS || '30000', 10);
const REVEAL_MS = parseInt(process.env.RUMPUS_REVEAL_MS || '7000', 10);
// Second decision per round: "how many others will match you?" — exact call pays.
const BET_PTS = 150;
const BET_ZERO_PTS = 50; // calling "nobody" is easy to force with a weird answer, so it pays less
// Once every answer is in, bets get a short window (playtest: fast players waited out the full timer).
const BET_WINDOW_MS = parseInt(process.env.RUMPUS_MR_BET_WINDOW_MS || '8000', 10);
// The herd call: players decide which answers count as the same (no fussy spelling rules).
const HERD_MS = parseInt(process.env.RUMPUS_MR_HERD_MS || '20000', 10);

// "The Bananas!" -> "banana"
/** @param {string} s */
function normalize(s) {
  let t = s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  // Letters and digits of any script stay (Cyrillic, Persian, CJK…): only punctuation and symbols go.
  t = t.replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(a|an|the) /, '');
  // Plurals: drop the -s, then the silent -e that -es plurals share ("shoes"/"shoe", "boxes"/"box",
  // "potatoes"/"potato", "horses"/"horse" all meet). Stripping "-es" alone split "shoes" from "shoe".
  t = t.split(' ').map((/** @type {string} */ w) => {
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    return w.length > 3 && /(ch|sh|x|s|z|o)e$/.test(w) ? w.slice(0, -1) : w;
  }).join(' ');
  return t.replace(/ /g, '');
}
/** How answers are grouped: normalized, or — an emoji-only answer ("🍌") normalizes to nothing — by
 * its own text (lower case, no spaces). @param {string} s */
function groupKey(s) {
  return normalize(s) || '#' + s.toLowerCase().replace(/\s+/g, '');
}

class MajorityGame extends BaseGame {
  /** @param {Room} room @param {() => void} push */
  constructor(room, push) {
    super(room, push);
    this.totalRounds = this.rounds(6);
    this.prompt = '';
    /** @type {Map<string, string>} id → answer */
    this.answers = new Map();
    /** @type {Map<string, number>} id → how many others they expect to match them */
    this.bets = new Map();
    /** @type {{ bets: { nickname: string, bet: number, actual: number, gained: number }[], groups: { label: string, count: number, names: string[], top: boolean, herd: boolean, votes: number }[], gained: { nickname: string, gained: number }[], called: boolean, matched: string | null } | null} */
    this.result = null;
    this.poolName = 'majority';
    /** @type {PoolItem | null} */
    this.item = null;
    /** @type {{ label: string, ids: string[] }[]} answers grouped by spelling (the herd call's cards) */
    this.groups = [];
    /** @type {Map<string, number[]>} */
    this.herdVotes = new Map();
    /** @type {Map<string, { n: number, ix: number[] }>} what each phone has tapped so far, not locked in yet */
    this.herdDrafts = new Map();
  }

  start() { this.nextRound(); }

  get skippablePhases() { return ['mr-answer']; }

  nextRound() {
    if (this.round >= this.totalRounds) return this.gameOver();
    this.round += 1;
    const item = library.drawOne('majority', { spicy: this.spicy(), lang: this.room.settings.lang });
    this.poolName = 'majority';
    this.item = item;
    this.prompt = (item && item.text) || BUILTIN[this.round % BUILTIN.length];
    this.answers = new Map();
    this.bets = new Map();
    this.groups = [];
    this.herdVotes = new Map();
    this.herdDrafts = new Map();
    this.result = null;
    this.noHurry = false;
    this.phase = 'mr-answer';
    this.setTimer(ANSWER_MS, () => this.reveal());
    this.push();
  }

  /** @param {string} id @param {Record<string, any>} payload */
  handleSubmit(id, payload) {
    if (this.phase === 'mr-herd') {
      const groups = this.groups;
      const none = payload.none === true; // "none of them match": a call too, with nothing in it
      const pick = none ? [] : Array.isArray(payload.herd) ? payload.herd : null;
      if (!pick) return false;
      if (this.herdVotes.has(id)) return true; // a resend: it is already in
      const ix = /** @type {number[]} */ ([...new Set(pick.filter((/** @type {unknown} */ i) => Number.isInteger(i) && /** @type {number} */ (i) >= 0 && /** @type {number} */ (i) < groups.length))]);
      if (Number.isFinite(payload.draft)) {
        // Every tap, as it is made (it can arrive late or twice: the newest one counts). Nobody else sees it.
        const was = this.herdDrafts.get(id);
        if (!was || payload.draft > was.n) this.herdDrafts.set(id, { n: payload.draft, ix });
        return true;
      }
      if (!ix.length && !none) return false;
      this.herdVotes.set(id, ix);
      if (this.allIn(this.herdVotes)) return this.score();
      return this.push();
    }
    if (this.phase !== 'mr-answer') return false;
    if (this.answers.has(id)) {
      if (payload.bet === undefined) return true; // the answer again (a double tap): it is already in
      const n = payload.bet;
      if (this.bets.has(id)) return true;
      if (!Number.isInteger(n) || n < 0 || n > this.room.players.size - 1) return false;
      this.bets.set(id, n);
    } else {
      // Letters or numbers of any alphabet; nothing left (only emoji or punctuation) is turned down, and the phone told.
      const text = answerText(payload.text, 40);
      if (!text) return false;
      this.answers.set(id, text);
    }
    if (this.allIn(this.answers) && this.allIn(this.bets)) return this.reveal();
    this.betWindow();
    this.push();
  }

  /** Every answer is in: the bets get a short window instead of the rest of the clock. */
  betWindow() {
    if (this.allIn(this.answers) && this.endsAt && this.endsAt - Date.now() > BET_WINDOW_MS) {
      this.setTimer(BET_WINDOW_MS, () => this.reveal(), false);
      this.noHurry = true; // already short: "hurry" would do nothing, so phones don't offer it
    }
  }

  /** Answers grouped by spelling ("Bananas!" = "banana"): the starting point for the herd call. */
  autoGroups() {
    /** @type {Map<string, { label: string, ids: string[] }>} */
    const groups = new Map();
    for (const [id, text] of this.answers) {
      const k = groupKey(text);
      const g = groups.get(k) || { label: text, ids: [] };
      g.ids.push(id);
      groups.set(k, g);
    }
    return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || a.label.localeCompare(b.label));
  }

  /** Answers are in: if there's anything to judge, everyone picks which answers are THE HERD. */
  reveal() {
    if (this.phase !== 'mr-answer') return;
    this.noHurry = false;
    this.groups = this.autoGroups();
    /** @type {Map<string, number[]>} voter → indexes of the answers they call the herd */
    this.herdVotes = new Map();
    this.herdDrafts = new Map();
    if (this.groups.length < 2) return this.score();
    this.phase = 'mr-herd';
    this.setTimer(HERD_MS, () => this.score());
    this.push();
  }

  /** Score the round: answers voted into the herd by a majority merge into one group. */
  score() {
    if (this.phase !== 'mr-answer' && this.phase !== 'mr-herd') return;
    // Matching someone who has left pays nothing (the group still held their id, so a lone answer
    // "matched" a gone player for 200, and bets counted them too).
    const here = (/** @type {string[]} */ ids) => ids.filter((x) => this.room.players.has(x));
    const auto = (this.groups && this.groups.length ? this.groups : this.autoGroups()).map((g) => ({ ...g, ids: here(g.ids) }));
    const votes = new Map(this.herdVotes);
    // Time ran out before they pressed Lock in: the matching words they had tapped count all the same.
    // (One lone tap matches nothing with nothing: that call was never finished.)
    for (const [id, d] of this.herdDrafts) if (!votes.has(id) && d.ix.length > 1) votes.set(id, d.ix);
    const tally = auto.map((_, i) => [...votes.values()].filter((v) => v.includes(i)).length);
    const need = Math.floor(votes.size / 2) + 1;
    let herdIx = votes.size ? tally.map((n, i) => (n >= need ? i : -1)).filter((i) => i >= 0) : [];
    if (!herdIx.length && votes.size) {
      // Nobody got a majority: the most-voted answer is the herd — if there is one. A tie merges
      // nothing (merging every tied answer let everyone who voted for their own answer "match").
      const most = Math.max(...tally);
      const tops = tally.map((n, i) => (n === most ? i : -1)).filter((i) => i >= 0);
      if (most > 0 && tops.length === 1) herdIx = tops;
    }
    // An answer only leavers gave: no "×0" row. (After the count: the votes name cards by their number.)
    herdIx = herdIx.filter((i) => auto[i].ids.length);
    /** @type {{ label: string, ids: string[], herd: boolean, labels: string[], votes: number }[]} */
    const list = [];
    if (herdIx.length) {
      const ids = herdIx.flatMap((i) => auto[i].ids);
      list.push({ label: auto[herdIx[0]].label, ids, herd: true, labels: herdIx.map((i) => auto[i].label), votes: Math.max(...herdIx.map((i) => tally[i])) });
    }
    auto.forEach((g, i) => { if (g.ids.length && !herdIx.includes(i)) list.push({ label: g.label, ids: g.ids, herd: false, labels: [g.label], votes: tally[i] }); });
    list.sort((a, b) => b.ids.length - a.ids.length || Number(b.herd) - Number(a.herd));
    const biggest = list.length ? list[0].ids.length : 0;
    /** @type {{ nickname: string, gained: number }[]} */
    const gained = [];
    for (const g of list) {
      if (g.ids.length < 2) continue;
      // 100 per matching friend, +100 bonus for the (tied) biggest group.
      const pts = (g.ids.length - 1) * 100 + (g.ids.length === biggest ? 100 : 0);
      for (const id of g.ids) {
        if (this.room.players.has(id)) gained.push({ nickname: this.nick(id), gained: this.award(id, pts) }); // no "(left) +300"
      }
    }
    /** @type {{ nickname: string, bet: number, actual: number, gained: number }[]} */
    const bets = [];
    for (const [id, n] of this.bets) {
      const g = list.find((x) => x.ids.includes(id));
      const actual = g ? g.ids.length - 1 : 0;
      const won = n === actual ? this.award(id, n === 0 ? BET_ZERO_PTS : BET_PTS) : 0;
      bets.push({ nickname: this.nick(id), bet: n, actual, gained: won });
      if (won) {
        const row = gained.find((x) => x.nickname === this.nick(id));
        if (row) row.gained += won; else gained.push({ nickname: this.nick(id), gained: won });
      }
    }
    this.result = {
      bets,
      groups: list.map((g) => ({
        label: g.labels.join(' = '),
        count: g.ids.length,
        names: g.ids.map((id) => this.nick(id)),
        top: g.ids.length === biggest && biggest > 1,
        herd: g.herd,
        votes: g.votes,
      })),
      gained,
      // For the phones: was there a herd call, and which answers did the room match?
      called: votes.size > 0,
      matched: herdIx.length > 1 ? list.filter((g) => g.herd).map((g) => g.labels.join(' = '))[0] : null,
    };
    this.phase = 'mr-reveal';
    this.setTimer(REVEAL_MS, () => this.nextRound(), false);
    this.push();
  }

  /** @param {string} id */
  onPlayerLeft(id) {
    // What they sent goes with them ("3 / 2 answers in", a bet paid to "(left)", a vote from nobody). The
    // herd call's cards stay as they are: phones have them on screen, by number.
    this.answers.delete(id); this.bets.delete(id); this.herdVotes.delete(id); this.herdDrafts.delete(id);
    if (this.phase === 'mr-answer' && this.room.players.size && this.allIn(this.answers) && this.allIn(this.bets)) this.reveal();
    else if (this.phase === 'mr-answer' && this.room.players.size) this.betWindow(); // the last answer left with them
    else if (this.phase === 'mr-herd' && this.room.players.size && this.allIn(this.herdVotes)) this.score();
  }

  hostView() {
    if (this.phase === 'mr-herd') {
      return { prompt: this.prompt, answers: (this.groups || []).map((g) => g.label), judgedCount: this.herdVotes.size, totalPlayers: this.room.players.size,
        waitingOn: [...this.room.players.values()].filter((p) => p.connected && !this.herdVotes.has(p.id)).map((p) => p.nickname) };
    }
    if (this.phase === 'mr-answer') {
      return { prompt: this.prompt, submittedCount: this.answers.size, betCount: this.bets.size, totalPlayers: this.room.players.size };
    }
    return { prompt: this.prompt, result: this.result };
  }

  /** @param {string} id */
  playerOnly(id) {
    if (this.phase === 'mr-herd') {
      const groups = this.groups;
      const mine = groups.findIndex((g) => g.ids.includes(id));
      return {
        gameState: { prompt: this.prompt, answers: groups.map((g) => g.label) },
        you: { mine, herdVoted: this.herdVotes.has(id), herd: this.herdVotes.get(id) || null, draft: (this.herdDrafts.get(id) || { ix: [] }).ix },
      };
    }
    if (this.phase === 'mr-answer') {
      return {
        gameState: { prompt: this.prompt, maxBet: this.room.players.size - 1 },
        you: { submitted: this.answers.has(id), answer: this.answers.get(id) || null, bet: this.bets.has(id) ? this.bets.get(id) : null },
      };
    }
    const mine = this.answers.get(id);
    const g = mine && this.result ? this.result.groups.find((x) => x.names.includes(this.nick(id))) : null;
    return {
      gameState: { prompt: this.prompt, result: this.result },
      you: { answer: mine || null, matched: g ? g.count - 1 : 0, bet: this.bets.has(id) ? this.bets.get(id) : null },
    };
  }
}

MajorityGame.meta = {
  id: 'majority',
  /** Anyone can act on any screen: phones may join mid-game (core/rooms.js join, todo 3.4). */
  lateJoin: true,
  name: 'Campfire Consensus',
  blurb: 'Answer what you think everyone else will. Matching the herd pays.',
  minPlayers: 3,
};
MajorityGame.normalize = normalize;
MajorityGame.groupKey = groupKey;

module.exports = MajorityGame;

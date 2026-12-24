/*
 * "Cabin Superlatives" — everyone votes which player best fits the prompt.
 * You score by voting with the crowd. AGPLv3 — see LICENSE.
 */
'use strict';

const { BaseGame } = require('./base');
const library = require('./library');

const BUILTIN = [
  'Who is most likely to get lost on a hiking trail?',
  'Who is most likely to survive a zombie apocalypse?',
  'Who is most likely to accidentally become famous?',
  'Who is most likely to eat the last snack without asking?',
  'Who is most likely to adopt way too many pets?',
  'Who is most likely to fall asleep first tonight?',
  'Who is most likely to win a staring contest with a moose?',
  'Who is most likely to start a conversation with a stranger?',
  'Who is most likely to cry at a commercial?',
  'Who is most likely to forget their own birthday?',
  'Who is most likely to become a millionaire?',
  'Who is most likely to get kicked out of a library?',
  'Who is most likely to bring way too much luggage?',
  'Who is most likely to burn the toast?',
  'Who is most likely to talk their way out of a speeding ticket?',
  'Who is most likely to secretly be a superhero?',
  'Who is most likely to fall into the lake fully clothed?',
  'Who is most likely to win a reality TV show?',
  'Who is most likely to reply to a text three days later?',
  'Who is most likely to know every word of a cheesy song?',
  'Who is most likely to get scared by their own reflection?',
  'Who is most likely to build a raft and sail away?',
  'Who is most likely to befriend a raccoon?',
  'Who is most likely to win at board games and gloat about it?',
  'Who is most likely to take 200 photos of one sunset?',
  'Who is most likely to argue with a GPS?',
  'Who is most likely to start a band?',
  'Who is most likely to eat something off the floor?',
  'Who is most likely to plan the whole trip in a spreadsheet?',
  'Who is most likely to laugh at the worst possible moment?',
];

const VOTE_MS = parseInt(process.env.RUMPUS_ML_VOTE_MS || '25000', 10);
const REVEAL_MS = parseInt(process.env.RUMPUS_REVEAL_MS || '7000', 10);

class MostLikelyGame extends BaseGame {
  /** @param {Room} room @param {() => void} push */
  constructor(room, push) {
    super(room, push);
    this.totalRounds = this.rounds(10);
    this.prompt = '';
    this.spicyRound = false;
    /** @type {Map<string, string>} voter → target */
    this.votes = new Map();
    /** @type {{ tally: { id: string, nickname: string, votes: number, voters: string[] }[], winners: string[], topIds: string[], gained: { nickname: string, gained: number }[] } | null} */
    this.result = null;
    this.poolName = 'mostlikely';
    /** @type {PoolItem | null} */
    this.item = null;
    /** @type {Map<string, number>} voter → points this round */
    this.gainedBy = new Map();
  }

  start() { this.nextRound(); }

  get skippablePhases() { return ['ml-vote']; }

  nextRound() {
    if (this.round >= this.totalRounds) return this.gameOver();
    this.round += 1;
    const item = library.drawOne('mostlikely', { spicy: this.spicy(), lang: this.room.settings.lang });
    this.poolName = 'mostlikely';
    this.item = item;
    this.prompt = (item && item.text) || BUILTIN[this.round % BUILTIN.length];
    this.spicyRound = !!(item && item.a);
    this.votes = new Map();
    this.result = null;
    this.phase = 'ml-vote';
    this.setTimer(VOTE_MS, () => this.reveal());
    this.push();
  }

  /** Is this player's vote in, for someone who can still be picked? Someone can turn 🙈 shy (or stop being
   * votable because a newcomer joined, see targetIds) after a vote for them: that vote no longer counts and
   * its voter gets the ballot back. @param {string} id */
  hasVoted(id) {
    const t = this.votes.get(id);
    return t !== undefined && this.targetable(t);
  }

  everyoneVoted() {
    return this.allIn({ has: (id) => this.hasVoted(id) });
  }

  /** @param {string} id @param {Record<string, any>} payload @returns {boolean | void} `false` = turned down */
  handleSubmit(id, payload) {
    if (this.phase !== 'ml-vote' || this.hasVoted(id)) return;
    // `q`: which prompt the tap was made on. One still on its way when the room skips it isn't for the next.
    if (payload.q !== undefined && payload.q !== `${this.round}.${this.skipSeq}`) return false;
    // A player id is a string: String() of a crafted object ({toString: 1}) threw, and the TV showed
    // "Something went wrong" for as long as a phone kept sending it.
    const target = payload.target;
    if (typeof target !== 'string' || !this.targetable(target)) return false;
    this.votes.set(id, target);
    if (this.everyoneVoted()) this.reveal();
    else this.push();
  }

  reveal() {
    if (this.phase !== 'ml-vote') return;
    this.votes = new Map([...this.votes].filter(([v]) => this.hasVoted(v)));
    /** @type {Map<string, number>} */
    const tally = new Map();
    for (const t of this.votes.values()) tally.set(t, (tally.get(t) || 0) + 1);
    const max = Math.max(0, ...tally.values());
    // A crowd needs at least two votes on one name: an even 1/1/1 split (or everyone voting for
    // themselves) isn't agreeing with anyone, so it scores nobody.
    const top = [...tally.entries()].filter(([, n]) => n === max && max >= 2).map(([t]) => t);
    const topSet = new Set(top);
    /** @type {{ nickname: string, gained: number }[]} */
    const gained = [];
    this.gainedBy = new Map(); // what each voter really got (×2/×3 later): the phone shows it
    for (const [voter, t] of this.votes) {
      if (topSet.has(t)) {
        const g = this.award(voter, 100);
        this.gainedBy.set(voter, g);
        gained.push({ nickname: this.nick(voter), gained: g });
      }
    }
    this.result = {
      tally: [...tally.entries()]
        .map(([t, n]) => ({ id: t, nickname: this.nick(t), votes: n, voters: [...this.votes].filter(([, x]) => x === t).map(([v]) => this.nick(v)) }))
        .sort((a, b) => b.votes - a.votes),
      winners: top.map((t) => this.nick(t)),
      topIds: top,
      gained,
    };
    this.phase = 'ml-reveal';
    this.setTimer(REVEAL_MS, () => this.nextRound(), false);
    this.push();
  }

  /** @param {string} id */
  onPlayerLeft(id) {
    if (this.phase !== 'ml-vote') return;
    let freed = false;
    for (const [v, t] of this.votes) {
      if (v === id || t === id) { this.votes.delete(v); if (v !== id) freed = true; }
    }
    if (this.room.players.size && this.everyoneVoted()) this.reveal();
    else if (freed) this.push(); // their pick left: those phones get the ballot back to vote again
  }

  targets() {
    return this.targetIds().map((id) => ({ id, nickname: this.nick(id) }));
  }

  hostView() {
    if (this.phase === 'ml-vote') {
      return { prompt: this.prompt, votedCount: this.playerIds().filter((id) => this.hasVoted(id)).length, totalPlayers: this.room.players.size };
    }
    return { prompt: this.prompt, result: this.result };
  }

  /** @param {string} id */
  playerOnly(id) {
    if (this.phase === 'ml-vote') {
      return { gameState: { prompt: this.prompt, targets: this.targets() }, you: { voted: this.hasVoted(id) } };
    }
    const mine = this.votes.get(id);
    return {
      gameState: { prompt: this.prompt, result: this.result },
      you: { withCrowd: mine != null && !!this.result && this.result.topIds.includes(mine), picked: mine != null, gained: this.gainedBy.get(id) || 0 },
    };
  }
}

MostLikelyGame.meta = {
  id: 'mostlikely',
  /** Anyone can act on any screen: phones may join mid-game (core/rooms.js join, todo 3.4). */
  lateJoin: true,
  name: 'Cabin Superlatives',
  blurb: 'Vote which friend fits the prompt. Score by agreeing with the crowd.',
  minPlayers: 3,
  endBelow: 3, // with 2 left it plays itself (the only card wins, each can deduce the other, a guaranteed date)
};

module.exports = MostLikelyGame;

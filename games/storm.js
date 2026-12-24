/*
 * "Storm Watch" — a hidden-role strategy game (design: docs/design/strategy-game-plan.md).
 * A storm is coming; the cottage needs five chores done, but some guests are raccoons in
 * disguise. Leaders pick crews, everyone votes, crews secretly help or sabotage. An event deck
 * bends every chore's rules; random roles change who knows what. Nobody is ever eliminated.
 * Original story, roles, events and names (the mission-vote structure is a genre staple).
 * AGPLv3 — see LICENSE.
 */
'use strict';

const { BaseGame } = require('./base');

const env = (/** @type {string} */ k, /** @type {number} */ d) => Number(process.env[k] || d);
const ROLES_MS = env('RUMPUS_ST_ROLES_MS', 20000);
const TALK_MS = env('RUMPUS_ST_TALK_MS', 60000);
const VOTE_MS = env('RUMPUS_ST_VOTE_MS', 20000);
const VOTE_SHOW_MS = env('RUMPUS_ST_VOTE_SHOW_MS', 5000);
const CREW_MS = env('RUMPUS_ST_CREW_MS', 20000);
const CARD_MS = env('RUMPUS_ST_CARD_MS', 1600);
const ACCUSE_MS = env('RUMPUS_ST_ACCUSE_MS', 25000);
const FINAL_MS = env('RUMPUS_ST_FINAL_MS', 9000);

const WIN = 500, ACCUSE_RIGHT = 100, UNSEEN = 200, LUCKY = 100, UNMASK = 150;

/** @typedef {'cottager' | 'lookout' | 'handyman' | 'snoop' | 'raccoon' | 'sly'} RoleId */
/** @type {Record<RoleId, { name: string, side: 'cottage' | 'raccoon', desc: string }>} */
const ROLES = {
  cottager: { name: 'Cottager', side: 'cottage', desc: 'Get {need} chores done before the storm. Find the raccoons.' },
  lookout: { name: 'Lookout', side: 'cottage', desc: 'You saw two guests sneaking around the bins: one of them is a raccoon. Careful — if the cottage wins, the raccoons get one guess at who you are to steal it.' },
  handyman: { name: 'Handyman', side: 'cottage', desc: 'Once per game, on a crew, you can Fix It: one sabotage is cancelled.' },
  snoop: { name: 'Snoop', side: 'cottage', desc: 'Once per game, after a chore, peek at one crew member’s card.' },
  raccoon: { name: 'Raccoon', side: 'raccoon', desc: 'Ruin {need} chores (or let the storm win). You know the other raccoons. Once per game: Double Trouble — one sabotage that counts twice and can’t be fixed. Lose? Unmask the Lookout to steal the win.' },
  sly: { name: 'Sly Raccoon', side: 'raccoon', desc: 'A raccoon the Lookout can’t spot. Ruin {need} chores; Double Trouble once per game; unmask the Lookout to steal a loss.' },
};

/** @typedef {'big' | 'thunder' | 'outage' | 'bonfire' | 'bear' | 'lucky' | 'leaky' | 'calm' | 'wind' | 'cold'} EventId */
/** @type {Record<EventId, { name: string, desc: string }>} */
const EVENTS = {
  big: { name: 'Big Chore', desc: 'It takes two sabotages to ruin this one (one, if the crew is just two).' },
  thunder: { name: 'Thunder', desc: 'One extra pair of hands on the crew.' },
  outage: { name: 'Power Outage', desc: 'In the dark: only the vote totals are shown.' },
  bonfire: { name: 'Bonfire', desc: 'The leader secretly sees one crew card.' },
  bear: { name: 'Bear Sighting', desc: 'Nobody from the last crew may go.' },
  lucky: { name: 'Lucky Loon', desc: 'If it gets done, the crew earns +100 each.' },
  leaky: { name: 'Leaky Canoe', desc: 'If it gets ruined, the storm meter rises too.' },
  calm: { name: 'Calm Evening', desc: 'Nothing strange tonight… or is there?' },
  wind: { name: 'Second Wind', desc: 'If this crew is voted down, the storm meter doesn’t rise (once per chore).' },
  cold: { name: 'Cold Snap', desc: 'Everyone wants to get inside: less time to talk.' },
};
const CHORES = ['Stack the woodpile', 'Pull the canoes up the shore', 'Fix the generator', 'Tie down the dock', 'Board up the windows', 'Bring in the laundry', 'Clear the eavestroughs', 'Light the lanterns'];

const WORDS = ['no', 'one', 'two', 'three', 'four'];

/** Crew size per chore for n players (a longer game's extra chores need the biggest crews again).
 * @param {number} n @param {number} [chores] */
function crewSizes(n, chores = 5) {
  const t = n <= 4 ? [2, 2, 2, 3, 3] : n === 5 ? [2, 3, 2, 3, 3] : n === 6 ? [2, 3, 4, 3, 4] : n === 7 ? [2, 3, 3, 4, 4] : [3, 4, 4, 5, 5];
  return [...t, ...t.slice(3)].slice(0, chores).map((x) => Math.min(x, n - 1));
}

/** The role deck for n players (shuffled onto them by the game). @param {number} n @returns {RoleId[]} */
function roleDeck(n) {
  // Balance (playtests: the cottage won far too often): a raccoon per ~3 players.
  const raccoons = n <= 4 ? 1 : n <= 7 ? 2 : 3;
  /** @type {RoleId[]} */
  const bad = n >= 6 ? ['sly', ...Array(raccoons - 1).fill('raccoon')] : Array(raccoons).fill('raccoon');
  /** @type {RoleId[]} */
  const good = ['lookout'];
  if (n >= 5) good.push('handyman');
  if (n >= 6) good.push('snoop');
  while (good.length + bad.length < n) good.push('cottager');
  return [...good, ...bad];
}

class StormGame extends BaseGame {
  /** @param {Room} room @param {() => void} push */
  constructor(room, push) {
    super(room, push);
    this.doubleFinal = false; // points come from winning, not from rounds
    /** @type {Map<string, string>} everyone dealt in, by name: screens still name someone who left */
    this.names = new Map(this.playerIds().map((id) => [id, super.nick(id)]));
    const ids = this.rng.shuffle(this.playerIds());
    const deck = this.rng.shuffle(roleDeck(ids.length));
    /** @type {Map<string, RoleId>} */
    this.roles = new Map(ids.map((id, i) => [id, deck[i]]));
    /** @type {string[]} seat order (leaders rotate) */
    this.seats = this.rng.shuffle(this.playerIds());
    this.totalRounds = this.rounds(5);
    /** Chores either side needs: more than half. */
    this.need = Math.floor(this.totalRounds / 2) + 1;
    this.sizes = crewSizes(ids.length, this.totalRounds);
    /** @type {(boolean | null)[]} */
    this.chores = Array(this.totalRounds).fill(null);
    this.choreNames = this.rng.shuffle([...CHORES]).slice(0, this.totalRounds);
    /** @type {EventId[]} */
    this.events = this.rng.shuffle(/** @type {EventId[]} */ (Object.keys(EVENTS)));
    this.leaderIdx = 0;
    this.storm = 0; // crews voted down in a row
    /** @type {EventId} */
    this.event = 'calm';
    /** @type {string[]} */
    this.crew = [];
    /** @type {string[]} */
    this.lastCrew = [];
    /** @type {Map<string, boolean>} */
    this.votes = new Map();
    /** @type {Map<string, 'help' | 'sabotage' | 'double'>} */
    this.cards = new Map();
    /** @type {Set<string>} players who already used their one-off power */
    this.used = new Set();
    /** @type {string | null} who used Fix It on this chore */
    this.fixedBy = null;
    /** @type {Map<string, string>} snooper → private result text */
    this.peeks = new Map();
    /** @type {{ crew: string[], cards: Map<string, 'help' | 'sabotage' | 'double'> } | null} the last played chore (Snoop) */
    this.lastPlayed = null;
    /** when the last card of the current reveal has flipped (until then nobody is told the result) */
    this.flipAt = 0;
    /** @type {NodeJS.Timeout | null} */
    this.flipTimer = null;
    /** @type {(() => void) | null} what the chore being revealed does once its cards have flipped */
    this.fate = null;
    /** @type {Record<string, number>} points earned during play (Lucky Loon), shown on the end screen */
    this.playGains = {};
    /** @type {Set<string>} */
    this.ready = new Set();
    /** @type {Map<string, string>} */
    this.accusations = new Map();
    /** @type {{ ok: boolean, cards: ('help' | 'sabotage' | 'double')[], fixed: boolean, needed: number, index: number } | null} */
    this.reveal = null;
    /** @type {'cottage' | 'raccoon' | null} */
    this.winner = null;
    /** The chore whose Second Wind was used already (-1: none). */
    this.windSpent = -1;
    /** Second Wind spared the crew just voted down (the storm meter stayed where it was). */
    this.spared = false;
    this.winReason = '';
    /** Lookout's sighting: two guests, one of them a (non-Sly) raccoon — a lead, not an answer. */
    const lookoutId = ids.find((id) => this.roles.get(id) === 'lookout') || null;
    const seen = this.rng.shuffle(ids.filter((id) => this.roles.get(id) === 'raccoon'))[0] || null;
    const decoy = this.rng.shuffle(ids.filter((id) => this.side(id) === 'cottage' && id !== lookoutId))[0] || null;
    /** @type {string[]} */
    this.sighting = this.rng.shuffle([seen, decoy].filter((x) => x !== null).map(String));
    this.lookoutId = lookoutId;
    // The Lookout keeps the two names they saw, even if one of them leaves (dropping the decoy's name
    // turned the lead into a certainty).
    /** @type {string[]} */
    this.sightingNames = this.sighting.map((x) => this.nick(x));
    /** @type {Map<string, string>} raccoon → who they think the Lookout is (only if the cottage won) */
    this.unmask = new Map();
    /** @type {Map<string, string>} private hunch (todo 3.3): who each player suspects, revealed at the end */
    this.hunches = new Map();
    /** @type {string | null} who played Double Trouble on this chore */
    this.doubledBy = null;
    this.stolen = false;
    /** @type {Record<string, number>} */
    this.finalGains = {};
    this.approved = false;
  }

  /** How many chores decide the game, in words. @param {boolean} [cap] */
  needWord(cap = false) { const w = WORDS[this.need] || String(this.need); return cap ? w[0].toUpperCase() + w.slice(1) : w; }
  /** @param {string} id */
  nick(id) { return this.names.get(id) || super.nick(id); }
  /** @param {string} id */
  side(id) { const r = this.roles.get(id); return r ? ROLES[r].side : 'cottage'; }
  leader() { return this.seats[this.leaderIdx % this.seats.length]; }
  chore() { return this.chores.findIndex((c) => c === null); }
  crewSize() {
    const base = this.sizes[Math.max(0, this.chore())] || 2;
    return Math.min(this.room.players.size - 1, base + (this.event === 'thunder' ? 1 : 0));
  }

  start() {
    this.phase = 'st-roles';
    this.setTimer(ROLES_MS, () => this.nextChore());
    this.push();
  }

  nextChore() {
    if (this.winner) return this.toAccuse();
    this.round = this.chore() + 1;
    // By chore only: a voted-down crew used to re-roll the event (a free pass on a bad one, Second Wind).
    this.event = this.events[(this.round - 1) % this.events.length];
    this.crew = [];
    this.votes = new Map();
    this.cards = new Map();
    this.fixedBy = null;
    this.doubledBy = null;
    this.reveal = null;
    // Skip leaders who left.
    for (let k = 0; k < this.seats.length && !this.room.players.has(this.leader()); k++) this.leaderIdx++;
    this.phase = 'st-talk';
    this.setTimer(this.event === 'cold' ? TALK_MS * 0.66 : TALK_MS, () => this.autoCrew());
    this.push();
  }

  /** The talk timer ran out: the leader's crew is filled at random. */
  autoCrew() {
    if (this.phase !== 'st-talk') return;
    const pool = this.rng.shuffle(this.allowed());
    this.pickCrew(this.leader(), pool.slice(0, this.crewSize()));
  }

  /** Who may go on this chore's crew. */
  allowed() {
    const ids = this.playerIds();
    if (this.event !== 'bear') return ids;
    const ok = this.rested();
    return ok.length >= this.crewSize() ? ok : ids; // never an impossible crew
  }

  /** Everyone who wasn't on the last crew. */
  rested() { return this.playerIds().filter((id) => !this.lastCrew.includes(id)); }

  /** The event as the screens tell it (a Bear Sighting that can't bar anyone says so). */
  eventView() {
    const e = { id: this.event, ...EVENTS[this.event] };
    if (this.event === 'bear' && this.rested().length < this.crewSize()) e.desc = 'The last crew should stay in, but too few others are left: anyone may go.';
    return e;
  }

  /** @param {string} id @param {string[]} crew */
  pickCrew(id, crew) {
    if (this.phase !== 'st-talk' || id !== this.leader()) return;
    const ok = new Set(this.allowed());
    const uniq = [...new Set(crew)].filter((x) => ok.has(x));
    if (uniq.length !== this.crewSize()) return;
    this.crew = uniq;
    this.phase = 'st-vote';
    this.setTimer(VOTE_MS, () => this.countVotes());
    this.push();
  }

  countVotes() {
    if (this.phase !== 'st-vote') return;
    // A missing vote counts as yes (the leader's call stands unless the room objects).
    for (const id of this.playerIds()) if (!this.votes.has(id)) this.votes.set(id, true);
    const yes = [...this.votes.values()].filter(Boolean).length;
    const approved = yes > this.votes.size / 2;
    this.phase = 'st-votes';
    this.approved = approved;
    this.spared = false;
    if (!approved) {
      // Second Wind spares one vote-down per chore. (The event stays with the chore now, so "every
      // time" meant a Second Wind chore could be voted down forever: the storm never came.)
      if (this.event === 'wind' && this.windSpent !== this.chore()) { this.windSpent = this.chore(); this.spared = true; }
      else this.storm += 1;
      if (this.storm >= 3) { this.winner = 'raccoon'; this.winReason = 'The room argued too long — the storm hit an unprepared cottage.'; }
    }
    this.setTimer(VOTE_SHOW_MS, () => (approved ? this.toCrew() : this.passLeader()), false);
    this.push();
  }

  passLeader() {
    this.applyFate();
    this.leaderIdx++;
    if (this.winner) return this.toAccuse();
    this.nextChore();
  }

  /** Every crew member still around has played a card. */
  cardsIn() { const here = this.waitingIds(); return this.crew.every((c) => this.cards.has(c) || !here.includes(c)); }

  toCrew() {
    this.storm = 0;
    this.phase = 'st-crew';
    // The whole crew left during the vote: nobody to wait for.
    if (!this.crew.some((c) => this.room.players.has(c))) return this.playChore();
    this.setTimer(CREW_MS, () => this.playChore());
    this.push();
  }

  playChore() {
    if (this.phase !== 'st-crew') return;
    for (const id of this.crew) if (!this.cards.has(id)) this.cards.set(id, 'help'); // left / slow → helps
    const cards = this.rng.shuffle([...this.cards.values()]);
    // Double Trouble counts as two sabotages and can't be fixed; Fix It cancels one plain one.
    const plain = cards.filter((c) => c === 'sabotage').length;
    const doubles = cards.filter((c) => c === 'double').length;
    const fixed = !!this.fixedBy && plain > 0;
    const sabotage = plain - (fixed ? 1 : 0) + doubles * 2;
    const needed = this.event === 'big' && this.crew.length >= 3 ? 2 : 1;
    const ok = sabotage < needed;
    const i = this.chore();
    this.chores[i] = ok;
    // Lucky Loon points and the Leaky Canoe's storm come when the last card has flipped: given at
    // once, the scores and the storm meter told every screen the chore's fate before the cards did.
    // The bonfire's card too: the leader's phone told it while the TV's cards were still flipping.
    const crew = [...this.crew], event = this.event;
    /** @type {(() => void) | null} */
    let bonfire = null;
    this.fate = () => {
      if (bonfire) bonfire();
      if (ok && event === 'lucky') for (const id of crew) if (this.room.players.has(id)) this.playGains[id] = (this.playGains[id] || 0) + this.award(id, LUCKY);
      if (!ok && event === 'leaky') this.storm = Math.min(2, this.storm + 1);
    };
    this.lastCrew = [...this.crew];
    this.lastPlayed = { crew: [...this.crew], cards: new Map(this.cards) };
    // Bonfire: the leader privately sees one crew card.
    // (Never the leader's own card — they know it — and a Snoop's earlier result is kept, not replaced.)
    const others = this.crew.filter((x) => x !== this.leader() && this.room.players.has(x));
    if (this.event === 'bonfire' && others.length) {
      const who = this.rng.shuffle(others)[0], leader = this.leader(), card = this.cards.get(who);
      bonfire = () => this.addPeek(leader, `🔥 By the bonfire you saw ${this.nick(who)} play ${card === 'help' ? 'HELP' : 'SABOTAGE'}.`);
    }
    this.reveal = { ok, cards, fixed, needed, index: i };
    const done = this.chores.filter((c) => c === true).length, ruined = this.chores.filter((c) => c === false).length;
    if (done >= this.need) { this.winner = 'cottage'; this.winReason = `${this.needWord(true)} chores done — the cottage is ready for the storm!`; }
    else if (ruined >= this.need) { this.winner = 'raccoon'; this.winReason = `${this.needWord(true)} chores ruined — the raccoons are feasting in the wreckage.`; }
    this.phase = 'st-reveal';
    // The cards flip one by one on the TV: nobody (phones, the board, the narrator) learns the result
    // before the last one is over. Then everyone is told.
    this.flipAt = Date.now() + CARD_MS * cards.length;
    if (this.flipTimer) clearTimeout(this.flipTimer);
    this.flipTimer = setTimeout(() => { this.flipTimer = null; if (!this.destroyed && this.phase === 'st-reveal') { this.applyFate(); this.push(); } }, CARD_MS * cards.length + 50);
    this.setTimer(CARD_MS * (cards.length + 2), () => this.passLeader(), false);
    this.push();
  }

  /** Has the current reveal's last card flipped? (Always true outside a reveal.) */
  flipped() { return this.phase !== 'st-reveal' || Date.now() >= this.flipAt; }

  /** The revealed chore's points / storm (once; also when the reveal is skipped). */
  applyFate() { const f = this.fate; this.fate = null; if (f) f(); }

  /** A private line for one player's phone, added to what they already know. @param {string} id @param {string} text */
  addPeek(id, text) {
    const had = this.peeks.get(id);
    this.peeks.set(id, had ? `${had} ${text}` : text);
  }

  destroy() {
    super.destroy();
    if (this.flipTimer) clearTimeout(this.flipTimer);
  }

  /** Raccoons hunt the Lookout when the cottage won (and the Lookout is still here to be named). */
  huntOn() { return this.winner === 'cottage' && !!this.lookoutId && this.room.players.has(this.lookoutId); }
  /** @param {string} id */
  hunting(id) { return this.huntOn() && this.side(id) === 'raccoon'; }
  accuseDone() { return this.waitingIds().every((id) => this.accusations.has(id) || this.unmask.has(id)); }

  toAccuse() {
    this.phase = 'st-accuse';
    this.setTimer(ACCUSE_MS, () => this.final());
    this.push();
  }

  final() {
    if (this.phase !== 'st-accuse') return;
    // The raccoons' last chance: if most of them named the Lookout, they steal the win.
    if (this.winner === 'cottage' && this.lookoutId && this.unmask.size) {
      // A real majority of the raccoons still here (a tie isn't one; staying silent is a "no").
      const right = [...this.unmask.values()].filter((w) => w === this.lookoutId).length;
      const raccoons = this.playerIds().filter((id) => this.side(id) === 'raccoon').length;
      if (right * 2 > raccoons) {
        this.winner = 'raccoon';
        this.stolen = true;
        this.winReason = `The raccoons sniffed out the Lookout (${this.nick(this.lookoutId)}) and stole the win!`;
      }
    }
    /** @type {Record<string, number>} */
    const g = { ...this.playGains }; // Lucky Loon points count in the end screen's "+gained" too
    const add = (/** @type {string} */ id, /** @type {number} */ n) => { g[id] = (g[id] || 0) + this.award(id, n); };
    for (const id of this.playerIds()) if (this.side(id) === this.winner) add(id, WIN);
    if (this.stolen) for (const id of this.unmask.keys()) if (this.unmask.get(id) === this.lookoutId) add(id, UNMASK);
    // Only the cottage's accusations unmask a raccoon (a raccoon naming an ally mustn't cost them UNSEEN).
    const accused = new Set([...this.accusations].filter(([by]) => this.side(by) === 'cottage').map(([, who]) => who));
    for (const [by, who] of this.accusations) if (this.side(who) === 'raccoon' && this.side(by) === 'cottage') add(by, ACCUSE_RIGHT);
    for (const id of this.playerIds()) if (this.side(id) === 'raccoon' && !accused.has(id)) add(id, UNSEEN);
    this.finalGains = g;
    this.phase = 'st-final';
    this.setTimer(FINAL_MS, () => this.gameOver(), false);
    this.push();
  }

  /** @param {string} id @param {Record<string, any>} payload @returns {void | boolean} `false` = turned down */
  handleSubmit(id, payload) {
    if (this.phase === 'st-roles' && payload.ready) {
      this.ready.add(id);
      if (this.allIn(this.ready)) this.nextChore(); else this.push();
    } else if (this.phase === 'st-talk' && Array.isArray(payload.crew)) {
      this.pickCrew(id, payload.crew.filter((/** @type {unknown} */ x) => typeof x === 'string'));
      // Turned down (someone left as Send was tapped): say so, or the phone shows it as sent.
      if (this.phase === 'st-talk' && id === this.leader()) return false;
    } else if (this.phase === 'st-vote' && typeof payload.vote === 'boolean' && !this.votes.has(id)) {
      this.votes.set(id, payload.vote);
      if (this.allIn(this.votes)) this.countVotes(); else this.push();
    } else if (this.phase === 'st-crew' && this.crew.includes(id) && !this.cards.has(id) && (payload.card === 'help' || payload.card === 'sabotage')) {
      // Cottagers can only help; that's what makes a sabotage card a clue.
      const raccoon = this.side(id) === 'raccoon';
      const dbl = raccoon && payload.card === 'sabotage' && payload.double && !this.used.has(id);
      if (dbl) { this.used.add(id); this.doubledBy = id; }
      this.cards.set(id, !raccoon ? 'help' : dbl ? 'double' : payload.card);
      if (payload.fix && this.roles.get(id) === 'handyman' && !this.used.has(id)) { this.used.add(id); this.fixedBy = id; }
      if (this.cardsIn()) this.playChore(); else this.push();
    } else if (this.phase === 'st-talk' && typeof payload.hunch === 'string' && id !== this.leader()) {
      // A private hunch while the leader picks: any other player, changeable, shown at the very end.
      const who = payload.hunch;
      if (who === id || !this.room.players.has(who)) return void this.push(); // re-enable the phone's buttons
      this.hunches.set(id, who);
      this.push();
    } else if (typeof payload.snoop === 'string' && this.roles.get(id) === 'snoop' && !this.used.has(id) && this.lastPlayed && this.lastPlayed.crew.includes(payload.snoop) && this.canSnoopNow()) {
      const who = payload.snoop;
      this.used.add(id);
      this.addPeek(id, `🔍 You snooped: ${this.nick(who)} played ${this.lastPlayed.cards.get(who) === 'help' ? 'HELP' : 'SABOTAGE'}.`);
      this.push();
    } else if (this.phase === 'st-accuse' && typeof payload.accuse === 'string' && !this.accusations.has(id) && !this.unmask.has(id)) {
      // (Payloads are checked for type: a crafted {toString: 1} used to throw and show the glitch banner.)
      const who = payload.accuse;
      if (who === id || !this.room.players.has(who)) return false; // (they may have just left: pick again)
      // The cottage won: raccoons don't accuse, they try to unmask the Lookout.
      if (this.hunting(id)) this.unmask.set(id, who); else this.accusations.set(id, who);
      if (this.accuseDone()) this.final(); else this.push();
    } else if (typeof payload.snoop === 'string' && !this.used.has(id)) return false; // too late for this chore: the power isn't spent
  }

  /** When the Snoop may look at the last chore's cards: once they have flipped, until the next vote. */
  canSnoopNow() { return this.phase === 'st-talk' || (this.phase === 'st-reveal' && this.flipped()); }

  /** The side with nobody left, if one is empty (the other side wins). */
  sideGone() {
    const sides = new Set(this.playerIds().map((id) => this.side(id)));
    if (!sides.size) return null;
    return !sides.has('raccoon') ? 'cottage' : !sides.has('cottage') ? 'raccoon' : null;
  }

  /** One side is gone: the game can't go on (every chore would just pass, or nobody could stop the
   * raccoons), so it ends now instead of minutes of empty votes and an accusation of nobody. */
  endEarly(/** @type {'cottage' | 'raccoon'} */ winner) {
    if (this.flipTimer) { clearTimeout(this.flipTimer); this.flipTimer = null; this.applyFate(); }
    this.clearTimer();
    this.winner = winner;
    this.winReason = winner === 'cottage' ? 'The raccoons ran off into the storm — the cottage wins!' : 'Every cottager fled — the raccoons have the place to themselves!';
    this.phase = 'st-accuse';
    this.final();
  }

  /** @param {string} id */
  onPlayerLeft(id) {
    if (this.phase !== 'st-final' && this.phase !== 'st-accuse' && this.room.players.size) {
      const gone = this.sideGone();
      if (gone) return this.endEarly(gone);
    }
    // What a leaver said stops counting: a raccoon who named the Lookout and left still made 1 of 2
    // raccoons a "majority" (1 right vs 1 raccoon still here) and stole the cottage's win; a gone
    // cottager's accusation still cost a raccoon the unseen bonus; a gone voter still voted.
    if (this.phase !== 'st-final') { this.votes.delete(id); this.unmask.delete(id); this.accusations.delete(id); this.hunches.delete(id); }
    if (this.phase === 'st-talk' && id === this.leader()) { this.leaderIdx++; this.nextChore(); return; }
    if (this.phase === 'st-roles' && this.room.players.size && this.allIn(this.ready)) this.nextChore();
    else if (this.phase === 'st-vote' && this.room.players.size && this.allIn(this.votes)) this.countVotes();
    else if (this.phase === 'st-crew' && this.cardsIn()) this.playChore();
    else if (this.phase === 'st-accuse' && this.room.players.size && this.accuseDone()) this.final();
  }

  // --- views ------------------------------------------------------------------

  boardView() {
    const flipped = this.flipped();
    // The chore on screen: the one being revealed (not the next), and none once the game is decided.
    const over = this.phase === 'st-accuse' || this.phase === 'st-final';
    const i = this.phase === 'st-reveal' && this.reveal ? this.reveal.index : over ? -1 : this.chore();
    return {
      // Mid-reveal the board doesn't show the chore's fate yet (the cards are still flipping).
      chores: flipped || !this.reveal ? this.chores : this.chores.map((c, k) => (k === /** @type {{ index: number }} */ (this.reveal).index ? null : c)),
      choreNames: this.choreNames, choreIndex: i,
      storm: this.storm, leader: this.nick(this.leader()), crewSize: this.crewSize(),
      event: this.eventView(),
      crew: this.crew.map((id) => this.nick(id)),
      seats: this.seats.filter((id) => this.room.players.has(id)).map((id) => this.nick(id)),
      raccoons: this.roleDeckCount(),
      winner: flipped ? this.winner : null, winReason: this.winner && flipped && ['st-accuse', 'st-final', 'st-reveal', 'st-votes'].includes(this.phase) ? this.winReason : null,
    };
  }

  roleDeckCount() { return [...this.roles.values()].filter((r) => ROLES[r].side === 'raccoon').length; }

  votesView() {
    if (this.phase !== 'st-votes') return null;
    const yes = [...this.votes.values()].filter(Boolean).length;
    return {
      approved: !!this.approved, spared: this.spared, yes, no: this.votes.size - yes,
      // Power Outage: only totals.
      list: this.event === 'outage' ? null : [...this.votes].map(([id, v]) => ({ nickname: this.nick(id), yes: v })),
    };
  }

  hostView() {
    return {
      ...this.boardView(),
      readyCount: this.ready.size, votedCount: this.votes.size, playedCount: this.cards.size, accusedCount: this.accusations.size + this.unmask.size,
      hunt: this.phase === 'st-accuse' && this.huntOn(), stolen: this.stolen,
      totalPlayers: this.room.players.size,
      votes: this.votesView(),
      reveal: this.phase === 'st-reveal' ? this.reveal : null,
      cardMs: CARD_MS,
      // Roles are only ever shown once the game is decided.
      roles: this.phase === 'st-final' ? this.playerIds().map((id) => {
        const r = /** @type {RoleId} */ (this.roles.get(id));
        return { nickname: this.nick(id), role: ROLES[r].name, side: ROLES[r].side, gained: this.finalGains[id] || 0, accusedBy: [...this.accusations].filter(([, w]) => w === id).length,
          unmaskedBy: [...this.unmask].filter(([, w]) => w === id).length, ...this.hunchView(id) };
      }) : null,
    };
  }

  /** The end screen: who this player privately suspected, and whether that was a raccoon. @param {string} id */
  hunchView(id) {
    const who = this.hunches.get(id);
    return who ? { hunch: this.nick(who), hunchRight: this.side(who) === 'raccoon' } : { hunch: null, hunchRight: null };
  }

  /** @param {string} id */
  playerOnly(id) {
    const r = /** @type {RoleId} */ (this.roles.get(id) || 'cottager');
    const raccoon = ROLES[r].side === 'raccoon';
    return {
      gameState: { ...this.boardView(), votes: this.votesView(), reveal: this.phase === 'st-reveal' && this.flipped() ? { ok: this.reveal && this.reveal.ok } : null },
      you: {
        role: { id: r, ...ROLES[r], desc: ROLES[r].desc.replace('{need}', this.needWord()) },
        // Raccoons know each other; the Lookout knows one (non-Sly) raccoon.
        allies: raccoon ? this.playerIds().filter((x) => x !== id && this.side(x) === 'raccoon').map((x) => this.nick(x)) : [],
        sighting: r === 'lookout' ? this.sightingNames : [],
        isLeader: this.leader() === id,
        candidates: this.phase === 'st-talk' && this.leader() === id ? this.allowed().map((x) => ({ id: x, nickname: this.nick(x) })) : [],
        ready: this.ready.has(id),
        hunch: this.hunches.has(id) ? /** @type {string} */ (this.hunches.get(id)) : null,
        hunchTargets: this.phase === 'st-talk' && this.leader() !== id ? this.playerIds().filter((x) => x !== id).map((x) => ({ id: x, nickname: this.nick(x) })) : [],
        voted: this.votes.has(id),
        onCrew: this.crew.includes(id),
        played: this.cards.has(id),
        canSabotage: raccoon,
        canDouble: raccoon && !this.used.has(id) && this.crew.includes(id),
        hunting: this.phase === 'st-accuse' && this.hunting(id),
        canFix: r === 'handyman' && !this.used.has(id) && this.crew.includes(id),
        canSnoop: r === 'snoop' && !this.used.has(id) && !!this.lastPlayed && this.canSnoopNow()
          ? this.lastPlayed.crew.filter((x) => x !== id && this.room.players.has(x)).map((x) => ({ id: x, nickname: this.nick(x) })) : [],
        peek: this.peeks.get(id) || null,
        accused: this.accusations.has(id) || this.unmask.has(id),
        accuseTargets: this.phase === 'st-accuse' ? this.playerIds().filter((x) => x !== id).map((x) => ({ id: x, nickname: this.nick(x) })) : [],
        won: this.phase === 'st-final' ? this.side(id) === this.winner : null,
        gained: this.phase === 'st-final' ? this.finalGains[id] || 0 : null,
      },
    };
  }
}

StormGame.meta = {
  id: 'storm',
  name: 'Storm Watch',
  blurb: 'A storm is coming and some guests are raccoons in disguise. Pick crews, vote, sabotage — 10–15 min strategy.',
  minPlayers: 4,
};
StormGame.ROLES = ROLES;
StormGame.EVENTS = EVENTS;
StormGame.roleDeck = roleDeck;
StormGame.crewSizes = crewSizes;

module.exports = StormGame;

/**
 * Shared types for HomeJack (checked with `tsc --checkJs`, see scripts/typecheck.sh).
 * Server/game objects are typed here; the browser code is typed via the DOM lib
 * plus the small conveniences at the bottom.
 */

// ------------------------------------------------------------------ server side
interface RoomSettings {
  rounds: number | null;
  timerScale: 0.6 | 1 | 1.5 | 2 | number;
  spicy: boolean;
  /** Red vs Blue team mode. */
  teams: boolean;
  /** Cottage Olympics: how-to slides before each event (absent = on). */
  tutorial?: boolean;
  /** UI + content language (French pack for prompt games). */
  lang?: 'en' | 'fr';
  /** A game's own rounds / timer, overriding the room-wide ones for that game (games/play-options.js). */
  perGame?: Record<string, { rounds?: number; timerScale?: number }>;
}

interface Player {
  id: string;
  token: string;
  nickname: string;
  socket: any;
  score: number;
  connected: boolean;
  avatar: number;
  team?: 'red' | 'blue' | null;
  look?: Record<string, number> | null;
  /** "Leave me out": can't be voted for in who's-most-likely or sent Crush notes/dates (feel-plan.md §4). */
  shy?: boolean;
  dropTimer?: NodeJS.Timeout | null;
  /** When the phone dropped (null = here), and the check once it has been gone too long to wait for. */
  awayAt?: number | null;
  awayTimer?: NodeJS.Timeout | null;
  lastReact?: number;
  /** Test bot (driven by games/bot-brain.js). */
  bot?: boolean;
  botTimer?: NodeJS.Timeout | null;
  /** The phone's own id (kept in its browser): reconnects from any tab get this seat back. */
  device?: string | null;
}

interface PaceVotes {
  key: string | null;
  ready: Set<string>;
  hurry: Set<string>;
  wrap: Set<string>;
  skipq: Set<string>;
}

interface Room {
  code: string;
  hostToken: string;
  hostSocket: any;
  players: Map<string, Player>;
  /** Tonight's best moments (games/stats.js). */
  /** Set on a room restored after a restart: the game that was cut short (told to the TV once). */
  interrupted?: string | null;
  /** Phones waiting to join a role game in progress (socket id → their join message); dealt in when it ends. */
  queue?: Map<string, { socket: any, msg: any, join: () => void }>;
  /** When the TV was last told a game error happened (core/rooms.js `glitch`, rate limit). */
  lastGlitch?: number;
  /** A saved game to pick up when the TV is back after a restart (core/rooms.js, todo 2.1). */
  resumeGame?: { id: string, data: any } | null;
  highlights?: { game: string, prompt?: string, text?: string, image?: string, by: string, note: string, at?: number }[];
  /** Phones that rated the game just finished (😴 / 🙂 / 🤩), cleared when a game starts. */
  rated?: Set<string>;
  /** The lineup (core/rooms.js): the games the host picked, in order, played back to back; or null. */
  night?: { total: number, list: string[], played: string[], /** by lower-case nickname */ points: Map<string, number>, /** lower-case → as typed */ names?: Map<string, string>, timer?: NodeJS.Timeout | null, nextAt?: number,
    /** positions in `list` passed over (too few players), shown as skipped, not played */ skipped?: number[],
    /** the champion was already counted in the all-time stats (a restored final table must not count it again) */ won?: boolean } | null;
  game: GameLike | null;
  closed: boolean;
  settings: RoomSettings;
  pace: PaceVotes;
  closeTimer?: NodeJS.Timeout | null;
  /** Pending coalesced state update (core/rooms.js broadcast). */
  flushTimer?: NodeJS.Timeout | null;
  lastFlush?: number;
  dbgKey?: string;
}

interface GameMeta {
  id: string;
  name: string;
  blurb: string;
  minPlayers: number;
}

/** What server.js relies on from every game module. */
interface GameLike {
  room: Room;
  phase: string;
  round: number;
  totalRounds: number;
  endsAt: number | null;
  timerFn: (() => void) | null;
  timer: NodeJS.Timeout | null;
  matchIndex?: number;
  revealIndex?: number;
  /** Game night: this game's placings were already added. */
  nightCounted?: boolean;
  /** All-time stats already recorded for this game over. */
  statsRecorded?: boolean;
  skipSeq?: number;
  subject?: string;
  skippablePhases?: string[];
  /** Real-time game (tap/tilt/rhythm): phones vote to end the round rather than hurry answers. */
  realtime?: boolean;
  /** Content pool + item currently on screen (for skip/answer telemetry). */
  poolName?: string;
  item?: { id?: string; src?: string } | null;
  start(): void;
  destroy(): void;
  skip(): void;
  skipQuestion?(): void;
  /** Set by the room: a timer's work threw (games/base.js `guarded`); tells the TV. */
  onGlitch?: ((what: string, e: unknown) => void) | null;
  setTimer(ms: number, fn: () => void, scale?: boolean): void;
  mult?(): number;
  /** `false` = the answer was turned down (the phone gets its form back). */
  handleSubmit(playerId: string, payload: Record<string, any>, meta?: { at?: number | null, skip?: number | null }): void | boolean;
  onPlayerLeft(playerId: string): void;
  /** End the game now with its standings. */
  gameOver(): void;
  hostGameState(): Record<string, any>;
  playerView(playerId: string): { gameState: Record<string, any>; you: Record<string, any> };
}

/** Content-pool item (games/data/pools/*.json). */
interface PoolItem {
  id: string;
  /** 18+ */
  a: boolean;
  text?: string;
  q?: string;
  /** Content language ('en' when absent). */
  lang?: string;
  [k: string]: any;
}

// ------------------------------------------------------------------ browser side
interface RumpusClock {
  FPS: number;
  add(fn: (frame: number) => void): () => void;
  frame(): number;
  stats(): { fps: number; medianFps: number; avgMs: number; maxMs: number; samples: number };
  resetStats(): void;
}

/** window.Rumpus — modules attach themselves as each script loads, so every member is optional at the type level. */
// Each page loads these modules before its own code runs, so they're declared present
// (not optional): `window.Rumpus = window.Rumpus || {}` in every module just builds it up.
interface RumpusNS {
  clock: RumpusClock;
  /** QR code image URL for a join link (server /qr.svg, or drawn in the page in the browser build). */
  qrSrc(text: string): string;
  /** A buzz on the phone (Android vibrate; iPhone switch-tick fallback). */
  haptic(pattern: number | number[]): void;
  /** Server clock: `now()` is server time in ms (synced over the socket). */
  time: { sync(socket: any): void; now(): number; offset(): number; rtt(): number | null };
  /** Game-night leaderboard (games.js). */
  nightTable(night: any, between?: boolean): string;
  /** Message in a Bottle: keep the drawings a state brings (`gameState.images`, sent once per screen). */
  learnPics(gameState: any): void;
  esc(s: unknown): string;
  /** The latest room state the page got (null before the first). */
  getState(): any;
  store(key: string, val?: any): any;
  morph(target: Element, html: string | Node): void;
  fit(el: HTMLElement, opts?: { max?: number; min?: number; maxLines?: number }): void;
  /** The font size (px) that fills an element's box, without touching it. */
  fitSize(el: HTMLElement, opts?: { max?: number; min?: number; maxLines?: number; maxPx?: number; minPx?: number; maxHeight?: number }): number;
  /** The font size (px) at which a whole list fills `maxHeight` (0: it has no room to grow). */
  fillSize(el: HTMLElement, opts: { maxHeight: number; maxPx: number; cls?: string }): number;
  fitAll(root: Element): void;
  register(id: string, impl: { host(s: any): string; player(s: any): string; bind?(root: HTMLElement, api: any): void; moment?(s: any): { shakeAt?: number, confettiAt?: number } | null }): void;
  games: Record<string, any>;
  /** Cottage Olympics' how-to slides on the TV (public/mg-howto.js; absent on phones). */
  mgHowto?: { SLIDES: Record<string, [string, string, (t: number) => void][]>; html(gs: any): string; slideAt(ms: number, each: number): number };
  /** What Rocco says on every TV screen (public/narrate.js; TV page only). */
  narration: { line(s: any, awards?: { title: string, name: string }[]): string | null; steps(s: any): { at: number, text: string }[] };
  /** The Deep End's answer judge on the TV (public/judge.js; absent on phones). */
  judge?: { warm(): void; ask(q: string, texts: string[]): Promise<(number | null)[] | null>; info: { state: string; ms: number; error: string } };
  /** One look for every written answer (public/answer-text.js; phone page only). */
  answerText: {
    digits(s: string): string;
    normalize(s: unknown, max?: number): string;
    typing(value: string, caret: number, max?: number): { value: string; caret: number };
    keepsMeaning(s: unknown): boolean;
  };
  /** The remaining modules (sprites, music, fx, debug, …) are attached at runtime. */
  [module: string]: any;
}

interface Window {
  Rumpus: RumpusNS;
  webkitAudioContext?: typeof AudioContext;
  io: (...args: any[]) => any;
}

/** socket.io client global (loaded from /socket.io/socket.io.js). */
declare var io: (...args: any[]) => any;

interface Performance {
  /** Chrome-only heap stats (debug panel). */
  memory?: { usedJSHeapSize: number };
}

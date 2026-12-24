// @ts-check
/* Every line on the TV is read out loud (public/narrate.js). AGPLv3 — see LICENSE.
 * Goes over every recorded TV screen (test/ui/snapshots) plus the few the recordings miss (EXTRA), and
 * fails when a screen says nothing, or leaves out its prompt or its result. A new game or phase has to be
 * listed in SAYS (what must be heard) or SILENT (why nothing is). */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = process.env.CF_ROOT || path.join(__dirname, '..', '..');
const { line, steps } = require(process.env.CF_NARRATE || path.join(ROOT, 'public/narrate.js'));

/** Screens that say nothing, and why. */
const SILENT = /** @type {Record<string, string>} */ ({
  'lc-tune': 'tune-up clicks: a voice would spoil the timing',
  'lc-song': 'never talk over a rhythm song',
  'lc-compose': 'the caller taps a rhythm to the count-in clicks',
});
/** What must be heard on each screen (this screen's own prompt or result; [] = any line will do). */
const SAYS = /** @type {Record<string, (g: any, s: any) => any[]>} */ ({
  answering: () => ['two prompts'],
  voting: (g) => [g.prompt, ...g.answers.map((/** @type {any} */ a) => a.text)],
  results: (g) => (g.result.winner < 0 ? ['Dead heat'] : [g.result.sides[g.result.winner].nickname, g.result.sides[g.result.winner].text]),
  'fib-bluff': (g) => [g.prompt],
  'fib-choose': (g) => g.options.map((/** @type {any} */ o) => o.text),
  'fib-reveal': (g) => [g.result.options.find((/** @type {any} */ o) => o.isTruth).text],
  'trivia-category': (g) => [g.chooser, ...g.categoryOptions],
  'trivia-question': (g) => [g.question, ...g.choices],
  'trivia-reveal': (g) => [g.choices[g.correct]],
  'cah-submit': (g) => [g.blackCard],
  'cah-czar': (g) => g.submissions.map((/** @type {any} */ x) => x.text),
  'cah-reveal': (g) => [g.winner.text, g.winner.nickname],
  'cg-guess': (g) => [g.question],
  'cg-reveal': (g) => [String(g.result.answer), g.result.list[0].nickname],
  'mr-answer': (g) => [g.prompt],
  'mr-herd': (g) => g.answers,
  'mr-reveal': (g) => g.result.groups.filter((/** @type {any} */ x) => x.top).map((/** @type {any} */ x) => x.label),
  'ml-vote': (g) => [g.prompt],
  'ml-reveal': (g) => g.result.winners,
  'imp-clue': (g) => [g.category],
  'imp-vote': (g) => g.clues.flatMap((/** @type {any} */ c) => [c.nickname, c.clue]),
  'imp-guess': (g) => [g.imposter, ...g.options],
  'imp-reveal': (g) => [g.result.imposter, g.result.word],
  'tt-write': (g) => [g.prompt],
  'tt-judge': (g) => g.answers.flatMap((/** @type {any} */ a) => [a.nickname, a.text]),
  'tt-reveal': (g) => (g.empty ? ['Not enough'] : g.done ? [] : [g.current.author]),
  'tel-write': () => ['phrase'], 'tel-draw': () => ['Draw'], 'tel-describe': () => ['Describe'], 'tel-vote': () => ['doodle'],
  'tel-reveal': (g) => (g.favOpen ? ['favourite'] : g.chain.entries.filter((/** @type {any} */ e) => e.type !== 'drawing').map((/** @type {any} */ e) => e.content)),
  'dd-answer': (g) => [g.prompt],
  'dd-judge': (g) => g.judging.map((/** @type {any} */ j) => j.text),
  'dd-reveal': (g) => [g.result.treasure],
  'cr-mingle': () => ['note'], 'cr-reply': () => ['admirers'], 'cr-pick': () => ['ask out'],
  'cr-reveal': (g) => g.pairs.filter((/** @type {any} */ p) => p.mutual).flatMap((/** @type {any} */ p) => [p.a, p.b]),
  'lc-result': () => [],
  'll-intro': (g) => [g.sceneName, g.rule], 'll-play': (g) => [g.rule],
  'll-result': (g) => (g.result.haul != null ? [String(g.result.haul)] : g.result.top.slice(0, 1)),
  'mg-intro': (g) => [g.miniName, g.rule, ...(g.target == null ? [] : [g.mini === 'roast' ? (g.target / 1000).toFixed(1) : String(g.target)])],
  'mg-play': () => [],
  'mg-result': (g) => (g.result.rows[0].gained && !g.result.winnerTeam ? [g.result.rows[0].nickname] : []),
  'st-roles': () => ['secret role'],
  'st-talk': (g) => [g.choreNames[g.choreIndex], g.event.desc, g.leader],
  'st-vote': (g) => g.crew, 'st-votes': () => [], 'st-crew': () => ['crew'],
  'st-reveal': (g) => [g.reveal.ok ? 'Done' : 'Ruined'],
  'st-accuse': (g) => [g.winReason],
  'st-final': (g) => [g.winner === 'cottage' ? 'cottagers' : 'accoons'],
  'night-next': (g) => [g.next.name],
  'night-final': (_g, s) => [s.night.standings[0].nickname],
  gameover: (g) => (g.standings[0].score ? [g.standings[0].nickname] : ['Nobody']),
});

const DIR = path.join(ROOT, 'test/ui/snapshots');
/** @type {any[]} */
const SCREENS = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))).filter((x) => x.kind === 'host').map((x) => x.state);
/** Screens the recordings don't hold (they depend on how the bots voted, or belong to the lineup). */
const EXTRA = [
  { phase: 'imp-guess', gameState: { gameId: 'imposter', category: 'Fruit', imposter: 'Ann', options: ['pear', 'plum', 'fig'] } },
  { phase: 'tt-reveal', gameState: { gameId: 'twotruths', prompt: 'x', empty: true, current: null, revealed: [] } },
  { phase: 'tt-reveal', gameState: { gameId: 'twotruths', prompt: 'x', done: true, current: null, revealed: [], gained: [{ nickname: 'Ann', gained: 300 }] } },
  { phase: 'tel-reveal', gameState: { gameId: 'telephone', chain: { owner: 'Ann', entries: [] }, favOpen: true } },
  { phase: 'mg-play', gameState: { gameId: 'minigames', mini: 'fireflies', sub: 'guess', miniName: 'Firefly Count', rule: 'Count them.' } },
  { phase: 'st-reveal', gameState: { gameId: 'storm', reveal: { ok: false, cards: ['sabotage', 'help'], index: 0 }, cardMs: 1600 } },
  { phase: 'st-final', gameState: { gameId: 'storm', winner: 'cottage', roles: [{ nickname: 'Bob', side: 'raccoon' }] } },
  { phase: 'night-next', gameState: { gameId: 'night', next: { id: 'trivia', name: 'Lodge Trivia' } }, night: { standings: [] } },
  { phase: 'night-final', gameState: { gameId: 'night' }, night: { standings: [{ nickname: 'Ann', points: 12, place: 1 }] } },
  { phase: 'gameover', gameState: { gameId: 'closest', standings: [{ nickname: 'Ann', score: 0 }] } },
];
const ALL = [...SCREENS, ...EXTRA];
/** @param {any} s */
const where = (s) => `${s.gameState.gameId} ${s.phase} ${s.gameState.mini || s.gameState.scene || ''}`.trim();
/** Everything said on a screen. @param {any} s */
const heard = (s) => [line(s), ...steps(s).map((/** @type {any} */ x) => x.text)].filter(Boolean).join(' ');
/** Words only, so punctuation and capitals don't matter. @param {unknown} t */
const words = (t) => String(t).toLowerCase().replace(/_{2,}/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

test('every screen with a prompt or a result says it', () => {
  /** @type {string[]} */
  const bad = [];
  for (const s of ALL) {
    const said = heard(s);
    if (SILENT[s.phase]) { if (said) bad.push(`${where(s)}: must stay silent, says "${said}"`); continue; }
    if (!SAYS[s.phase]) { bad.push(`${where(s)}: new screen: add it to SAYS (or SILENT, with the reason)`); continue; }
    if (!said) { bad.push(`${where(s)}: says nothing`); continue; }
    const more = /on the screen\.$/.test(said); // a long list may stop early, but says so
    const missing = SAYS[s.phase](s.gameState, s).filter((t) => t && !words(said).includes(words(t)));
    if (missing.length && !more) bad.push(`${where(s)}: never says ${JSON.stringify(missing)} (says "${said}")`);
    if (/undefined|null|NaN|\[object|cfimg|<|&\w+;/.test(said)) bad.push(`${where(s)}: junk in "${said}"`);
  }
  assert.deepStrictEqual(bad, []);
});

test('every phase in the games is checked above', () => {
  const src = fs.readdirSync(path.join(ROOT, 'games')).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(ROOT, 'games', f), 'utf8')).join('\n');
  const phases = new Set([...src.matchAll(/this\.phase = '([a-z-]+[a-z])'/g)].map((m) => m[1]).filter((p) => p !== 'starting'));
  const seen = new Set(ALL.map((s) => s.phase));
  assert.ok(phases.size > 40, `${phases.size} phases found`);
  assert.deepStrictEqual([...phases].filter((p) => !seen.has(p)), [], 'no screen of these phases: record one or add it to EXTRA');
  assert.deepStrictEqual([...seen].filter((p) => !SAYS[p] && !SILENT[p]), []);
});

test('a line stays the same while answers come in (or it would be read again and again)', () => {
  for (const s of ALL) {
    const t = structuredClone(s);
    for (const k of Object.keys(t.gameState)) if (/(Count|Sent)$/.test(k) && typeof t.gameState[k] === 'number' && k !== 'chainCount' && k !== 'matchCount') t.gameState[k] += 1;
    t.gameState.waitingOn = [];
    t.gameState.admirers = [{ nickname: 'Zed', count: 9 }];
    for (const c of t.gameState.clues || []) c.suspicion = 5;
    for (const j of t.gameState.judging || []) j.robot = 'fits';
    if (t.gameState.result && Array.isArray(t.gameState.result.rows)) for (const r of t.gameState.result.rows) r.wows = 3;
    assert.strictEqual(line(t), line(s), where(s));
  }
});

test('staged reveals: the result is said only after the TV has shown it', () => {
  for (const ok of [true, false]) {
    const s = { phase: 'st-reveal', gameState: { gameId: 'storm', cardMs: 1600, reveal: { ok, cards: ['help', 'help', 'sabotage'], index: 0 } } };
    assert.doesNotMatch(String(line(s)), /done|ruined|sabotag/i);
    assert.ok(steps(s).every((/** @type {any} */ x) => x.at >= 3 * 1600));
  }
  const date = { phase: 'cr-reveal', gameState: { gameId: 'crush', stepMs: 1800, pairs: [{ a: 'Ann', b: null }, { a: 'Bob', b: 'Cy', mutual: true }] } };
  assert.doesNotMatch(String(line(date)), /Bob|Cy/);
  assert.ok(steps(date)[0].at >= 2 * 1800 && /Bob and Cy/.test(steps(date)[0].text));
});

test('a half-empty screen never breaks the narrator', () => {
  for (const s of ALL) for (const k of Object.keys(s.gameState)) {
    if (k === 'gameId') continue;
    for (const v of [undefined, null]) {
      const t = structuredClone(s); t.gameState[k] = v;
      const l = line(t), st = steps(t);
      assert.ok(l === null || (typeof l === 'string' && l.trim()), `${where(s)} without ${k}`);
      assert.doesNotMatch([l, ...st.map((/** @type {any} */ x) => x.text)].join(' '), /undefined|\bnull\b|NaN/, `${where(s)} without ${k}`);
    }
  }
});

// ---- the TV's side: narrateScreen in public/host.js, on a fake clock
function tv() {
  const src = fs.readFileSync(process.env.CF_WIRING || path.join(ROOT, 'public/host.js'), 'utf8');
  const from = src.indexOf('let voiceTimers'), to = src.indexOf('\n}', src.indexOf('function narrateScreen(')) + 2;
  assert.ok(from > 0 && to > from, 'narrateScreen found');
  /** @type {{ at: number, text: string }[]} */
  const said = [];
  /** @type {Map<number, { at: number, fn: () => void }>} */
  const timers = new Map();
  let now = 1000, id = 0, busyUntil = 0, stops = 0;
  const later = (/** @type {() => void} */ fn, /** @type {number} */ ms) => { timers.set(++id, { at: now + ms, fn }); return id; };
  const ctx = vm.createContext({
    Date: { now: () => now }, clearTimeout: (/** @type {number} */ i) => timers.delete(i),
    setTimeout: later,
    window: { setTimeout: later,
      Rumpus: { narration: { line, steps }, host: { prepare: () => Promise.resolve(true), speaking: () => now < busyUntil, stop: () => { stops++; busyUntil = 0; }, say: (/** @type {string} */ text) => said.push({ at: now, text }) } } },
  });
  vm.runInContext(`let lastSpoken = ''; let introUntil = 0; const lastAwards = []; ${src.slice(from, to)}`, ctx);
  return {
    /** He is still talking for this long. @param {number} ms */
    busy: (ms) => { busyUntil = now + ms; },
    stops: () => stops,
    said, texts: () => said.map((x) => x.text),
    intro: (/** @type {number} */ ms) => vm.runInContext(`introUntil = ${now + ms}`, ctx),
    show: (/** @type {any} */ s, /** @type {string} */ key, fresh = false) => vm.runInContext('narrateScreen', ctx)(s, key, fresh),
    pass(/** @type {number} */ ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]); now = next[1].at; next[1].fn();
      }
      now = until;
    },
  };
}
/** @param {string} phase @param {string} gameId @param {any} g */
const scr = (phase, gameId, g) => ({ phase, gameState: { gameId, ...g } });

test('every confession is read, not only the first (they share one screen)', () => {
  const t = tv();
  for (const a of ['Ann', 'Bob', 'Cy']) {
    const s = scr('tt-reveal', 'twotruths', { prompt: 'x', current: { author: a, text: 'a goose', lie: a === 'Bob' } });
    t.show(s, 'tt-reveal:1'); t.show(s, 'tt-reveal:1'); t.pass(3200);
  }
  assert.deepStrictEqual(t.texts(), ['a goose. That really happened to Ann!', 'a goose. Bob made that up!', 'a goose. That really happened to Cy!']);
});

test('the title card: the first prompt follows it; a question skipped meanwhile is not read', () => {
  const t = tv();
  t.intro(4000);
  t.show(scr('cg-guess', 'closest', { question: 'Old?' }), 'cg:1:0', true); t.pass(2000);
  t.show(scr('cg-guess', 'closest', { question: 'New?' }), 'cg:1:1'); t.pass(5000);
  assert.deepStrictEqual(t.said, [{ at: 5000, text: 'New?' }]);
});

test('a scene whose intro ended with the title card still has its rule read, and only once', () => {
  const ll = { sceneName: 'Raft Run', rule: 'One raft.' };
  const late = tv(); late.intro(4000);
  late.show(scr('ll-intro', 'lantern', ll), 'i1', true); late.pass(3990); late.show(scr('ll-play', 'lantern', ll), 'p1'); late.pass(1000);
  assert.deepStrictEqual(late.texts(), ['Raft Run! One raft.']);
  const ok = tv();
  ok.show(scr('ll-intro', 'lantern', ll), 'i2'); ok.pass(4000); ok.show(scr('ll-play', 'lantern', ll), 'p2'); ok.pass(1000);
  assert.deepStrictEqual(ok.texts(), ['Raft Run! One raft.']);
});

test('the same game twice in a row: its opening line is said both times', () => {
  const t = tv(), roles = scr('st-roles', 'storm', {});
  t.show(roles, 'st-roles:0', true); t.pass(1000);
  t.show({ phase: 'lobby', gameState: null }, 'lobby'); t.pass(1000);
  t.show(roles, 'st-roles:0', true); t.pass(1000);
  assert.strictEqual(t.said.length, 2);
});

test('a line still waiting never lands on the next screen', () => {
  const t = tv();
  t.show(scr('cg-reveal', 'closest', { result: { answer: 5, unit: '', list: [{ nickname: 'Ann', rank: 0 }] } }), 'r1'); t.pass(1000);
  t.show(scr('cg-guess', 'closest', { question: 'Next?' }), 'g2'); t.pass(9000);
  assert.deepStrictEqual(t.texts(), ['The answer: 5.', 'Next?']);
});

test('the line after the title card lets the title line finish, but not for ever; a new screen interrupts', () => {
  const t = tv();
  t.intro(4000); t.busy(5000);
  t.show(scr('cg-guess', 'closest', { question: 'How many?' }), 'cg:1', true); t.pass(4500);
  assert.deepStrictEqual(t.said, [], 'the title line is still being read');
  t.pass(1500);
  assert.deepStrictEqual(t.texts(), ['How many?']);
  assert.ok(t.said[0].at >= 6000 && t.said[0].at <= 6200, String(t.said[0].at));
  const stuck = tv();
  stuck.intro(4000); stuck.busy(60000);
  stuck.show(scr('cg-guess', 'closest', { question: 'How many?' }), 'cg:1', true); stuck.pass(9000);
  assert.deepStrictEqual(stuck.texts(), ['How many?']);
  stuck.show(scr('cg-guess', 'closest', { question: 'And this?' }), 'cg:2'); stuck.pass(200);
  assert.deepStrictEqual(stuck.texts(), ['How many?', 'And this?']);
});

test('ending the game stops him in the middle of a line, once', () => {
  const t = tv();
  t.show(scr('cg-guess', 'closest', { question: 'How many?' }), 'cg:1'); t.pass(100);
  assert.strictEqual(t.stops(), 0);
  t.show({ phase: 'lobby', gameState: null }, 'lobby'); t.show({ phase: 'lobby', gameState: null }, 'lobby');
  assert.strictEqual(t.stops(), 1);
});

test('the next confession lets the verdict on the last one finish', () => {
  const t = tv();
  const s = (/** @type {string} */ a) => scr('tt-reveal', 'twotruths', { prompt: 'x', current: { author: a, text: 'a goose', lie: true } });
  t.show(s('Ann'), 'tt-reveal:1'); t.pass(4000); t.busy(2000);
  t.show(s('Bob'), 'tt-reveal:1'); t.pass(1500);
  assert.deepStrictEqual(t.texts(), ['a goose. Ann made that up!']);
  t.pass(1000);
  assert.deepStrictEqual(t.texts(), ['a goose. Ann made that up!', 'a goose. Bob made that up!']);
});

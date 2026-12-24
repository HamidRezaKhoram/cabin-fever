/*
 * What Rocco says on every TV screen: one place, no DOM, so a unit test can check that every screen
 * with a prompt or a result is read out loud (test/unit/narration.test.js). AGPLv3 — see LICENSE.
 *
 *   line(state)  → what is said when the screen appears (null = nothing). It may only depend on what
 *                  stays the same while the screen is up (never on "3 / 8 answers in"): the TV speaks
 *                  again when the line changes (the next confession, "Where will it land?").
 *   steps(state) → lines said later on the same screen, timed with its staged reveal.
 *
 * Only what the TV already shows is ever said: no roles, no answers before the reveal.
 */
/* global module */
'use strict';

(function () {
  /** @typedef {{ at: number, text: string }} Step */
  /** @typedef {{ line: (s: any) => string | null, steps?: (s: any) => Step[] }} Narration */

  /** @param {unknown} v @returns {any[]} */
  const arr = (v) => (Array.isArray(v) ? v : []);
  /** @param {unknown} v */
  const str = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
  /** A sentence: full stop at the end unless it has its own ending. @param {unknown} v */
  const end = (v) => { const t = str(v); return !t || /[.!?…:]["'”’)]*$/.test(t) ? t : `${t}.`; };
  /** "Ann", "Ann and Bob", "Ann, Bob and 4 others". @param {unknown[]} list @param {number} [max] */
  const names = (list, max = 3) => {
    const all = arr(list).map(str).filter(Boolean);
    const shown = all.length > max + 1 ? all.slice(0, max) : all;
    const rest = all.length - shown.length;
    if (rest) return `${shown.join(', ')} and ${rest} others`;
    return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  };
  /** "a, b, or c?" @param {unknown[]} list */
  const either = (list) => {
    const all = arr(list).map((x) => str(x).replace(/[.?!]+$/, '')).filter(Boolean);
    return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')}, or ${all[all.length - 1]}?`;
  };
  /** Sentences that fit in `max` letters (about 14 a second): whole ones only, never cut mid-word. The
   * first is always said. @param {string[]} parts @param {number} max @param {string} [more] said when some were left out */
  const fit = (parts, max, more = '') => {
    let out = '';
    for (const p of parts.map(end).filter(Boolean)) {
      if (out && out.length + p.length + 1 > max) return more ? `${out} ${more}` : out;
      out = out ? `${out} ${p}` : p;
    }
    return out;
  };
  /** @param {unknown} n */
  const num = (n) => (typeof n === 'number' && Math.abs(n) >= 10000 ? n.toLocaleString('en-US') : str(n));
  /** @param {number} n @param {string} one @param {string} [many] */
  const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
  /** Rows sharing the best `gained` (nobody when that is 0). @param {any[]} rows */
  const best = (rows) => {
    const top = Math.max(0, ...arr(rows).map((r) => Number(r.gained) || 0));
    return top > 0 ? arr(rows).filter((r) => r.gained === top).map((r) => r.nickname) : [];
  };
  /** The prompt with its blank filled in, or the prompt and then the answer. @param {unknown} card @param {unknown} answer */
  const filled = (card, answer) => {
    const c = str(card), a = str(answer);
    if ((c.match(/_{2,}/g) || []).length === 1) return end(c.replace(/_{2,}/, a.replace(/[.]+$/, '')).replace(/([.!?])\1+$/, '$1'));
    return `${end(c)} ${end(a)}`.trim();
  };

  /** Cottage Olympics: the event, its rule and the number to aim for. @param {any} g */
  const mgRule = (g) => {
    const t = g.target;
    const goal = t == null ? '' : g.mini === 'roast' ? `Your target: ${(t / 1000).toFixed(1)} seconds.`
      : g.mini === 'angle' ? `Your angle: ${t} degrees.` : g.mini === 'split' ? `Cut it at ${t}.` : '';
    return [g.miniName ? `${str(g.miniName)}!` : '', end(g.rule), goal].filter(Boolean).join(' ') || null;
  };
  /** @param {string} mini @param {any} a */
  const mgAnswer = (mini, a) => (a == null ? '' : mini === 'fireflies' ? `There were ${a} fireflies.` : mini === 'track' ? `It landed at ${a} metres.`
    : mini === 'angle' ? `The angle was ${a} degrees.` : mini === 'split' ? `The cut was at ${a}.` : `The target was ${(a / 1000).toFixed(1)} seconds.`);
  /** @param {any} g */
  const llRule = (g) => [g.sceneName ? `${str(g.sceneName)}!` : '', end(g.rule)].filter(Boolean).join(' ') || null;

  /** @type {Record<string, Narration>} */
  const GAMES = {
    quiplash: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'answering') return 'Check your phones! You each have two prompts, and someone else got the same ones. Be funnier than them.';
        if (s.phase === 'voting') return [end(g.prompt), either(arr(g.answers).map((a) => a.text))].filter(Boolean).join(' ') || null;
        if (s.phase === 'results' && g.result) {
          const w = arr(g.result.sides)[g.result.winner];
          if (!w) return 'Dead heat!';
          return fit([`${str(w.nickname)} wins with ${str(w.pct)} percent`, w.shutout ? 'A shutout!' : '', w.text], 110);
        }
        return null;
      },
    },
    fibbage: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'fib-bluff') return g.prompt ? `${end(g.prompt)} Write a believable lie.` : null;
        if (s.phase === 'fib-choose') return fit(['One of these is true', ...arr(g.options).map((o) => o.text)], 380, 'And more, on the screen.');
        if (s.phase === 'fib-reveal' && g.result) {
          const t = arr(g.result.options).find((o) => o.isTruth);
          const by = t ? arr(t.pickedBy) : [];
          return `The truth: ${end(t ? t.text : g.answer)} ${by.length ? `${names(by)} found it.` : 'Nobody found it!'}`;
        }
        return null;
      },
    },
    trivia: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'trivia-category') return `${str(g.chooser) || 'Someone'} ${g.level ? 'gets to pick' : 'is in last place, so they pick'} the next category. ${either(g.categoryOptions)}`.trim();
        if (s.phase === 'trivia-question') return [end(g.question), either(g.choices)].filter(Boolean).join(' ') || null;
        if (s.phase === 'trivia-reveal') {
          const right = arr(g.scored).filter((x) => x.correct).map((x) => x.nickname);
          return `${end(`The answer: ${str(arr(g.choices)[g.correct])}`)} ${right.length ? `${names(right)} got it.` : 'Nobody got it!'}`;
        }
        return null;
      },
    },
    cah: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'cah-submit') return [end(g.notice), end(g.blackCard)].filter(Boolean).join(' ') || null;
        if (s.phase === 'cah-czar') return fit(['The cards are in', ...arr(g.submissions).map((x) => x.text)], 480, 'And more, on the screen.');
        if (s.phase === 'cah-reveal' && g.winner) return `${filled(g.blackCard, g.winner.text)} ${str(g.winner.nickname)} wins the round!`;
        return null;
      },
    },
    closest: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'cg-guess') return end(g.question) || null;
        return s.phase === 'cg-reveal' && g.result ? `The answer: ${end(`${num(g.result.answer)} ${str(g.result.unit)}`)}` : null;
      },
      // The guesses come up worst first (0.8 s, then one every 0.6 s): the winner is named with their row.
      steps(s) {
        const r = s.phase === 'cg-reveal' && s.gameState.result;
        if (!r) return [];
        const top = arr(r.list).filter((e) => e.rank === 0);
        return [{ at: Math.max(2500, 800 + 600 * Math.max(0, arr(r.list).length - 1)),
          text: !top.length ? 'And nobody guessed!' : top.some((e) => e.exact) ? `Bullseye for ${names(top.map((e) => e.nickname))}!` : `${names(top.map((e) => e.nickname))} came closest!` }];
      },
    },
    majority: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'mr-answer') return end(g.prompt) || null;
        if (s.phase === 'mr-herd') return fit(['Which answers are the same herd?', ...arr(g.answers)], 260, 'And more, on the screen.');
        if (s.phase === 'mr-reveal' && g.result) {
          const top = arr(g.result.groups).filter((x) => x.top);
          if (!top.length) return 'No herd this time. Everyone wandered off alone.';
          return `The herd said ${end(names(top.map((x) => str(x.label).replace(/ = /g, ', '))))} ${top[0].count} of you${top.length > 1 ? ' each' : ''}!`;
        }
        return null;
      },
    },
    mostlikely: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'ml-vote') return end(g.prompt) || null;
        if (s.phase !== 'ml-reveal' || !g.result) return null;
        if (arr(g.result.winners).length) return `The group has spoken: ${names(g.result.winners)}!`;
        return arr(g.result.tally).length ? 'You could not agree on anyone.' : 'No votes. Cowards.';
      },
    },
    imposter: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'imp-clue') return `The category: ${end(g.category)} Check your phone, then give a one-word clue. One of you is the imposter.`;
        if (s.phase === 'imp-vote') return fit(['Who is the imposter?', ...arr(g.clues).map((c) => `${str(c.nickname)} said ${str(c.clue)}`)], 340, 'And more, on the screen.');
        if (s.phase === 'imp-guess') return `${str(g.imposter)} was caught! Can they guess the secret word? ${either(g.options)}`.trim();
        if (s.phase === 'imp-reveal' && g.result) {
          const r = g.result, who = str(r.imposter);
          const out = r.outcome === 'escaped' ? `${who} was the imposter, and got away with it!` : r.outcome === 'stole' ? `${who} was caught, but guessed the word!` : `Caught! ${who} was the imposter.`;
          return `${out} The word was ${end(r.word)}`;
        }
        return null;
      },
    },
    twotruths: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'tt-write') return `Confess: ${end(g.prompt)} Some of you are telling the truth. Some of you… are not.`;
        if (s.phase === 'tt-judge') return fit(['Real, or made up?', ...arr(g.answers).map((a) => `${str(a.nickname)}: ${str(a.text)}`)], 440, 'And more, on the screen.');
        if (s.phase !== 'tt-reveal') return null;
        if (g.empty) return 'Not enough confessions came in. Here comes a new prompt!';
        const c = g.current;
        if (!c || g.done) { const top = best(g.gained); return top.length ? `Best of the porch this round: ${names(top)}.` : 'And that is everyone.'; }
        const verdict = c.lie ? `${str(c.author)} made that up!` : `That really happened to ${str(c.author)}!`;
        // 3.2 s per confession: the short ones are read again, the long ones were read while judging.
        return str(c.text).length <= 28 ? `${end(c.text)} ${verdict}` : verdict;
      },
    },
    telephone: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'tel-write') return 'Write a silly phrase for someone else to draw!';
        if (s.phase === 'tel-draw') return 'Draw what your phone says!';
        if (s.phase === 'tel-describe') return 'Describe the drawing on your phone!';
        if (s.phase === 'tel-vote') return 'Vote for the best doodle!';
        if (s.phase !== 'tel-reveal' || !g.chain) return null;
        if (g.favOpen) return 'Tap your favourite step on your phone!';
        const first = arr(g.chain.entries)[0];
        return first && first.type !== 'drawing' ? `${str(first.by)} started with: ${end(first.content)}` : `Next up: the message ${str(g.chain.owner)} started.`;
      },
      // One entry every entryMs; the written ones are read as they appear (drawings are for looking at).
      steps(s) {
        const g = s.gameState;
        if (s.phase !== 'tel-reveal' || g.favOpen || !g.chain) return [];
        return arr(g.chain.entries).map((e, i) => ({ e, i })).filter(({ e, i }) => i > 0 && e.type !== 'drawing' && str(e.content))
          .map(({ e, i }) => ({ at: i * (g.entryMs || 3500), text: e.content === '(no guess)' ? `${str(e.by)} had no guess.` : `${str(e.by)} guessed: ${end(e.content)}` }));
      },
    },
    deepend: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'dd-answer') return `${end(g.prompt)} Skip the obvious: the rarer it is, the deeper you dive.`;
        if (s.phase === 'dd-judge') return fit(['Off the chart! Does it count?', ...arr(g.judging).map((j) => j.text)], 200, 'And more, on the screen.');
        if (s.phase === 'dd-reveal') return 'Everybody off the dock. Let’s see who hit the bottom.';
        return null;
      },
      // After the last dive: who went deepest, and what almost nobody finds.
      steps(s) {
        const g = s.gameState, r = s.phase === 'dd-reveal' && g.result;
        if (!r) return [];
        const rows = arr(r.rows), deep = Math.max(0, ...rows.map((x) => Number(x.m) || 0));
        const top = deep ? rows.filter((x) => x.m === deep) : [];
        const said = !top.length ? 'Nobody even got wet.' : top.length === 1 ? `${str(top[0].nickname)} went deepest with ${end(top[0].text)}` : `${names(top.map((x) => x.nickname))} went deepest.`;
        return [{ at: Math.max(3500, rows.length * (g.stepMs || 1800)), text: r.treasure ? `${said} The treasure was ${end(r.treasure)}` : said }];
      },
    },
    crush: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'cr-mingle') return `${g.evening === 1 ? 'Welcome to the singles weekend.' : `Evening ${str(g.evening)}. The dock lights are on.`} Slip a note to someone special.`;
        if (s.phase === 'cr-reply') return 'Time to answer your admirers.';
        if (s.phase === 'cr-pick') return 'Who will you ask out tonight? It is only a date if they pick you too.';
        if (s.phase === 'cr-reveal') return 'The dock reveal. Who found a date?';
        return null;
      },
      // The couples appear one by one: the dates are announced once they are all up.
      steps(s) {
        const g = s.gameState;
        if (s.phase !== 'cr-reveal') return [];
        const dates = arr(g.pairs).filter((p) => p.mutual).map((p) => `${str(p.a)} and ${str(p.b)}`);
        return [{ at: Math.max(3000, arr(g.pairs).length * (g.stepMs || 1800)), text: dates.length ? fit([`It’s a date: ${dates[0]}!`, ...dates.slice(1).map((d) => `${d}!`)], 120) : 'Nobody matched tonight. Ouch.' }];
      },
    },
    looncall: {
      // Never a word over the clicks or the song (lc-tune, lc-song, lc-compose).
      line(s) {
        const r = s.gameState.result;
        if (s.phase !== 'lc-result' || !r) return null;
        const top = arr(r.rows).find((x) => x.grade === 'Nailed it!');
        return r.sync ? `In sync ${r.sync === 1 ? 'once' : `${r.sync} times`}! Beautiful choir.` : top ? `${str(top.nickname)} nailed it!` : 'The loons are… still learning.';
      },
    },
    lantern: {
      line(s) {
        const g = s.gameState;
        // ll-play gives the same line: it is only said there when the intro was over before it could be.
        if (s.phase === 'll-intro' || s.phase === 'll-play') return llRule(g);
        const r = s.phase === 'll-result' && g.result;
        if (!r) return null;
        if (r.haul != null) return `The raft caught ${plural(r.haul, 'lantern')}!`;
        const top = arr(r.top);
        return top.length ? `${names(top)} ${top.length > 1 ? 'glide' : 'glides'} to the top!` : 'Nobody scored. The lake wins.';
      },
    },
    minigames: {
      line(s) {
        const g = s.gameState;
        if (s.phase === 'mg-play' && g.sub === 'guess') return g.mini === 'fireflies' ? 'How many fireflies?' : 'Where will it land?';
        if (s.phase === 'mg-play' && g.mini === 'simon' && g.sub === 'go') return 'Repeat it on your phone!';
        if (s.phase === 'mg-intro' || s.phase === 'mg-play') return mgRule(g);
        const r = s.phase === 'mg-result' && g.result;
        if (!r) return null;
        const top = best(r.rows);
        const won = r.winnerTeam ? (r.winnerTeam === 'tie' ? 'It’s a tie!' : `The ${r.winnerTeam} team wins!`) : top.length ? `${names(top)} ${top.length > 1 ? 'win' : 'wins'}!` : 'Nobody wins!';
        return [mgAnswer(g.mini, r.answer), won].filter(Boolean).join(' ');
      },
    },
    storm: {
      line(s) {
        const g = s.gameState, ev = g.event || {};
        if (s.phase === 'st-roles') return 'A storm is rolling in over the lake. Check your secret role — and trust no one.';
        if (s.phase === 'st-talk') return `${end(arr(g.choreNames)[g.choreIndex])} ${ev.name ? `${str(ev.name)}: ${end(ev.desc)}` : ''} ${str(g.leader)}, choose ${str(g.crewSize)} for your crew.`.replace(/\s+/g, ' ').trim();
        if (s.phase === 'st-vote') return `${str(g.leader)} wants to send ${names(g.crew, 6)}. Yes, or no?`;
        if (s.phase === 'st-votes') return g.votes && g.votes.approved ? 'The crew heads out into the wind.' : g.winReason ? end(g.winReason) : g.votes && g.votes.spared ? 'Voted down! But a second wind holds the storm off.' : 'Voted down! The storm creeps closer.';
        if (s.phase === 'st-crew') return 'The crew is at work. Help, or sabotage?';
        // Said as the cards start to flip, so it mustn't give the result away (steps says it after the last one).
        if (s.phase === 'st-reveal') return 'The crew is back. Let\'s see the cards…';
        if (s.phase === 'st-accuse') return `${end(g.winReason)} ${g.winner === 'cottage' && g.hunt ? 'But the raccoons get one last chance to find the Lookout.' : ''} Who was a raccoon? Accuse on your phone.`.replace(/\s+/g, ' ').trim();
        if (s.phase === 'st-final') {
          const coons = arr(g.roles).filter((x) => x.side === 'raccoon').map((x) => x.nickname);
          return `${g.stolen ? end(g.winReason) : g.winner === 'cottage' ? 'The cottagers win!' : 'The raccoons win!'} ${coons.length ? `The masks come off: ${names(coons, 5)}.` : ''}`.trim();
        }
        return null;
      },
      steps(s) {
        const g = s.gameState, r = s.phase === 'st-reveal' && g.reveal;
        if (!r) return [];
        return [{ at: Math.max(1500, arr(r.cards).length * (g.cardMs || 1600) + 200), text: r.ok ? `Done!${r.fixed ? ' The Handyman fixed one sabotage.' : ''}` : 'Ruined!' }];
      },
    },
    night: {
      line(s) {
        const g = s.gameState, n = s.night || {};
        if (s.phase === 'night-next') return g.next && g.next.name ? `Next game: ${str(g.next.name)}!` : null;
        if (s.phase !== 'night-final') return null;
        const champs = arr(n.standings).filter((x, i) => (x.place || i + 1) === 1);
        if (!champs.length || !champs[0].points) return 'The lineup is over. Nobody scored: no champion tonight.';
        return `${champs.length > 1 ? 'Champions' : 'Champion'} of the lineup: ${names(champs.map((x) => x.nickname))}, with ${plural(champs[0].points, 'point')}!`;
      },
    },
  };

  /** The end of any game. @param {any} s @param {{ title: string, name: string }[]} [awards] */
  function gameover(s, awards = []) {
    const list = arr(s.gameState && s.gameState.standings), top = list[0];
    const t = s.teamScores;
    const team = t ? (t.red === t.blue ? 'The teams tied!' : `The ${t.red > t.blue ? 'red' : 'blue'} team wins!`) : '';
    const tied = top && top.score > 0 ? list.filter((x) => x.score === top.score).map((x) => x.nickname) : [];
    const won = !tied.length ? 'Nobody scored. Let’s call it a warm-up.' : tied.length > 1 ? `It’s a tie! ${names(tied)}, with ${plural(top.score, 'point')}!` : `${str(top.nickname)} wins with ${plural(top.score, 'point')}!`;
    return fit([team, won, ...arr(awards).map((a) => `${str(a.title)}: ${str(a.name)}`)], 260);
  }

  /** What is said as this screen appears; null = nothing. A game without its own words has its prompt read.
   * @param {any} s @param {{ title: string, name: string }[]} [awards] @returns {string | null} */
  function line(s, awards) {
    const g = s && s.gameState;
    if (!g) return null;
    if (s.phase === 'gameover') return gameover(s, awards);
    const own = GAMES[g.gameId];
    if (own) return own.line(s) || null;
    return /reveal|result/.test(s.phase) ? null : g.prompt || g.question || g.blackCard || null;
  }
  /** @param {any} s @returns {Step[]} */
  function steps(s) {
    const g = s && s.gameState, own = g && s.phase !== 'gameover' ? GAMES[g.gameId] : null;
    return own && own.steps ? own.steps(s) : [];
  }

  const api = { line, steps, games: GAMES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined' && window.Rumpus) window.Rumpus.narration = api;
})();

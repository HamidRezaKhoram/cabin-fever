// Every button these games draw on a phone must be one the TV takes: press each kind of button the real
// screens show, in every phase, with 3 to 12 players and somebody leaving, and see that it changed something.
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const vm = require('vm');
process.env.RUMPUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-buttons-'));
const { test } = require('node:test');
const assert = require('node:assert');
const { makeRng } = require('../../games/rng');

const read = (/** @type {string} */ f) => fs.readFileSync(path.join(__dirname, '../../public', f), 'utf8');
const esc = (/** @type {unknown} */ s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** @type {Record<string, any>} */ const screens = {};
vm.runInNewContext(read('games.js'), { window: { addEventListener() {}, Rumpus: { esc, av: () => '', signed: String, clock: { add() {} }, scoredList: () => '', register: (/** @type {string} */ id, /** @type {any} */ g) => { screens[id] = g; } } },
  document: { addEventListener() {}, getElementsByClassName: () => [] }, console });
const play = read('play.js');
const legacy = vm.runInNewContext(`(() => { const waiting = (t) => t; ${play.slice(play.indexOf('function legacyPlayer('), play.indexOf('let sendSeq = 0;'))} return legacyPlayer; })()`, { esc });

/** The buttons and the answer box a phone shows: what each one sends. @param {string} html @param {any} g @param {string} text */
function controls(html, g, text) {
  const list = [...html.matchAll(/<button([^>]*)>/g)].filter((m) => !/\sdisabled/.test(m[1])).map((m) => /data-send=(?:"([^"]*)"|'([^']*)')/.exec(m[1]))
    .map((m) => m && JSON.parse((m[1] || m[2]).replace(/&quot;/g, '"').replace(/&amp;/g, '&'))).filter(Boolean);
  const n = [...html.matchAll(/data-herd="/g)].length;
  if (n > 1) list.push({ herd: [0, n - 1] });
  if (/class="text-form"/.test(html)) list.push(Number.isInteger(g.slot) ? { text, slot: g.slot } : { text });
  return list;
}

for (const id of ['majority', 'quiplash', 'fibbage', 'cah']) {
  test(`${id}: every button on the phone is one the TV takes`, () => {
    const Game = require('../../games/' + id);
    for (const [n, seed] of [[3, 1], [4, 2], [5, 3], [8, 4], [12, 5]]) {
      const rng = makeRng(seed);
      const room = /** @type {any} */ ({ code: 'TEST', settings: { rounds: 3, spicy: false },
        players: new Map(Array.from({ length: n }, (_, i) => ['p' + i, { id: 'p' + i, nickname: 'N' + i, score: 0, connected: true }])) });
      /** @type {any} */ const game = new Game(room, () => {});
      room.game = game;
      try {
        game.start();
        let pressed = 0;
        for (let step = 0; step < 3000 && game.phase !== 'gameover'; step++) {
          let any = false;
          for (const pid of rng.shuffle([...room.players.keys()])) {
            const v = game.playerView(pid);
            if (game.phase === 'gameover') break;
            const html = screens[id] ? screens[id].player({ phase: game.phase, ...v }) : legacy(game.phase, v.gameState, v.you);
            const can = controls(html, v.gameState, `answer ${rng.int(0, 5)} ${step}`);
            if (!can.length) continue;
            const payload = rng.pick(can);
            const before = JSON.stringify([game.phase, game.round, game.playerView(pid)]);
            const took = game.handleSubmit(pid, payload);
            const at = `${id}, ${n} players, ${game.phase}: ${JSON.stringify(payload)}`;
            assert.notStrictEqual(took, false, at + ' was refused');
            assert.notStrictEqual(JSON.stringify([game.phase, game.round, game.playerView(pid)]), before, at + ' did nothing');
            any = true; pressed++;
          }
          if (n > 4 && step === 4) { const gone = [...room.players.keys()][1]; room.players.delete(gone); game.onPlayerLeft(gone); }
          if (!any) game.skip();
        }
        assert.strictEqual(game.phase, 'gameover');
        assert.ok(pressed > n, `${pressed} presses`);
      } finally { game.destroy(); }
    }
  });
}

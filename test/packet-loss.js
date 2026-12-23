// Packet-loss correctness: the same full room and tap/keep-warm rates as load.test.js, but every
// answer is also retried with the same submission id. scripts/load-harsh.sh runs this with 1% random packet
// loss. TCP retransmission delays are reported, not treated as a steady p99 server-latency budget;
// the p95 responsiveness budget still applies, and reliable delivery is checked exactly.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startServer, until, makeHost, makePlayer } = require('./helpers');

const N = 12;
const ROUNDS = 8;
const EXPECTED = N * ROUNDS;
const SLACK = parseInt(process.env.LOAD_SLACK_MS || '0', 10);
/** @param {number[]} xs @param {number} q */
const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };

test('packet loss: every answer and same-id retry is acknowledged, counted once, and finishes', { timeout: 90000 }, async () => {
  const srv = await startServer({ RUMPUS_DEBUG: 'perf', RUMPUS_TRIVIA_ROUNDS: String(ROUNDS), RUMPUS_TRIVIA_QUESTION_MS: '1500', RUMPUS_TRIVIA_REVEAL_MS: '300' });
  /** @type {NodeJS.Timeout[]} */
  const timers = [];
  try {
    const h = await makeHost(srv);
    const ps = [];
    for (let i = 0; i < N; i++) ps.push(await makePlayer(srv, h.code, `P${i}`));
    await until(() => h.state.players.length === N, '12 joined');
    /** @type {number[]} */ const originalAcks = [];
    /** @type {number[]} */ const retryAcks = [];
    /** @type {any[]} */ const badAcks = [];
    /** @type {Map<number, any[]>} */ const reveals = new Map();
    h.sock.on('room:stateUpdate', (s) => {
      if (s.phase === 'trivia-reveal' && !reveals.has(s.gameState.round)) reveals.set(s.gameState.round, s.gameState.scored);
    });
    for (const [i, p] of ps.entries()) {
      const sent = new Set();
      let last = null;
      p.sock.on('room:stateUpdate', (s) => {
        if (s.phase === 'trivia-category' && s.you.isChooser) p.submit({ choice: 0 });
        if (s.phase !== 'trivia-question' || s.you.answered) return;
        const round = s.gameState.round;
        if (sent.has(round)) return;
        sent.add(round);
        const msg = { payload: { choice: 0 }, sid: `packet-loss:${i}:${round}` };
        last = msg;
        const started = Date.now();
        const record = (times, kind, res) => {
          times.push(Date.now() - started);
          if (!res || res.ok !== true) badAcks.push({ kind, player: i, round, response: res });
        };
        p.sock.emit('player:submit', msg, (res) => record(originalAcks, 'original', res));
        // A phone whose confirmation was lost reuses the id: this must not answer twice.
        p.sock.emit('player:submit', msg, (res) => record(retryAcks, 'retry', res));
      });
      // The same id is always a duplicate, even if the next question has already started.
      timers.push(setInterval(() => { if (last) p.sock.emit('player:submit', last, () => {}); }, 50));
      timers.push(setInterval(() => p.sock.volatile.emit('k'), 200));
    }
    h.emit('host:startGame', { gameId: 'trivia' });
    await h.phase('gameover', 60000);
    timers.forEach(clearInterval);
    await until(() => originalAcks.length >= EXPECTED && retryAcks.length >= EXPECTED && reveals.size >= ROUNDS, 'all answers, retries and reveals', 15000);

    assert.deepStrictEqual(badAcks, [], 'every original and retry was accepted');
    assert.strictEqual(originalAcks.length, EXPECTED, 'one original acknowledgement per player and question');
    assert.strictEqual(retryAcks.length, EXPECTED, 'one retry acknowledgement per player and question');
    assert.strictEqual(reveals.size, ROUNDS, 'every question reached its reveal');
    for (const [round, scored] of reveals) {
      assert.strictEqual(scored.length, N, `round ${round}: one score row per player, not two after retries`);
      assert.strictEqual(new Set(scored.map((row) => row.nickname)).size, N, `round ${round}: every player scored exactly once`);
    }
    const ack95 = pct(originalAcks, 0.95);
    const slowest = Math.max(...originalAcks, ...retryAcks);
    if (process.env.LOAD_REPORT) console.log(`# load: packet loss — ${EXPECTED} answers + ${EXPECTED} same-id retries all counted once, ack p95 ${ack95} ms, slowest ${slowest} ms`);
    assert.ok(ack95 <= 60 + SLACK, `packet-loss tap round trip p95 ${ack95} ms`);
  } finally { timers.forEach(clearInterval); await srv.stop(); }
});

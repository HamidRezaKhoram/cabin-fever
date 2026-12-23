/* Cottage Olympics: the how-to-play slides on the TV before each event (⚙ Settings → 🎓 turns them off).
 * Three per event — what you see, what you do, how you win — each a caption and a small looping pixel
 * drawing on the shared 30 fps clock. The server says when the first slide starts and how long each one
 * stays (games/minigames.js `how`), so the picture never depends on when the page was drawn.
 * AGPLv3 — see LICENSE.
 */
'use strict';

(function () {
  const R = window.Rumpus;
  const W = 320, H = 150;
  const RED = '#ff5e5e', YELLOW = '#ffd23f', BLUE = '#4fc3f7', GREEN = '#7ed957', WHITE = '#f4f1e8', DARK = '#14121f', WOOD = '#a86f45', LAKE = '#1f4f7a', GREY = '#8a8fa3';
  /** @type {CanvasRenderingContext2D} */
  let g;
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {string} c */
  const box = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
  /** @param {string} s @param {number} x @param {number} y @param {string} [c] @param {number} [size] */
  const text = (s, x, y, c = WHITE, size = 12) => { g.fillStyle = c; g.font = `${size}px "Press Start 2P", monospace`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, Math.round(x), Math.round(y)); };
  /** A stepped straight line of square dots. @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 @param {string} c @param {number} [s] */
  const line = (x0, y0, x1, y1, c, s = 4) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (s / 2))); for (let i = 0; i <= n; i++) box(x0 + ((x1 - x0) * i) / n - s / 2, y0 + ((y1 - y0) * i) / n - s / 2, s, s, c); };
  const PH = { x: 214, y: 12, w: 78, h: 126 }, TV = { x: 22, y: 20, w: 160, h: 96 };
  /** The phone, its screen in `c`. @param {string} [c] */
  const phone = (c = '#2b2745') => { box(PH.x - 4, PH.y - 4, PH.w + 8, PH.h + 8, DARK); box(PH.x, PH.y, PH.w, PH.h, WHITE); box(PH.x + 4, PH.y + 8, PH.w - 8, PH.h - 18, c); };
  /** The TV, its screen in `c`. @param {string} [c] */
  const tv = (c = '#16324f') => { box(TV.x - 4, TV.y - 4, TV.w + 8, TV.h + 8, DARK); box(TV.x, TV.y, TV.w, TV.h, WOOD); box(TV.x + 5, TV.y + 5, TV.w - 10, TV.h - 10, c); box(TV.x + 20, TV.y + TV.h + 4, 10, 10, DARK); box(TV.x + TV.w - 30, TV.y + TV.h + 4, 10, 10, DARK); };
  /** A pointing finger whose tip is at x, y; pressed = a ring around it. @param {number} x @param {number} y @param {boolean} [down] */
  const finger = (x, y, down = false) => {
    if (down) { box(x - 9, y - 9, 18, 3, WHITE); box(x - 9, y + 6, 18, 3, WHITE); box(x - 9, y - 9, 3, 18, WHITE); box(x + 6, y - 9, 3, 18, WHITE); }
    const o = down ? 0 : 5;
    box(x - 4, y + o, 10, 26, DARK); box(x - 2, y + 2 + o, 6, 24, '#e0a878'); box(x - 8, y + 16 + o, 22, 18, DARK); box(x - 6, y + 18 + o, 18, 14, '#e0a878');
  };
  /** A medal over the winner. @param {number} x @param {number} y @param {number} t */
  const medal = (x, y, t) => { const b = Math.floor(t * 4) % 2; box(x - 6, y - 18 - b, 4, 10, RED); box(x + 2, y - 18 - b, 4, 10, BLUE); box(x - 8, y - 9 - b, 16, 16, DARK); box(x - 6, y - 7 - b, 12, 12, YELLOW); text('1', x + 1, y - b, DARK, 8); };
  /** Score bars, the first one winning. @param {number} t @param {string[]} [labels] */
  const bars = (t, labels = []) => { [130, 92, 60].forEach((w, i) => { const y = 34 + i * 34; box(70, y, w * Math.min(1, t / 1.4), 20, [YELLOW, BLUE, RED][i]); box(36, y - 2, 24, 24, DARK); box(39, y + 1, 18, 18, [YELLOW, BLUE, RED][i]); if (labels[i] && t > 1.2) text(labels[i], 86 + w + 26, y + 11); }); if (t > 1.2) medal(48, 30, t); };
  /** @param {number} t @param {number} [hz] is a repeating tap down right now? */
  const tapping = (t, hz = 4) => (t * hz) % 1 < 0.5;
  /** A label button on the phone. @param {string} s @param {string} c @param {boolean} [down] */
  const button = (s, c, down = false) => { box(PH.x + 10, PH.y + 38 + (down ? 3 : 0), PH.w - 20, 40, c); text(s, PH.x + PH.w / 2, PH.y + 59 + (down ? 3 : 0), DARK, 10); };
  const cx = PH.x + PH.w / 2, cy = PH.y + 58;
  /** @param {number} x @param {number} y @param {number} t */
  const bug = (x, y, t) => { box(x - 3, y - 3, 6, 8, DARK); const f = Math.floor(t * 12) % 2; box(x - 9, y - 6 + f * 3, 6, 4, '#c9d6e8'); box(x + 3, y - 6 + f * 3, 6, 4, '#c9d6e8'); };
  /** @param {number} x @param {number} y @param {boolean} loon */
  const bird = (x, y, loon) => { box(x - 9, y, 18, 8, loon ? DARK : '#c98b4a'); box(x + 5, y - 9, 8, 10, loon ? DARK : GREEN); box(x + 13, y - 5, 5, 3, loon ? GREY : YELLOW); if (loon) { box(x + 8, y - 7, 2, 2, RED); box(x - 6, y + 2, 2, 2, WHITE); box(x, y + 2, 2, 2, WHITE); box(x + 4, y, 5, 2, WHITE); } };
  /** An angle: a fixed arm to the right and another at `deg`. @param {number} x @param {number} y @param {number} r @param {number} deg @param {string} c */
  const angle = (x, y, r, deg, c) => { line(x, y, x + r, y, GREY); const a = (-deg * Math.PI) / 180; line(x, y, x + Math.cos(a) * r, y + Math.sin(a) * r, c); box(x - 4, y - 4, 8, 8, WHITE); };
  /** The balance pad's drifting ring. @param {number} t */
  const ring = (t) => ({ x: cx + Math.sin(t * 1.7) * 14, y: cy + 4 + Math.cos(t * 1.3) * 20 });
  /** @param {{ x: number, y: number }} p @param {string} c */
  const drawRing = (p, c) => { for (let i = 0; i < 20; i++) { const a = (i / 20) * 6.283; box(p.x + Math.cos(a) * 15 - 2, p.y + Math.sin(a) * 15 - 2, 4, 4, c); } };
  /** Skip Stones' meter: green zone and arrow at `v` (0–1). @param {number} v */
  const meter = (v) => { box(PH.x + 8, PH.y + 24, PH.w - 16, 16, RED); box(PH.x + 32, PH.y + 24, 18, 16, GREEN); box(PH.x + 8 + v * (PH.w - 20), PH.y + 18, 4, 28, WHITE); };
  /** @param {number} t */
  const swing = (t) => { const x = (t / 1.4) % 1; return x < 0.5 ? x * 2 : 2 - x * 2; };
  /** The ball's flight, 0–1. @param {number} f */
  const arc = (f) => ({ x: TV.x + 14 + f * 126, y: TV.y + TV.h - 16 - 60 * 4 * f * (1 - f) });
  const field = () => { tv(); box(TV.x + 5, TV.y + TV.h - 15, TV.w - 10, 10, '#2f5d2a'); };
  const fog = () => { for (let y = 0; y < 71; y += 8) box(TV.x + 66, TV.y + 5 + y, 89, 8, (y / 8) % 2 ? '#c8d2de' : '#b0bccc'); };
  const FLIES = [[20, 20], [48, 52], [74, 26], [96, 60], [122, 34], [136, 66], [34, 70], [110, 16], [62, 72]];
  /** @param {number} t @param {number} [gone] 0–1: how far they have flown off */
  const flies = (t, gone = 0) => { tv('#141b33'); FLIES.forEach(([x, y], i) => { const y2 = y - gone * 90; if (y2 > 6 && (Math.floor(t * 3) + i) % 4) box(TV.x + x, TV.y + y2, 5, 5, i % 3 ? YELLOW : '#a89a3a'); }); };
  const SEQ = [0, 2, 1, 3], COL = [RED, YELLOW, BLUE, GREEN];
  /** The phone's four coloured keys, one lit. @param {number} lit */
  const keys = (lit) => { phone(DARK); for (let i = 0; i < 4; i++) { const x = PH.x + 8 + (i % 2) * 33, y = PH.y + 16 + (i >> 1) * 46; box(x, y, 29, 42, COL[i]); if (i !== lit) { g.globalAlpha = 0.45; box(x, y, 29, 42, DARK); g.globalAlpha = 1; } } };
  /** @param {number} i */
  const keyAt = (i) => ({ x: PH.x + 22 + (i % 2) * 33, y: PH.y + 34 + (i >> 1) * 46 });
  /** A pile of n logs. @param {number} n @param {number} [w] */
  const pile = (n, w = 46) => { for (let i = 0; i < n; i++) { box(cx - w / 2, PH.y + 102 - i * 12, w, 11, WOOD); box(cx - w / 2, PH.y + 102 - i * 12, 4, 11, '#e6c08f'); } };
  /** @param {number} x @param {number} y @param {string} c */
  const mallow = (x, y, c) => { line(x - 50, y + 26, x, y + 4, WOOD); box(x - 9, y - 9, 20, 18, DARK); box(x - 7, y - 7, 16, 14, c); };
  /** @param {number} x @param {number} y @param {number} t */
  const fire = (x, y, t) => { const f = Math.floor(t * 8) % 2; box(x - 20, y, 40, 7, WOOD); box(x - 13, y - 16 - f * 4, 26, 17 + f * 4, RED); box(x - 7, y - 11 + f * 3, 14, 12 - f * 3, YELLOW); };
  /** @param {number} y @param {number} [cut] 0–1 */
  const rope = (y, cut) => { for (let x = 40; x < 280; x += 8) box(x, y, 8, 10, (x / 8) % 2 ? WOOD : '#d4a373'); text('1', 40, y + 26); text('1000', 270, y + 26); if (cut != null) box(40 + cut * 240 - 2, y - 14, 5, 36, RED); };
  /** @param {number} x @param {number} y @param {string} c */
  const canoe = (x, y, c) => { box(x - 28, y, 56, 9, c); box(x - 34, y - 4, 8, 9, c); box(x + 26, y - 4, 8, 9, c); box(x - 4, y - 14, 9, 14, WHITE); };

  /** A slide with only the phone in it: centred. @param {(t: number) => void} draw @returns {(t: number) => void} */
  const solo = (draw) => (t) => { g.save(); g.translate(W / 2 - cx, 0); draw(t); g.restore(); };

  /** Each event's three slides: [English, French, drawing(seconds into the slide)].
   * @type {Record<string, [string, string, (t: number) => void][]>} */
  const SLIDES = {
    tug: [
      ['Your phone is one big button', 'Ton téléphone est un gros bouton', solo(() => { phone(); button('TAP!', GREEN); })],
      ['Tap it as fast as you can', 'Tape le plus vite possible', (t) => { const d = tapping(t, 6); phone(); button('TAP!', GREEN, d); finger(cx, cy + 6, d); text(String(Math.floor(t * 6)), 100, 75, YELLOW, 32); }],
      ['Most taps wins — with teams, pull the flag', 'Le plus de tapes gagne. En équipe : tirez le drapeau', (t) => { box(0, 84, W, 66, LAKE); for (let x = 30; x < 290; x += 8) box(x, 70, 8, 6, WOOD); const f = 160 - Math.min(80, t * 34) + (Math.floor(t * 6) % 2) * 5; box(f, 46, 4, 32, WHITE); box(f + 4, 46, 20, 14, RED); box(24, 52, 20, 26, RED); box(276, 52, 20, 26, BLUE); }],
    ],
    quickdraw: [
      ['The phone says WAIT… so wait!', 'Le téléphone dit ATTENDS… alors attends !', solo((t) => { phone(RED); text('WAIT', cx, cy, WHITE, 12); finger(cx + 26, cy + 30 + Math.sin(t * 5) * 2); })],
      ['When it says GO, tap right away', 'À GO, tape tout de suite', solo((t) => { const go = t % 1.6 > 0.7, d = t % 1.6 > 0.95; phone(go ? GREEN : RED); text(go ? 'GO!' : 'WAIT', cx, cy - 16, go ? DARK : WHITE, 12); finger(cx, cy + 14, d); })],
      ['Too early? SPLASH, no points', 'Trop tôt ? PLOUF, zéro point', (t) => { box(0, 96, W, 54, LAKE); box(60, 88, 100, 8, WOOD); const f = Math.min(1, (t % 2) / 0.7); if (f < 1) box(170 + f * 34, 60 + f * f * 40, 16, 22, RED); else for (let i = -2; i <= 2; i++) box(210 + i * 13, 92 - (3 - Math.abs(i)) * 11 * Math.max(0, 1.6 - t % 2), 7, 9, WHITE); text('SPLASH!', 210, 30, BLUE, 14); }],
    ],
    fireflies: [
      ['Fireflies light up on the TV', 'Des lucioles s’allument sur la télé', (t) => { flies(t); phone(); text('?', cx, cy, WHITE, 24); }],
      ['Count them before they fly off', 'Compte-les avant qu’elles s’envolent', (t) => { flies(t, Math.max(0, t - 1.3)); phone(); text(String(Math.min(9, Math.floor(t * 6))), cx, cy, YELLOW, 24); }],
      ['Type your guess: closest wins', 'Écris ton nombre : le plus proche gagne', (t) => { tv('#141b33'); text('9', TV.x + 80, TV.y + 48, YELLOW, 32); phone(); box(PH.x + 12, cy - 14, PH.w - 24, 28, WHITE); text(t > 0.7 ? '8' : '', cx, cy, DARK, 14); if (t > 1.1) medal(cx, PH.y + 32, t); }],
    ],
    roast: [
      ['The TV shows a time, like 3.0 s', 'La télé donne un temps, comme 3,0 s', (t) => { tv(); text('3.0 s', TV.x + 80, TV.y + 48, YELLOW, 20); phone(); button('HOLD', WHITE); fire(cx, PH.y + 108, t); }],
      ['Hold the button and count in your head', 'Garde le doigt dessus et compte dans ta tête', (t) => { const n = Math.min(1, t / 2.4); fire(100, 128, t); mallow(100, 78, n < 0.5 ? WHITE : '#e6b878'); phone(); button('HOLD', YELLOW, true); finger(cx, cy + 6, true); }],
      ['Let go on time. Too long = burnt!', 'Lâche à temps. Trop long = brûlé !', (t) => { fire(82, 128, t); mallow(82, 78, '#d99a4e'); text('3.0', 82, 34, GREEN, 14); fire(232, 128, t + 0.1); mallow(232, 78, '#241a14'); text('5.1', 232, 34, RED, 14); medal(130, 74, t); }],
    ],
    skip: [
      ['An arrow swings back and forth', 'Une flèche va et vient', (t) => { box(0, 104, 200, 46, LAKE); box(20, 96, 22, 8, GREY); phone(); meter(swing(t)); }],
      ['Tap when it is in the green', 'Tape quand elle est dans le vert', (t) => { const h = t % 1.6 > 0.7; box(0, 104, 200, 46, LAKE); phone(); meter(h ? 0.5 : swing(t % 1.6 * 0.5)); button('THROW', GREEN, h); finger(cx, cy + 12, h); }],
      ['Three throws: most skips wins', 'Trois lancers : le plus de ricochets gagne', (t) => { box(0, 100, W, 50, LAKE); const x = Math.min(280, 30 + t * 120), n = (x - 30) / 50; for (let i = 1; i <= n; i++) box(30 + i * 50 - 8, 102, 18, 4, WHITE); box(x, 90 - Math.abs(Math.sin(n * Math.PI)) * 30, 16, 8, GREY); text(`${Math.floor(n)} skips`, 160, 28, YELLOW, 14); }],
    ],
    spot: [
      ['One loon hides among the ducks', 'Un huard se cache parmi les canards', () => { tv(LAKE); for (let i = 0; i < 6; i++) bird(TV.x + 32 + (i % 3) * 46, TV.y + 32 + (i > 2 ? 38 : 0), i === 4); phone(); text('?', cx, cy, WHITE, 24); }],
      ['Find it and tap the same spot', 'Trouve-le et tape la même case', (t) => { const d = t > 1; tv(LAKE); for (let i = 0; i < 6; i++) bird(TV.x + 32 + (i % 3) * 46, TV.y + 32 + (i > 2 ? 38 : 0), i === 4); phone(DARK); for (let i = 0; i < 6; i++) box(PH.x + 8 + (i % 3) * 22, PH.y + 24 + (i > 2 ? 34 : 0), 18, 28, d && i === 4 ? GREEN : GREY); finger(PH.x + 39, PH.y + 72, d); }],
      ['First right answer wins. One try!', 'La première bonne réponse gagne. Un seul essai !', (t) => bars(t, ['1.2 s', '1.9 s', 'X'])],
    ],
    swat: [
      ['Mosquitoes land on your phone', 'Des moustiques se posent sur ton téléphone', solo((t) => { phone('#3f6b3a'); bug(cx - 18, cy - 24 + Math.sin(t * 5) * 3, t); bug(cx + 16, cy + 6, t); bug(cx - 8, cy + 34, t); bug(80 + t * 40, 60 + Math.sin(t * 6) * 12, t); })],
      ['Tap them before they leave', 'Tape-les avant qu’ils partent', solo((t) => { const i = Math.floor(t / 0.8) % 3, d = t % 0.8 > 0.35, s = [[-18, -24], [16, 2], [-8, 26]]; phone('#3f6b3a'); s.forEach(([x, y], k) => { if (k === i && d) { text('POW', cx + x, cy + y - 14, YELLOW, 8); } else if (k >= i) bug(cx + x, cy + y, t); }); finger(cx + s[i][0], cy + s[i][1], d); })],
      ['Most swats wins', 'Le plus de moustiques gagne', (t) => bars(t, ['14', '10', '6'])],
    ],
    balance: [
      ['A ring drifts around your phone', 'Un anneau se promène sur ton téléphone', solo((t) => { phone(LAKE); drawRing(ring(t), YELLOW); })],
      ['Keep one finger inside it', 'Garde un doigt dedans', solo((t) => { const p = ring(t); phone(LAKE); drawRing(p, GREEN); finger(p.x, p.y, true); })],
      ['Longest inside wins. Don’t lift!', 'Le plus longtemps dedans gagne. Ne lâche pas !', (t) => bars(t, ['92%', '70%', '45%'])],
    ],
    paddle: [
      ['Two buttons: LEFT and RIGHT', 'Deux boutons : GAUCHE et DROITE', () => { phone(DARK); box(PH.x + 8, PH.y + 24, 29, 74, BLUE); box(PH.x + 41, PH.y + 24, 29, 74, YELLOW); text('L', PH.x + 23, cy, DARK, 14); text('R', PH.x + 56, cy, DARK, 14); box(0, 104, 200, 46, LAKE); canoe(90, 98, RED); }],
      ['Tap left, right, left, right…', 'Tape gauche, droite, gauche, droite…', (t) => { const r = Math.floor(t * 4) % 2 === 1; phone(DARK); box(PH.x + 8, PH.y + 24, 29, 74, r ? GREY : BLUE); box(PH.x + 41, PH.y + 24, 29, 74, r ? YELLOW : GREY); finger(PH.x + (r ? 56 : 23), cy, (t * 4) % 1 < 0.6); box(0, 104, 200, 46, LAKE); canoe(40 + t * 40, 98, RED); }],
      ['The same side twice doesn’t count', 'Deux fois du même côté ne compte pas', (t) => { box(0, 60, W, 90, LAKE); canoe(60 + Math.min(200, t * 80), 78, YELLOW); canoe(60 + Math.min(60, t * 24), 120, RED); text('L R L R', 90, 26, YELLOW); text('L L L L', 236, 26, RED); }],
    ],
    simon: [
      ['Four sparks flash on the TV', 'Quatre étincelles brillent sur la télé', (t) => { const i = Math.floor(t / 0.6) % 4; tv(DARK); if (t % 0.6 < 0.42) box(TV.x + 60, TV.y + 28, 40, 40, COL[SEQ[i]]); text(String(i + 1), TV.x + 22, TV.y + 22, WHITE, 10); keys(-1); }],
      ['Tap the colours in the same order', 'Tape les couleurs dans le même ordre', (t) => { const i = Math.floor(t / 0.6) % 4, d = t % 0.6 > 0.2, p = keyAt(SEQ[i]); SEQ.forEach((c, k) => box(24 + k * 40, 58, 30, 30, k <= i ? COL[c] : '#2b2745')); keys(d ? SEQ[i] : -1); finger(p.x, p.y, d); }],
      ['All right and fastest wins', 'Tout juste et le plus vite gagne', (t) => bars(t, ['2.1 s', '3.0 s', 'X'])],
    ],
    stack: [
      ['A log slides over the pile', 'Une bûche glisse au-dessus de la pile', solo((t) => { phone('#16324f'); pile(3); box(cx - 23 + Math.sin(t * 3) * 14, PH.y + 40, 46, 11, YELLOW); })],
      ['Tap to drop it straight', 'Tape pour la laisser tomber bien droit', solo((t) => { const d = t % 1.6 > 0.8; phone('#16324f'); pile(d ? 4 : 3); if (!d) box(cx - 23 + Math.sin((t % 1.6) * 3.9) * 14, PH.y + 40, 46, 11, YELLOW); finger(cx, PH.y + 84, d); })],
      ['Miss the edge and it shrinks. Tallest wins', 'Si ça dépasse, elle rétrécit. La plus haute gagne', (t) => { for (let i = 0; i < 9; i++) if (i < t * 6) box(70 + (i % 2), 126 - i * 13, 54, 12, WOOD); for (let i = 0; i < 5; i++) if (i < t * 6) box(210 + i * 5, 126 - i * 13, 54 - i * 10, 12, WOOD); if (t > 1.5) medal(97, 18, t); }],
    ],
    track: [
      ['A ball flies… into the fog', 'Une balle s’envole… dans le brouillard', (t) => { const f = Math.min(1, (t % 2) / 1.6), p = arc(f); field(); box(p.x - 4, p.y - 4, 9, 9, WHITE); fog(); phone(); }],
      ['Tap where it will land', 'Tape là où elle va tomber', (t) => { const d = t > 1; field(); for (let i = 0; i < 9; i++) { const p = arc(i * 0.045); box(p.x, p.y, 3, 3, WHITE); } fog(); phone(); box(PH.x + 8, cy, PH.w - 16, 8, '#2f5d2a'); if (d) box(PH.x + 56, cy - 18, 4, 18, YELLOW); finger(PH.x + 58, cy + 8, d); }],
      ['Closest to the real spot wins', 'Le plus proche du vrai point gagne', (t) => { field(); const n = Math.min(24, t * 16); for (let i = 0; i <= n; i++) { const p = arc(i / 24); box(p.x, p.y, 3, 3, WHITE); } box(TV.x + 126, TV.y + 62, 3, 20, WHITE); box(TV.x + 129, TV.y + 62, 12, 9, YELLOW); if (t > 1.6) medal(TV.x + 134, TV.y + 52, t); phone(); text('+300', cx, cy, YELLOW, 12); }],
    ],
    angle: [
      ['The TV names an angle, like 60°', 'La télé donne un angle, comme 60°', () => { tv(); text('60°', TV.x + 82, TV.y + 48, YELLOW, 24); phone(); angle(cx - 14, cy + 18, 40, 0, YELLOW); }],
      ['Drag to swing the arm', 'Glisse pour tourner le bras', solo((t) => { const a = Math.min(58, t * 34), r = (-a * Math.PI) / 180, x = cx - 14, y = cy + 18; phone(); angle(x, y, 40, a, YELLOW); finger(x + Math.cos(r) * 40, y + Math.sin(r) * 40, true); })],
      ['Lock it in: closest angle wins', 'Valide : l’angle le plus proche gagne', (t) => { angle(60, 110, 70, 58, YELLOW); text('58°', 100, 30, YELLOW, 14); angle(200, 110, 70, 32, RED); text('32°', 240, 30, RED, 14); if (t > 0.8) medal(40, 60, t); }],
    ],
    split: [
      ['The rope runs from 1 to 1000', 'La corde va de 1 à 1000', () => { rope(74); text('700', 160, 34, YELLOW, 24); }],
      ['Tap where the number would be', 'Tape là où serait le nombre', (t) => { const d = t > 0.9; rope(60, d ? 0.7 : undefined); text('700', 160, 24, YELLOW, 20); finger(40 + 0.7 * 240, 72, d); }],
      ['Look out: it can be flipped! Closest wins', 'Attention : elle peut être inversée ! Le plus proche gagne', (t) => { const flip = t % 2 > 1; rope(74, flip ? 0.3 : 0.7); text('700', 160, 24, YELLOW, 20); box(26, 88, 50, 26, DARK); box(244, 88, 56, 26, DARK); text(flip ? '1000' : '1', 50, 100, flip ? YELLOW : WHITE); text(flip ? '1' : '1000', 270, 100, flip ? YELLOW : WHITE); if (t > 0.4) medal(flip ? 112 : 208, 50, t); }],
    ],
  };

  /** Which slide shows `ms` after the first one began. @param {number} ms @param {number} each @returns {number} */
  const slideAt = (ms, each) => Math.max(0, Math.min(2, Math.floor(ms / Math.max(1, each))));
  /** The slides' place on the TV. @param {{ mini: string, how: { at: number, ms: number } }} gs */
  const html = (gs) => `<div class="mg-how" data-mini="${gs.mini}"><canvas class="mg-how-pic" width="${W}" height="${H}" data-live data-at="${gs.how.at}" data-ms="${gs.how.ms}" data-mini="${gs.mini}" aria-hidden="true"></canvas>
    <p class="mg-how-cap" data-live>${caption(gs.mini, 0)}</p></div>`;
  /** @param {string} mini @param {number} i */
  function caption(mini, i) { const s = (SLIDES[mini] || [])[i]; return s ? `${i + 1}. ${s[R.i18n && R.i18n.lang() === 'fr' ? 1 : 0]}` : ''; }

  const pics = document.getElementsByClassName('mg-how-pic'); // live: no page search per frame
  R.clock.add(() => {
    const el = pics[0];
    if (!el || el.nodeName !== 'CANVAS') return;
    const cv = /** @type {HTMLCanvasElement} */ (el);
    const ctx = cv.getContext('2d'), slides = SLIDES[cv.dataset.mini || ''];
    if (!ctx || !slides) return;
    const each = Number(cv.dataset.ms) || 1, ms = Math.max(0, R.time.now() - Number(cv.dataset.at));
    const i = slideAt(ms, each);
    g = ctx;
    g.imageSmoothingEnabled = false;
    box(0, 0, W, H, '#241f3d');
    slides[i][2]((ms - i * each) / 1000);
    const cap = cv.parentElement && cv.parentElement.querySelector('.mg-how-cap');
    const say = caption(cv.dataset.mini || '', i);
    if (cap && cap.textContent !== say) cap.textContent = say;
  });

  R.mgHowto = { SLIDES, html, slideAt };
})();

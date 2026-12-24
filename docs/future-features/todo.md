# To do — everything still open (as of Nov 11 2026)

One list of what is not done, not verified, or knowingly limited. Sizes: **S** an hour or two,
**M** a day, **L** several days. "Where" is the first file to open.

## 1. Check on real devices (nothing here has been, only simulated phones and a headless browser)

| # | What to check | How | Where it lives |
|---|---|---|---|
| 1.1 | **TV reload with real phones (website version).** The room is restored, but the TV must take its room name back at the PeerJS service; retries are in place, untested against the real service. | Start a room on the website, join with 2 phones, reload the TV page mid-game. Phones should be back within ~10 s. | `web/host-entry.js` `listen` |
| 1.2 | **Sleeping phones.** How fast a phone that slept 10 s / 1 min / 10 min gets its seat back, on iPhone and Android. | Lock the phone, wait, unlock; watch the dot in the phone header. | `public/play.js`, `web/net.js` `heartbeat` |
| 1.3 | **Wi-Fi keep-awake ping** (a tiny message every 200 ms): does it actually cut lag on the cottage router? Battery cost over an evening? | Compare a game with and without (`WARM_MS` in `public/play.js`). | `public/play.js` |
| 1.4 | **Fast WebRTC channel** on real Wi-Fi: does Lantern Lake steer more smoothly on the website version than in Docker? | Play both; look for boats that stutter or drift. | `web/net.js` `fastChannel` |
| 1.5 | **Narrator voices by ear.** Timed, never listened to. Is UK female right? Does the server voice (Docker) sound better than the browser one? | Pick each voice in the lobby. | `public/host-character.js`, `core/voice.js` |
| 1.6 | **Australian option.** Only appears when the TV's browser has its own Australian voice (macOS, Windows, Edge). | Open the 🎙 list on the real TV device. | `public/host-character.js` `voiceList` |
| 1.7 | **Storm Watch balance** with people (bots play randomly): raccoon count, Double Trouble, the Lookout's two names, the unmask steal. | Three real games at 5, 6 and 8 players; note who wins. | `games/storm.js` |
| 1.8 | **Loon Call feel.** Timing judgement and the PERFECT / EARLY / LATE buzz on real phones, Bluetooth speakers included (they add delay). | Play the tune-up and one song per tier. | `games/looncall.js` |
| 1.9 | **Tilt controls** (need https; self-signed warning in Docker). | Lantern Lake → "Use tilt" on iPhone and Android. | `public/games.js` |
| 1.10 | **Game menu on the real TV** (checked at 720p, 768p, 1080p in a test browser). | Look at it with a full room; try 4K and browser zoom. | `.game-menu` in `public/style.css` |
| 1.11 | **Majority votes in real-time games.** "End this round" needs over half the room — too easy to grief, or fine? | Play Cottage Olympics with 4+. | `games/flow.js` |
| 1.12 | **Haptics on iPhone** (iOS 17.4+). | Tap around; feel for the tick. | `public/common.js` `haptic` |

## 2. Known limits (decide: fix, or live with)

| # | Limit | Idea | Size |
|---|---|---|---|
| 2.1 | **A reload/restart picks up trivia and Closest Cast; other games are still cut short.** | Add `save()`/`resume(data)` to each game (see `games/trivia.js`, `games/closest.js`): resume restarts the current phase with a fresh clock. Next: Cabin Superlatives, Campfire Consensus, Fish Tales. | L |
| 2.2 | **Website version needs internet to join** (free PeerJS service introduces phone and TV). | Bundle a tiny PeerJS server in Docker for LAN use, or QR-code signalling (phone scans TV, TV scans phone) for a fully offline join. | L |
| 2.3 | **Weak TVs can't run the natural voice in the browser** (2 cores: 5–7 s per line → robot voice). | Try WebGPU (`device: 'webgpu'`, fp16 model) and pick whichever is faster at start-up; needs a real GPU to test. | M |
| 2.6 | **Docker phones have no fast channel** (WebSocket = TCP). | WebTransport needs HTTP/3 and real certificates; only worth it if 1.4 shows a clear win. | L |
| 2.7 | **Locked phones disconnect.** Browsers don't allow background connections. | Nothing in a web page; a wrapped app (Capacitor) could. Out of scope unless it hurts. | L |
| 2.11 | **Phones are trusted for some results** (hold time, balance, tap times). Accepted for friends. | — | — |

## 3. Features not built yet

| # | Feature | Notes | Size |
|---|---|---|---|
| 3.9 | **New game menu** (owner: the cartridge shelf is "good but not fun", icons too alike, games hard to find). | Five directions sketched Nov 23 (cottage map, mood shelves, 3-question picker, big tiles, game wheel) — owner to pick. | L |
| 3.10 | **The Deep End: grow and check the charts** — watch which off-chart answers the room keeps judging and add them; re-run `FETCH_MISSING=1 tools/fetch-deepend.py` for any category a rate-limited run skipped; `tools/fetch-wiktionary.py` refreshes the word categories. After a chart change, rerun `tools/judge-centroids.js` (node:20-slim; a unit test fails until every category has a centre). The judge is cautious with very rare single words it has never seen ("xoloitzcuintli": the room votes) — a bigger model or a word-definition lookup could do better. | `content-src/deepend.txt` | S |
| 3.11 | **Small leftovers from the Dec 24 bug hunt.** Trivia: drop `2e13c55fd5`, `6c0da01f4c` (disputed numbers), `b8ec2abf85` (no sport named). Editor: a blank Closest Cast answer is saved as 0 (`core/admin.js`). Closest Cast still has some North American league questions. Rainy Day Cards: a Czar who falls asleep mid-judging costs up to 60 s; Fish Tales: decide on partly right answers. French gaps: the herd call, Odd Duck Out outcomes. Cabin Superlatives: names are small at 720p with a long prompt. | S each |
| 3.8 | **Send only what changed** in state updates (~2 KB → a few hundred bytes). | Partial slice shipped Dec 19 2026 (TV game list omitted during gameplay, slim phone roster + own score/team, client render no-ops); full deltas/versioning not needed on a LAN, revisit only if 1.3/1.4 show lag. | M |

## 4. Tests and tooling

| # | What | Size |
|---|---|---|
| 4.4 | **Real-broker test** for 1.1 (two browsers through the PeerJS service; needs internet, so keep it out of the default suite). | M |

## 4b. Game bug reports

- **Per-game review findings** (Nov 11 2026): `game-bug-reports.md` — the medium/low ones are not fixed yet; pick which to do. Shared: tied players don't share placings on the podium/phones (`standings()`).

## 5. Housekeeping

- **Content licences**: card packs and one trivia source are non-commercial. Personal use is fine; list them in the README before sharing the repo widely.
- **Hung test container** `c63a6ec77669` (node:20-alpine, up since Nov 10): it is ours — a `node --test test/unit/lantern.test.js` run from this repo that never exited (its output piped through `head`). Stop it with `podman rm -f c63a6ec77669`; worth checking whether the lantern test leaves a handle open when run alone.
- **Docs to refresh** after the next playtest: `playtest-findings.md`, `game-improvement-plans.md`.

## Not doing / on hold (owner's call, Nov 11 2026)

- **2.10 Admin PIN**: not needed.
- **2.2 offline PeerJS** and **2.3 WebGPU voice**: judged not high priority (Docker already works offline; WebGPU needs a real GPU to test). Still open above.
- **French** (2.4 French voice, 3.7 French content packs): on hold for now. New screens still get their few French UI lines.

## Done
- Dec 24 2026: **the narrator is heard on every line** (measured in all 16 games). Cause: on the website, late lines, lines said while the voice loaded, and French went to the browser's own speech, which many browsers don't have. Now espeak-ng ships with the site; lost parts, failed loads and slow spells recover.
- Dec 24 2026: **every game checked for bugs, one by one** (all 16; most have a `test/unit/game-<id>.test.js`). Shared: no game waits for a sleeping phone, a finished game stays finished, two more ways an Android phone stayed locked out of the website.
- Dec 23 2026: the narrator reads every question. Found: (1) games whose first screen is already a question (Fish Tales, Closest Cast, Rainy Day Cards, Campfire Consensus, Cabin Superlatives) never had that first one read; (2) a line whose first sound took over 2 s was dropped in silence, and the Docker voice needs 2.5–4 s for a 60–100 character question; (3) lines said while the voice was loading were dropped; (4) in the browser voice, preparing a line could replace a question waiting to be spoken, or leave a prepared one waiting for ever; (5) The Deep End and Two Truths started the prompt twice. Late lines now go to the classic voice.
- Dec 23 2026: every game has a length on the TV menu: Message in a Bottle 1–3 rounds (each a whole trip, reveal and vote), Storm Watch best of 3 / 5 / 7 chores (odd, so there is always a winner). The Storm Watch board names only the chore being done (with every name in it, the crew vote had to shrink to 49%). Cottage Olympics has how-to slides before each event (⚙ Settings → 🎓).
- Dec 24 2026: Android phones could not get in again (website build): the Dec 23 rule below ("the first phone to link ends the automatic offer") meant one iPhone joining, or a TV reload after "Allow this time" ran out, hid every stuck Android phone. Now each phone is judged by itself (two failed attempts in a row once anyone has been in), another phone getting in no longer closes the box, and the microphone permission is checked each time instead of remembered.
- Dec 23 2026: the "A phone can't reach the TV" box (website build) no longer appears while phones are playing: every failed attempt had its own 8 s timer that only that same attempt could cancel (PeerJS fires no `close` for a link that never opened), so a phone that slept, reloaded or retried set it off after it was back in, and "Not now" was forgotten at once. Now the first phone to link cancels them all and ends the automatic offer for that TV tab (reload included), "Not now" is final, and ⚙ Settings has a 📶 button for the Android phone that can't get in while iPhones are already playing. Minigame picture labels ("0 m … 100 m") size against the stage zoom (21–22 px in the nightly flash pass); the snapshot test checks them.
- Dec 23 2026: written answers share one look (lower case, letters/numbers/spaces: `public/answer-text.js`, on the phone, on the server and for the real answers shown beside them), and answers fill the space they are given on the TV and phones (`growList`, `fillAnswers`, `test/ui/answers.js`).
- Dec 19 2026: network/state-churn slice 1: TV gameplay updates no longer resend the static `availableGames` list (kept in lobby/gameover and the first payload after attach/resume; `host.js` caches it), phones get a slim roster (`id`, `nickname`, `avatar`, `look`) with their own `score`/`team` in `you` and no pace-threshold churn when no pace UI is shown, and client renders guard no-op work (idempotent `countdown`, cached phone header/status/pace, parse-once screen updates, cached TV sidebar/phase HTML, and skipped unchanged morph/fit). Old snapshots still render via `play.js` fallbacks; host snapshots/debug payloads keep the full shape. Focused unit tests in `test/unit/network-state.test.js`.
- Dec 18 2026: phone interaction/emoji/scroll fixes: the reaction bar now hides only for real visible text fields (not checkboxes or the hidden iPhone haptic switch, which is always blurred), keeps its measured room while hidden, and reconciles after morph/rebuild; focus/caret/scroll survive same-screen updates and focus restoration never scrolls; Send submits on pointerup within 10 px (a drag cancels it), keeps the keyboard/focus open even in WebKit, and never double-submits from its trailing click; live minigame buttons block page panning; drawing tools are 48×48 and wrap; an active first stroke counts; Bottle auto-submit retries until accepted; failed sends preserve Crush notes/replies/doodles, aim locks, and Bottle drafts; local rerenders and lobby animal updates keep their controls in place. Deterministic browser/touch/unit regressions added.
- Dec 23 2026: nightly fixes. (1) TV text that ignored the stage zoom: Track the Ball's "0 m … 100 m" (21 px), the "2× POINTS" badge (17 px on every game at ×2/×3; the lab skipped it because it blinks), points in result lists (26–27 px), "Imposter guessed", "Still writing" rows, Deep End rows, the Porch Confessions wall; the pictures and lists that forced the zoom are smaller or wider. New UI check: the most crowded screens with 8 long names. (2) The starved-server load run spent more CPU on the debug log than on the game: it now uses `RUMPUS_DEBUG=perf`; budgets unchanged. (3) Ten unit tests read one screen after waiting for another: they wait for the right one. Still open: 2 of 33 nights missed the 70 ms frame-gap budget on the *unlimited* server (85 and 110 ms); the report now prints the server loop's worst delay. Storm Watch's final screen with 8 names of 16 letters still zooms to 62% (23–27 px), and Rainy Day Cards' Czar screen with seven very long cards to 54%.
- Dec 17 2026: harsh-load packet-loss flake fixed: nightly #39 failed at tap-ack p99 293 ms (budget 270 ms) while p95 was 70 ms and server loop p99 was 6.31 ms; the original script reproduced it locally at 298 ms. Random `netem` loss causes TCP retransmission/head-of-line tails, so delay/jitter performance and loss correctness are now separate checks. All existing performance budgets stay unchanged; the new 12-phone loss run also checks every answer and same-id retry is acknowledged, scored once, and finishes. Background mashing now reuses the latest submission id (a fresh choice could answer the next question before the measured tap), and the load test waits for and requires all 96 real acknowledgements.
- Nov 24 2026: nightly lab fixes: The Deep End's reveal note and judge hint size against the stage zoom, capped like the other labels (`--unzoom75`: the full `--unzoom` fed back into the zoom and shrank the 8-player reveal to 45%; it was 25 px at 88% zoom); a lab game now fails only when its screen stops changing for 240 s (`LAB_STALL_MS`, overall cap 900 s): Storm Watch's random crew votes made it run 151–480+ s and it was on its last screen when the old 480 s cap hit. Storm's random lightning strikes now stay ≥ 2 s from the last one (one landing just after the entrance bolt made 4 flashes in a second in the flash pass).
- Nov 24 2026: The Deep End's answer judge: gte-small (34 MB, MIT) runs in a worker on the TV and scores each off-chart answer against its category's centre (`public/judge-core.js`, centres from `tools/judge-centroids.js`, which checks itself: 99% precision, ~27% of good off-chart answers counted without a vote); a clear fit skips the vote, the rest show "🤖 not sure / doubts it". Accepted off-chart answers dive by word rarity (wordfreq: Weed Bed / Drop-off / Lake Bottom, `games/rarity.js`) instead of a fixed Drop-off.
- Nov 23 2026: The Deep End (reverse-survey word game: chart depth + shared spots + room vote, Wikidata-backed answers); Cottage Olympics +3 minis (Track the Ball, Angle Match, Split the Rope) and a harder Firefly Count; Loon Call note highway, output-latency-corrected audio, pickup chime, beat haptics, wider windows, Your Call on the song's own grid; hurry music speeds up file-based songs too; the lab plays Storm Watch's leader/crew controls; idle doodles (3.1, already built) now have a unit test.

- **Playtest bug batch** (Nov 15 2026, reported after a cottage night): Android phones couldn't reach a
  website TV (📶 help on the TV; `pages.js` tests it end to end); Message in a Bottle looked like it wiped
  the drawing (the waiting screen now shows what you passed on; pads survive redraws); the doodle pad's
  "Float it" sat under the canvas; tap races capped the best tappers (15→25/s, canoe 10→20/s) and dropped
  the last batch (stop at the synced end + 400 ms grace); dead buttons after in-place updates
  (`controlsOf` rebuild); the first tap on Send eaten with the keyboard open (iPhone haptic stole focus;
  submit on pointerdown; emoji bar hidden while typing; room under the bar measured); the ▶ Next button
  under the screen's pop-in; Cottage Crush simplified (no roles). New: per-game rounds/timer on the TV
  menu, touch bots (`test/ui/touch.js`) playing every game on Android + iPhone pages.

- **Website save: memory, slow Wi-Fi, small fixes** (Nov 13 2026, review): downloads stream into the cache
  (the 169 MB voice model used to sit in memory twice, ~340 MB: a TV/phone could crash); saved copies drop
  Content-Encoding/Length; a failed response's body is cancelled. Files > 20 MB download alone in 8 MB Range
  pieces saved as they come, so a worker stopped after ~5 min carries on from the last piece instead of
  starting the model over for ever (then the pieces are joined). "No room to save" shows once per device.
  Website `fs`: write-then-rename is one localStorage write; `cf.tonight` is only rewritten when the stats or
  the room's highlights changed. Lab: sets the fewest rounds in ⚙ Settings again (it was playing full games).
- **Fix: website loading stuck at 97%** (Nov 13 2026, reported at the cottage): the service worker had no
  timeout on a download, so one stalled file (music, the voice model) never finished; and the browser stops a
  worker after ~5 min on one job, which left the save short of 100%. Now each download times out (20 s game
  files, 90 s media; skipped files are fetched on first use), the TV re-asks after 20 s of no progress (a
  stopped worker restarts and skips what's saved), gives up quietly after 5 tries, and the 60 s fail-safe
  stays hidden. `test/unit/offline-sw.test.js` runs the worker with a download that never ends.
- **Flake fixed: game-night bot test** (Nov 13 2026): failed when every bot scored 0 in a random game (no night
  points, as designed). It now checks the rule exactly: night points > 0 ⇔ someone has scored.
- **Cottage Lab pass 2** (Nov 13 2026): TV labels ≥ 28 px even when the stage zooms (`--unzoom` rule),
  phone tap targets ≥ 48 px, crowded screens (6+ results) get a smaller headline and Closest's results
  go in two columns, the TV marks the screen it shows (`#phase-view[data-phase]`), Back twice leaves via
  `history.back()`. Lab fixes: number boxes get numbers, timed-out taps aren't counted, stale screens
  aren't measured, `LAB_GAMES` keeps order and repeats.

- **2.9 Game errors are shown** (Nov 11 2026): a throw in a game's timer, answer, skip or bot move sends the TV `room:event {type:'glitch'}` (at most one per 5 s) → banner "Something went wrong — press Skip, or End if it stays stuck". `glitch`/`safely` in `core/rooms.js`, `guarded(fn, what, game)` in `games/base.js`; `/api/debug/glitch` (debug only) fakes one for tests.
- **2.5 Lite image** (Nov 11 2026): `docker build --target lite` (or `target: lite` in compose.yaml) leaves out the voice model and sets `RUMPUS_SERVER_VOICE=0`; the default build is unchanged (`full`).
- **2.8 Second TV tab says so** (Nov 11 2026): `secondTabNote()` in `web/host-entry.js`; checked in `test/ui/pages.js` (offline check opens a second TV tab).
- **3.5 Wake-lock hint** (Nov 11 2026): when neither the Wake Lock nor the silent video works, the phone shows a one-time "turn off low-power mode" line (`wakeHint` in `public/play.js`; browser test in `test/ui/run.js`).
- **4.2 Harsh load nightly** (Nov 11 2026): `.github/workflows/nightly.yml` runs `scripts/load-harsh.sh` every night and on demand.
- **Fix: "Now playing" toast blocked clicks** (Nov 11 2026): it sat over the lobby's bottom-left buttons (+1 bot); with short tracks it never left. Now `pointer-events: none`.
- **3.2 Rainy Day Cards room favourite** (Nov 11 2026): everyone but the Czar ❤ one card (not their own) while the Czar judges; most-liked card(s) +200 × stakes, shown on the reveal. Playtest: 2.9 → 4.5 actions/min.
- **3.3 Storm Watch hunch** (Nov 11 2026): a private, changeable "who's a raccoon?" tap during the talk (not the leader), revealed with ✔/✘ on the final screen. No points.
- **4.5 Chaos bots** (Nov 11 2026): `test/unit/chaos.test.js` — 3 chaos phones (late, repeated, empty, junk, wrong-screen input, random pace votes) + 2 bots play the changed games (all in CI); fails on any game error or a screen that lasts > 90 s.
- **Testing + CI/CD overhaul** (Nov 12 2026, `docs/future-features/testing-plan.md`): one `ci.yml` (checks → browser + docker compose smoke → Pages deploy only after both pass; cancels stale runs), nightly chaos seeds + flake runs, reusable `test/kit/`, golden replays, trivia/fibbage/cah moved onto `BaseGame` (−200 lines), shared `makeRoom` test helper.
- **Feel on cheap devices + responsible play** (Nov 13 2026, `docs/future-features/feel-plan.md`): Cottage Lab (simulated 2022 Samsung TV + Galaxy A15 phones, per-screen scorecard, `/bench` calibration), Chromium 85 fixes + test, TV remote control, faster TV fitting, 28 px TV text, 🙈 leave me out, 😴/🙂/🤩 ratings, 🕊 Calm, flash-safety test, 18+ notice, website privacy line.
- **4.6 Strict TypeScript** (Nov 11 2026): already at 0 everywhere (`types/strict-baseline.json`).
- **4.7 Seeded replays** (Nov 11 2026): `RUMPUS_REPLAY=1 RUMPUS_SEED=<n>` ignores (and never writes) question history and telemetry, and draws prompts from the seed, reset at each game start.
- **Review fixes** (Nov 11 2026): a timer that throws stays pending, so Skip / the phones' vote retry it; `hurry` undoes the house per-game timer multiplier (and keeps unscaled timers unscaled); game start, skip-question, hurry and player-left are guarded too; `host:startGame` with `constructor`/`toString` no longer throws; trivia's speed bonus uses the real (scaled) clock; the wake hint shows only on a real refusal after a tap; the second-tab note goes away after 15 s.
- **3.4 Join mid-game (trivia-style)** (Nov 11 2026): `lateJoin: true` in trivia, Closest Cast, Cabin Superlatives, Campfire Consensus and the game-night vote; the newcomer plays the current screen at once.
- **Fix: Campfire Sequence buttons dead on real phones** and **Loon Call song kept playing after Skip** (Nov 11 2026): the two HIGH findings from the per-game reviews.
- **Connection fixes** (Nov 11 2026): saved rooms re-stamped while in use (no 30-min expiry of a quiet lobby); no orphaned drop/close timers; the TV keeps retrying its room name after a crash and says so; a replaced TV tab keeps the saved key; a phone with no internet is told so; reload lock wait; boot flag; kicked phones see the message; TV grace 5 → 30 min.
- **2.1 Resume after a reload/restart (first games)** (Nov 11 2026): rooms save the game's `save()` state; when the TV is back the game's `resume()` restarts the current question/category pick (TV: "WE'RE BACK! … picks up where it left off"). Trivia and Closest Cast; the rest still report "cut short".
- **3.4 Join queue for role games** (Nov 11 2026): a phone joining mid-Quips/Storm Watch/… gets "You're next!" and is dealt in when the game ends (`room.queue`, `admitQueue`; `hostPayload.queued` lists who's waiting).
- **4.1 Website speed test** (Nov 11 2026): `?net=rtc-local` = real WebRTC data channels between tabs (offer/answer over a BroadcastChannel, no broker); `test/ui/pages.js` times 3 phones' round trips (p50 < 25 ms, p95 < 80 ms).
- **4.3 TV-fit check without grace** (Nov 11 2026): the late re-fit came from images/fonts loading (host.js re-fits 50 ms after each image `load`). The TV now reports `cfLayoutIdle()` (no re-fit pending, fonts and images in, no wipe); the snapshot test measures once then, with no "wait until it fits" window.

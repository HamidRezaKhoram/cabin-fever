# Networking: is the server built the fastest way? (Nov 2026)

Short answer: **yes for the server; the remaining latency is the Wi-Fi.** Measured, not guessed.

## What we measured (test/unit/load.test.js, scripts/load-harsh.sh)

12 phones (the max), pushed harder than a real party: every phone answers instantly, mashes 20
duplicate taps a second and sends keep-warm pings; Lantern Lake with every phone streaming tilt
at 60/s (4× what real phones send); every phone dropping at once and rejoining together.

| Condition | Update reaches all phones (p95) | Tap → "got it" (p95) | TV frames | All 12 rejoin |
|---|---|---|---|---|
| Normal | 2 ms | 3–4 ms | 30 fps, gap p99 34 ms | 25 ms |
| Bad Wi-Fi (15±10 ms each way, 1% loss) | 38 ms | 63 ms | 30 fps, gap p99 79 ms | 198 ms |
| Server on ¼ CPU core | 2 ms | 3 ms | 29 fps, gap p99 58 ms | 83 ms |

**Packet loss is a correctness check, not a p99 server benchmark.** Random IP packet drops make TCP
retransmit, and its ordered delivery holds later messages behind the lost one. The resulting tail is
real phone-visible delay, but its p99 depends on the random drops and TCP's retransmission timer, not
on how quickly the game server handled them. `load-harsh.sh` therefore runs `load.test.js` with delay
and jitter for the performance budgets, then runs `test/packet-loss.js` with the same delay/jitter plus
1% loss. The loss run keeps the p95 acknowledgement budget and additionally requires every answer and
same-id retry to be acknowledged, every player to be scored exactly once in every round, and the game
to finish. Its p99/max timings are printed for diagnostics; the normal and delay/jitter p99 budgets are
unchanged.

CPU profile of the server during the tap storm: busy 0.41 s of 2.8 s (~15% of one core), most of
it inside socket.io writing frames. Memory ~77 MB. The bad-Wi-Fi row is almost exactly the link
delay itself, so the server adds nothing noticeable even then.

## Options considered

| Idea | Verdict | Why |
|---|---|---|
| Replace socket.io with raw `ws` or uWebSockets.js | **No** | Published benchmarks only separate them at thousands to 10k+ connections ([AnyCable](https://anycable.io/compare/nodejs-websocket), [Evil Martians](https://evilmartians.com/chronicles/choose-your-fighter-benchmarking-5-websocket-servers-for-nodejs)). We have 13 sockets and the server idles at 85%. socket.io gives us reconnects, acks, the polling fallback and the API the browser build's WebRTC shim imitates. |
| msgpack parser ([socket.io tuning](https://socket.io/docs/v4/performance-tuning/)) | No | Helps binary payloads; ours are small JSON. Would need the same parser in the phone, TV and WebRTC builds. |
| `bufferutil` native add-on | No | Speeds masking for big throughput; needs a native build in the Alpine image for no measurable gain here. |
| perMessageDeflate compression | Keep off (the default) | Updates are ~2 KB; on a LAN compressing costs more time than it saves. |
| Don't send phones the game list | **Done** | Phones never show it: every phone update went from ~4.5 KB to ~2.2 KB. |
| Coalesce updates, skip unchanged views | Done earlier | One update per screen per 30 ms at most; a screen that didn't change gets nothing. |
| Static game list on the TV | **Done (Dec 2026)** | The TV gets `availableGames` only in lobby/gameover and once per host socket (cleared with `lastState` on attach/resume); `host.js` caches it so menu/settings/narrator keep working during gameplay. `hostPayload`/debug views/snapshots still have the full shape. |
| Phone roster + own fields | **Done (Dec 2026)** | Phones only receive `id`, `nickname`, `avatar`, `look` per player; own `score`/`team` moved into `you` (play.js falls back to the old roster for committed snapshots). Host-only player mutations no longer resend every phone, and the pace threshold is normalized away when no pace UI is shown (lobby/gameover). |
| Client render no-ops | **Done (Dec 2026)** | `countdown` keeps its interval/timer for the same endsAt + selector; the phone caches meTag/status/pace HTML, skips unchanged status timer resets and parses changed screen HTML once; the TV caches sidebar and full phase-view HTML and skips unchanged morph/layout work (countdown still runs before the fit). |
| Keep the phone's Wi-Fi radio awake | **Done** | An idle phone's Wi-Fi dozes between router beacons; the router holds packets until it wakes, adding ~100–300 ms ([Nordic](https://nrfconnectdocs.nordicsemi.com/ncs/2.6.1/nrf/protocols/wifi/station_mode/powersave.html), [TI](https://e2e.ti.com/support/wireless-connectivity/wi-fi-group/wifi/f/wi-fi-forum/984486/wl1837mod-power_save-affect-on-ping-latency)). A 200 ms heartbeat cut p99 from 572 to 173 ms in [one Android LAN game](https://github.com/HashingSeeds/scryve/pull/582). Native apps can also take Android's [low-latency Wi-Fi lock](https://source.android.com/docs/core/connect/wifi-low-latency); web pages can't. Phones now send a tiny `k` message every 200 ms while a game is on screen (public/play.js). |
| Send only what changed (deltas) | Not now | Would cut ~2 KB to a few hundred bytes, but 2 KB is well under a millisecond of Wi-Fi airtime; not worth the bug risk. |
| Unreliable WebRTC channel for tilt (browser build) | **Done** | A second data channel per phone, `ordered:false, maxRetransmits:0` ([guide](https://www.metered.ca/docs/realtime-messaging/sdk-javascript/guides/data-channel-low-latency)): a lost packet is dropped instead of holding up the ones behind it. See below. |

## What helps at the cottage (no code)

- Use the router's 5 GHz network, and plug the TV/laptop into the router with a cable if you can.
- A phone in battery-saver mode can be slower; plug-in or turn it off for the night.

## The fast channel (browser build)

`web/net.js` `fastChannel(pc)`: on every phone↔TV WebRTC link, both ends create a second data
channel with the same fixed id ("negotiated" — a channel announced the normal way would be taken by
PeerJS as its own). `socket.volatile.emit` uses it; if it isn't open or the browser can't make it,
the message goes on the reliable channel instead. If more than 16 KB is waiting to be sent, fast
messages are dropped (a newer one is coming).

- **On it:** Lantern Lake steering (`api.sendFast` in `public/games.js`) and the Wi-Fi keep-warm ping.
- **Not on it:** answers, votes, taps, drawings, rhythm taps — anything that must arrive.
- **Newest wins:** each steering message carries a rising counter `n`; the server ignores one that
  arrives late (`games/lantern.js`). The phone repeats its current steering every 200 ms, so a lost
  packet — even the final "stop" — is corrected within 200 ms.
- **Docker:** phones use a WebSocket (TCP), which has no unreliable mode; steering is sent
  `volatile` there too (no ack, dropped if the socket is backed up), which is the most TCP allows.
- **Tests:** `test/ui/pages.js` joins two real `RTCPeerConnection`s and checks the channel is
  unordered, has 0 retransmits, carries messages both ways and is not announced; unit tests cover
  the routing and out-of-order steering.

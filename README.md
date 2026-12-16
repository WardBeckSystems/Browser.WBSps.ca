# Browser · WBSps.ca

The **BROWSER** bucket, first in the XTM's **INPUTS** drop-up: this browser's own audio in and out of the Ward-Beck Audio Tap, with nothing installed but the page. Its faces (`web/`) and its Tap plugin (`rust/`, crate `wbs-browser`), together.

> "the very first module on the inputs should be a web browser reciever" · "and then another called web browser microphone and heahone monitor inputs" (2026-12-12, XTM #83)

## The modules

| Module | What |
|---|---|
| **WBR** WEB BROWSER RECEIVER (one wide) | **SHARE** picks a tab or window (the browser's own picker); lit, it reads **STOP**. **SHARED**: the title on yellow, the origin under it. Its square VU. **TAP**: the Tap's ingest of it (lamp green while it receives, the queue in ms, U = times run dry, D = frames dropped at the live edge). The router's CH 2 is the same tab on the same uplink: one share for the page. |
| **WBM** WEB BROWSER MICROPHONE + HEADPHONE MONITOR (two wide) | **MIC**: the input, **ECHO** / **NOISE** / **AGC** (all out by default), its VU, **MIC ON** (the permission prompt opens then; nothing is sent before), the Tap's ingest. **HEADPHONE**: **SOURCE** (any flow of the Tap, default the master), **OUTPUT** (where the browser can pick one), its VU, **LEVEL**, **LISTEN**, **MUTE**. |

The picks are kept in this browser. MIC ON and LISTEN never are: after a reload nothing is sent or played until pressed.

## The flows

| Ingest | Flow | Channels |
|---|---|---|
| `browser-tab` | `wbs-flow-browser-tab` (BROWSER TAB) | 2 |
| `browser-mic` | `wbs-flow-browser-mic` (BROWSER MIC) | 1 |

Flows like any other: every flow picker (the console's channels, PLACEMENT, the insert buckets, NDI, the meters' sources) lists them, and the router's CH 2 is the tab.

## API

| Call | What |
|---|---|
| `GET /api/ingest/<name>` upgraded to a WebSocket, or `POST /api/ingest/<name>` | the page's audio: binary messages (or bodies) of little-endian Float32, interleaved, 48 kHz, ~40 ms each |
| `GET /api/ingest/<name>` | `{name, flow, label, channels, rate, receiving, depth_ms, frames_in, underruns, dropped, dbfs, writing}` |
| `GET /api/ingest` | `{ingests: [...]}` |
| `GET /api/egress/<flow>` upgraded to a WebSocket | a text hello `{flow, found, label, channels, rate, chunk_ms}`, then 40 ms of the flow at a time, stereo little-endian Float32 (a mono flow on both sides, a wider one its first two) |
| `GET /api/egress/<flow>` | `{flow, found, label, channels, rate, listeners}` |
| `GET /api/egress` | `{chunk_ms, max_behind_ms, listeners: [{id, flow, since_s, frames_sent, dropped}]}` |

Ingest: the chunks wait in a queue a writer on the TAI clock empties, so the flow's head is always at the clock; it plays from 80 ms queued (two chunks, so a late chunk leaves no gap), writes silence when dry, and cuts back to 80 ms past 200 ms. Egress: the reader starts 40 ms behind the flow's head and skips back to it when more than 200 ms behind; the page's jitter buffer plays from 80 ms and cuts back past 300 ms.

## Files

| File | Job |
|---|---|
| `web/index.ts` | The face: `BrowserView` draws WBR and WBM and sends the clicks |
| `web/browser.ts` | The poll of the Tap: the state of the ingests and the listeners |
| `web/mic.ts` | The microphone and its uplink |
| `web/monitor.ts` | The headphone monitor: the socket, the jitter buffer, LEVEL, MUTE, the output |
| `web/browser.css` | The styles of the faces, in the tokens of the theme |
| `rust/src/lib.rs` | The crate root: the user request and the list of files |
| `rust/src/ingest.rs` | The named ingests: the queue and the writer of each flow (until 2026-12-12, only the tab had an ingest, in the Tap's apps/router) |
| `rust/src/egress.rs` | The feed of the headphone monitor: a flow back to the page |
| `rust/src/plugin.rs` | The plugin for the Tap host: the routes, the devices and the signal path |
| `rust/build.rs` | Writes the endpoint catalogue of the plugin |
| `test/module-test.json` | The checks for `tools/module-test.mjs` (see [TEST.md](TEST.md)) |

The faces import the page uplink through the XTM shell (`src/modules/tab-uplink.ts`, which re-exports
`WebRouter/src/tab-uplink.ts`), not from WebRouter. The egress WebSocket is in the Tap host (`host/src/http.rs`,
`Plugin::egress`).

## Test

[TEST.md](TEST.md).

## Licence

Apache License 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE).

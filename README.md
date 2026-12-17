# Browser · WBSps.ca

Two modules that join this web browser to the Ward-Beck Audio Tap. Nothing is installed but the page.

- **M490W Web Browser Receiver** (one wide): the audio of a browser tab or window, into the Tap.
- **M470W Web Browser Microphone and Headphone Monitor** (two wide): this computer's microphone into the Tap, and any
  flow of the Tap on this computer's headphones.

They are the **BROWSER** bucket, the first key of the XTM's **INPUTS** drop-up. This repo holds their faces (`web/`) and
their Tap plugin (`rust/`, crate `wbs-browser`).

> "the very first module on the inputs should be a web browser reciever" · "and then another called web browser microphone and heahone monitor inputs" (2026-12-12, XTM #83)

The M490W takes its number from the M490 Stereo Input Module, the M470W from the M470 Input Module. W is for web. Until
2026-12-17 the faces said WBR and WBM.

## Controls

**M490W**

| Control | What it does |
|---|---|
| SHARED | The name of the tab or window on yellow, where it comes from below it. NOT SHARED when there is none. |
| VU | The level of the shared tab. 0 VU is −18 dBFS. |
| SHARE | Opens the browser's own picker. While it is lit it says **STOP**, and ends the share. |
| TAP | The lamp is green while the Tap gets the audio. Beside it: the wait in ms, U = times it ran dry, D = frames dropped to stay live. |

The router's CH 2 is the same tab: the page has one share.

**M470W**

| Control | What it does |
|---|---|
| MIC | Picks the microphone. |
| ECHO, NOISE, AGC | The browser's echo cancelling, noise suppression and automatic gain. All are out until you push them. |
| MIC ON | Opens the microphone. The browser asks you then; nothing is sent before. |
| TAP | As on the M490W, for the microphone. |
| HEADPHONE | Picks the flow to hear. It starts on the master. |
| OUTPUT | Picks the output of this computer, where the browser can. |
| LEVEL (the knob) | −60 … +6 dB; all the way down is OFF. Double-click for 0 dB. |
| LISTEN | Plays the flow here. |
| MUTE | Silences the headphones. The flow keeps coming. |
| LINK | The lamp is green while the flow comes. Beside it: the wait in ms, U = times it ran dry. |

This browser keeps your picks. It never keeps MIC ON or LISTEN: after a reload nothing is sent or played until you push.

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

## Reuse it

- **The audio in any module**: pick `BROWSER TAB` or `BROWSER MIC` in any flow list.
- **Another page or program**: send audio to `/api/ingest/browser-mic`, or read a flow from `/api/egress/<flow>` (see API).
  No XTM is needed.
- **The Rust code**: crate `wbs-browser`. `ingest::Queue` joins a sender's clock to the Tap's clock and has no other
  needs; `rust/examples/use_it.rs` shows it.

## Files

| File | Job |
|---|---|
| `web/index.ts` | The face: `BrowserView` draws M490W and M470W and sends the clicks |
| `web/browser.ts` | The poll of the Tap: the state of the ingests and the listeners |
| `web/mic.ts` | The microphone and its uplink |
| `web/monitor.ts` | The headphone monitor: the socket, the jitter buffer, LEVEL, MUTE, the output |
| `web/screen-name.ts` | The names on the two-row screens: short, in whole words |
| `web/browser.css` | The styles of the faces, in the tokens of the theme |
| `rust/src/lib.rs` | The crate root: the user request and the list of files |
| `rust/src/ingest.rs` | The named ingests: the queue and the writer of each flow (until 2026-12-12, only the tab had an ingest, in the Tap's apps/router) |
| `rust/src/egress.rs` | The feed of the headphone monitor: a flow back to the page |
| `rust/src/plugin.rs` | The plugin for the Tap host: the routes, the devices and the signal path |
| `rust/examples/use_it.rs` | How to use the ingest queue from your own code |
| `rust/build.rs` | Writes the endpoint catalogue of the plugin |
| `module.json` | The card of each module: its board in the XTM, its README and the checks read it |
| `test/module-test.json` | The checks for `tools/module-test.mjs` (see [TEST.md](TEST.md)) |

The faces import the page uplink through the XTM shell (`src/modules/tab-uplink.ts`, which re-exports
`WebRouter/src/tab-uplink.ts`), not from WebRouter. The egress WebSocket is in the Tap host (`host/src/http.rs`,
`Plugin::egress`).

## Test

[TEST.md](TEST.md).

## Licence

Apache License 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE).

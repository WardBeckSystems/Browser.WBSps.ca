# Browser · WBSps.ca

<!-- made:top -->
| Module | What it does | Live module | Archive document | Core code |
|---|---|---|---|---|
| **M490W Web Browser Receiver** | A SHARED TAB OR WINDOW INTO THE TAP | [#browser](https://xtm.wbsps.ca/#browser) | new; from [M490](https://github.com/WardBeckSystems/MODULES.INPUT-PRE-AMPS.M490-Stereo-Input-Module) | [wbs-browser](https://github.com/WardBeckSystems/M490W-Browser.WBSps.ca/tree/main/rust/src) |
| **M470W Web Browser Microphone and Headphone Monitor** | THIS COMPUTER'S MICROPHONE IN, ANY FLOW OUT | [#browser](https://xtm.wbsps.ca/#browser) | new; from [M470](https://github.com/WardBeckSystems/MODULES.INPUT-PRE-AMPS.M470-Input-Module) | [wbs-browser](https://github.com/WardBeckSystems/M490W-Browser.WBSps.ca/tree/main/rust/src) |
<!-- /made:top -->

Two modules that join this web browser to the Ward-Beck Audio Tap. Nothing is installed but the page.

- **M490W Web Browser Receiver** (one wide): the audio of a browser tab or window, into the Tap.
- **M470W Web Browser Microphone and Headphone Monitor** (two wide): this computer's microphone into the Tap, and any
  flow of the Tap on this computer's headphones.

They are the **BROWSER** bucket, the first key of the XTM's **INPUTS** drop-up. This repo holds their faces (`web/`) and
their Tap plugin (`rust/`, crate `wbs-browser`).

> "the very first module on the inputs should be a web browser reciever" · "and then another called web browser microphone and heahone monitor inputs" (2026-12-12, XTM #83)

The M490W takes its number from the M490 Stereo Input Module, the M470W from the M470 Input Module. W is for web. Until
2026-12-17 the faces said WBR and WBM.

## Front

<!-- made:front -->
<img src="docs/front.png" alt="The front of the M490W Web Browser Receiver" height="420">
<img src="docs/front-m470w.png" alt="The front of the M470W Web Browser Microphone and Headphone Monitor" height="420">
<!-- /made:front -->

## In its bucket

<!-- made:bucket -->
<img src="docs/bucket.png" alt="The whole bucket: BROWSER in the XTM" width="100%">
<!-- /made:bucket -->

## Its board

<!-- made:board -->
Hold the model number M490W for 0.6 s: the board opens.

<img src="docs/pcb.png" alt="The board: IN, GUIDE, CIRCUIT, SETTINGS, OUT" width="100%">
<!-- /made:board -->

## How to use

<!-- made:use -->
Open the XTM at [#browser](https://xtm.wbsps.ca/#browser). The [Ward-Beck Audio Tap](https://github.com/WardBeckSystems/Ward-Beck-Audio-Tap) must run on the same computer.

**M490W Web Browser Receiver**

1. PUSH SHARE. The browser asks what to share.
2. PICK a tab, and share its audio too.
3. WATCH its name come up at SHARED.
4. WATCH the lamp at TAP turn green.

**M470W Web Browser Microphone and Headphone Monitor**

1. PICK your microphone at MIC.
2. PUSH MIC ON, and allow the microphone.
3. WATCH the lamp at TAP turn green.
4. PICK the flow to hear at HEADPHONE.
5. PUSH LISTEN.
6. TURN the knob to set your level.
7. WATCH the lamp at LINK turn green.
<!-- /made:use -->

## Controls

**M490W**

| Control | What it does |
|---|---|
| SHARED | The name of the tab or window on yellow, where it comes from below it. NOT SHARED when there is none. |
| VU | The level of the shared tab. 0 VU is −18 dBFS. |
| SHARE | Opens the browser's own picker. While it is lit it says **STOP**, and ends the share. |
| TAP | The lamp is green while the Tap gets the audio. Below it: the wait in ms, U = times it ran dry, D = frames dropped to stay live. |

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
| LINK | The lamp is green while the flow comes. Below it: the wait in ms, U = times it ran dry. |

This browser keeps your picks. It never keeps MIC ON or LISTEN: after a reload nothing is sent or played until you push.

## Ins and outs

<!-- made:io -->
| Module |  | Flow | Channels | Rate |
|---|---|---|---|---|
| M490W | out | `wbs-flow-browser-tab` | 2 | – |
| M470W | in | the audio that you pick on the face | – | – |
| M470W | out | `wbs-flow-browser-mic` | 1 | – |
<!-- /made:io -->

## API

<!-- made:api -->
The Tap answers on `http://localhost:8467`. The answers below are from a Tap with no settings, cut where "…" stands. Send a body with `curl -s localhost:8467/<route> -d '<body>'`.

**`GET /api/egress`**

```json
{ "chunk_ms": 40, "max_behind_ms": 200, "listeners": [] }
```

**`POST /api/egress`**

**`GET /api/ingest`**

```json
{
  "ingests": [
    {
      "name": "browser-tab",
      "flow": "wbs-flow-browser-tab",
      "label": "BROWSER TAB",
      "channels": 2,
      "rate": 48000,
      "…": "7 more keys"
    },
    "… 1 more"
  ]
}
```

**`POST /api/ingest`**

**`POST /api/ingest/browser-mic`**
<!-- /made:api -->

| Call | What |
|---|---|
| `GET /api/ingest/<name>` upgraded to a WebSocket, or `POST /api/ingest/<name>` | the page's audio: binary messages (or bodies) of little-endian Float32, interleaved, 48 kHz, ~40 ms each |
| `GET /api/ingest/<name>` | `{name, flow, label, channels, rate, receiving, depth_ms, frames_in, underruns, dropped, dbfs, writing}` |
| `GET /api/ingest` | `{ingests: [...]}` |
| `GET /api/egress/<flow>` upgraded to a WebSocket | a text hello `{flow, found, label, channels, rate, chunk_ms}`, then 40 ms of the flow at a time, stereo little-endian Float32 (a mono flow on both sides, a wider one its first two) |
| `GET /api/egress/<flow>` | `{flow, found, label, channels, rate, listeners}` |
| `GET /api/egress` | `{chunk_ms, max_behind_ms, listeners: [{id, flow, since_s, frames_sent, dropped}]}` |

Ingest: the chunks wait in a queue a writer on the TAI clock empties, so the flow's head is always at the clock; it plays from 80 ms queued (two chunks, so a late chunk leaves no gap), writes silence when dry, and cuts back to 80 ms past 200 ms. Egress: the reader starts 40 ms behind the flow's head and skips back to it when more than 200 ms behind; the page's jitter buffer plays from 80 ms and cuts back past 300 ms.

## Hooks and handles

<!-- made:hooks -->
### DSP and engine

Crate [`wbs-browser`](https://github.com/WardBeckSystems/M490W-Browser.WBSps.ca/tree/main/rust/src)

| Public item | What it does |
|---|---|
| `const CHUNK_MS: u64 = 40` (`egress`) | The length of each binary message, in ms. |
| `fn valid_flow(id: &str) -> bool` (`egress`) | Tells if `id` is a flow id that the egress accepts: letters, digits and `- _ . :`, max. 128 characters. |
| `fn to_stereo_le(planar: &[Vec<f32>], n: usize) -> Vec<u8>` (`egress`) | Changes planar samples into interleaved stereo little-endian Float32. |
| `fn place(next: u64, end: u64, chunk: u64, max: u64) -> (u64, u64)` (`egress`) | Gives the next read position and the dropped frames: (start, dropped). |
| `struct FlowEgress` (`egress`) | One page that listens to one flow. |
| `fn new(flow: &str) -> FlowEgress` (`egress`, `FlowEgress`) | Makes the egress for `flow` and adds it to the listeners. |
| `fn all() -> Value` (`egress`) | GET /api/egress: the chunk, the limit and each listener. |
| `fn status(flow: &str) -> Value` (`egress`) | GET /api/egress/&lt;flow> without an upgrade: the flow and its number of listeners. |
| `fn flows() -> Vec<String>` (`egress`) | Gives the flows that pages listen to now, sorted, each one time. |
| `const RATE: u32 = 48000` (`ingest`) | The sample rate of each ingest, in Hz. |
| `struct Spec` (`ingest`) | One named ingest. |
| `const INGESTS: [Spec; 2]` (`ingest`) | Each ingest, in the order of the BROWSER bucket. |
| `fn spec(name: &str) -> Option<(usize, &'static Spec)>` (`ingest`) | Gives the index and the spec of the ingest named `name`. |
| `fn spec_of_flow(flow: &str) -> Option<&'static Spec>` (`ingest`) | Gives the ingest that writes `flow`. |
| `fn decode(body: &[u8], channels: usize) -> Result<Vec<f32>, String>` (`ingest`) | Decodes one chunk: raw little-endian Float32, whole interleaved frames of `channels`, max. 1 s. |
| `struct Queue` (`ingest`) | The queue between the chunks of the page and the clock (interleaved samples). |
| `fn new(ch: usize) -> Queue` (`ingest`, `Queue`) | Makes an empty queue for `ch` channels. |
| `fn push(&mut self, s: &[f32])` (`ingest`, `Queue`) | Adds one chunk (interleaved). |
| `fn take(&mut self, n: usize) -> Vec<Vec<f64>>` (`ingest`, `Queue`) | Takes `n` frames out, planar. |
| `fn post(name: &str, body: &[u8]) -> Result<(), String>` (`ingest`) | POST /api/ingest/&lt;name>: puts the chunk into the queue. |
| `fn status(name: &str) -> Option<Value>` (`ingest`) | GET /api/ingest/&lt;name>: the state of one ingest, or `None` for an unknown name. |
| `fn all() -> Value` (`ingest`) | GET /api/ingest: the state of each ingest. |
| `fn plug()` | Connects BROWSER to the host: it registers the plugin and the signal path of its flows. |

### Face

| Export | File | What it is |
|---|---|---|
| `const DAEMON` | [web/browser.ts](web/browser.ts) | The address of the Tap. |
| `const browserTap` | [web/browser.ts](web/browser.ts) | The one poll of the BROWSER bucket. |
| `class BrowserView` | [web/index.ts](web/index.ts) | The view of the BROWSER bucket: the M490W and M470W modules. |
| `const browserMic` | [web/mic.ts](web/mic.ts) | The one microphone of the page. |
| `const LEVEL_MIN` | [web/monitor.ts](web/monitor.ts) | The lowest LEVEL, in dB. |
| `const LEVEL_MAX` | [web/monitor.ts](web/monitor.ts) | The highest LEVEL, in dB. |
| `const headphoneMonitor` | [web/monitor.ts](web/monitor.ts) | The one headphone monitor of the page. |
| `shortFlowName(label)` | [web/screen-name.ts](web/screen-name.ts) | Gives the short name of a flow for a small screen: no brand at the start, no format in brackets, no "FLOW" at the end. |
| `screenLines(text, cols)` | [web/screen-name.ts](web/screen-name.ts) | Gives `text` on two lines of max. `cols` characters. |

`data-*` handles (the code looks for them): `data-bw-level`, `data-bw-level-val`, `data-bw-listen`, `data-bw-mic`, `data-bw-mic-dev`, `data-bw-mute`, `data-bw-out`, `data-bw-proc`, `data-bw-share`, `data-bw-src`, `data-bw-vu`.

`data-*` marks (the face writes them; the XTM's shell or CSS reads them): `data-bw`, `data-bw-col`, `data-rack-units`, `data-title`.
<!-- /made:hooks -->

## Build with it

<!-- made:build -->
The crate `wbs-browser` is a member of the workspace of the [Ward-Beck Audio Tap](https://github.com/WardBeckSystems/Ward-Beck-Audio-Tap), where this repo is `modules/Browser.WBSps.ca`. It builds there, not alone. Another crate of the workspace uses it with:

```toml
[dependencies]
wbs-browser = { path = "../../Browser.WBSps.ca/rust" }
```

The example [rust/examples/use_it.rs](rust/examples/use_it.rs):

```rust
//! Takes chunks of a page's audio and plays them at a steady clock, as the Tap does for the M490W and the M470W.
use wbs_browser::ingest::{decode, spec, Queue};

fn main() -> Result<(), String> {
    let (_, mic) = spec("browser-mic").ok_or("no such ingest")?;
    let mut queue = Queue::new(mic.channels);
    // Two chunks of 40 ms, as the page sends them: little-endian Float32, interleaved, 48 kHz.
    let chunk: Vec<u8> = std::iter::repeat_n(0.5f32.to_le_bytes(), 1920 * mic.channels).flatten().collect();
    for _ in 0..2 {
        queue.push(&decode(&chunk, mic.channels)?);
    }
    let block = queue.take(48); // 1 ms, one list for each channel; silence until 80 ms is in the queue
    println!("{}: {} ch, first sample {}", mic.flow, block.len(), block[0][0]);
    Ok(())
}
```

Build and test:

```sh
git clone --recurse-submodules https://github.com/WardBeckSystems/Ward-Beck-Audio-Tap && cd Ward-Beck-Audio-Tap
cargo test -p wbs-browser
cargo run -p wbs-browser --example use_it

# the face, in the XTM
git clone --recurse-submodules https://github.com/WardBeckSystems/XTM.WBSps.ca && cd XTM.WBSps.ca
npm install && npx vite
```
<!-- /made:build -->

## Reuse it

<!-- made:reuse -->
- **As a Tap plugin**: `wbs-browser` plugs into the Audio Tap. Put it in the dependencies of `host/`; the host finds its `plug()`. Leave it out, and the Tap runs without it.
- **As a face**: the XTM mounts this repo as `Browser.WBSps.ca/`. The face imports the parts that it shares (the module shell, the dot screens) from the `src/` of the XTM, so it runs inside the XTM or a page with that folder. The XTM uses it so (`src/app.ts`):

  ```ts
  mountLazy(browserStageEl, () => import('../Browser.WBSps.ca/web'), (m, el) => new m.BrowserView(el, audio).build());
  ```
- **Licence**: Apache 2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). Keep the notices. Ward-Beck Systems is a trademark; the licence does not cover the name.
<!-- /made:reuse -->

- **The audio in any module**: pick `BROWSER TAB` or `BROWSER MIC` in any flow list.
- **Another page or program**: send audio to `/api/ingest/browser-mic`, or read a flow from `/api/egress/<flow>` (see API).
  No XTM is needed.
- **The Rust code**: crate `wbs-browser`. `ingest::Queue` joins a sender's clock to the Tap's clock and has no other
  needs; `rust/examples/use_it.rs` shows it.

## Test

<!-- made:test -->
The tests and the procedure by hand: [TEST.md](TEST.md). From the XTM's folder:

```sh
node tools/module-test.mjs Browser.WBSps.ca
```
<!-- /made:test -->

## The flows

| Ingest | Flow | Channels |
|---|---|---|
| `browser-tab` | `wbs-flow-browser-tab` (BROWSER TAB) | 2 |
| `browser-mic` | `wbs-flow-browser-mic` (BROWSER MIC) | 1 |

Flows like any other: every flow picker (the console's channels, PLACEMENT, the insert buckets, NDI, the meters' sources) lists them, and the router's CH 2 is the tab.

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

## Licence

Apache License 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE).

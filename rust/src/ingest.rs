// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The named ingests: audio of the page into the Tap. Each ingest is one MXL flow.
//!
//! Why: the user cannot route the browser audio to the other modules without a flow (user, 2026-12-09: "i cant
//! seem to route the browser to the other modules"; 2026-12-12: "the very first module on the inputs should be a
//! web browser reciever" · "and then another called web browser microphone and heahone monitor inputs"). Until
//! 2026-12-12, only the tab had an ingest, in apps/router (ingest.rs).
//!
//! Why a separate file: the ingest is one job, apart from the egress (egress.rs). plugin.rs calls `post`, `status`,
//! `all`, `spec` and `spec_of_flow`.
//!
//! Only the browser has this audio. The page sends it in chunks of approx. 40 ms, on one WebSocket (a GET that the
//! host upgrades, host/src/http.rs) or with POSTs:
//!
//!   browser-tab   wbs-flow-browser-tab   BROWSER TAB   2 ch   the shared tab or window (getDisplayMedia)
//!   browser-mic   wbs-flow-browser-mic   BROWSER MIC   1 ch   the microphone of this browser (getUserMedia)
//!
//! POST /api/ingest/<name>   body: raw little-endian Float32, interleaved, 48 kHz (whole frames, ≤ 1 s); 204 at once
//! GET  /api/ingest/<name>   {name, flow, label, channels, rate, receiving, depth_ms, frames_in, underruns, dropped, writing}
//! GET  /api/ingest          {ingests: [the same, for each ingest]}
//!
//! The clock of the page is not the clock of the Tap. Thus the chunks wait in a small queue, and a writer on the
//! TAI clock takes them out. The head of the flow is always at the clock. This is necessary because a router output
//! runs only as far as its slowest input has written. A head that stops would stop the output.
//! - Playback starts when approx. 80 ms is in the queue (two chunks of the page).
//! - When the queue is empty (a gap, or the share stopped), the writer writes silence. It starts again at the next
//!   chunk.
//! - When more than approx. 200 ms is in the queue, the oldest audio goes, back to approx. 80 ms (the live edge).
//! - The first chunk makes the flow. The writer then writes it for as long as the Tap runs (silence when the page
//!   sends nothing). Thus a router output that takes the flow never waits for it.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wbs_mxl::{engine, MxlFlow};
use wbs_rackio::{lock, MAX_BLOCK, RING_S};

/// The sample rate of each ingest, in Hz. Why: the page resamples to 48 kHz, and the flows use this rate.
pub const RATE: u32 = 48000;
/// The frames in the queue before playback starts, and the depth after a cut: 80 ms (two chunks of the page).
/// Why: this margin absorbs the jitter of the page and the network. With 40 ms (one chunk, until 2026-12-13), the
/// queue was empty each time a chunk came late: 7 gaps in 5 min with chunks up to 30 ms late, 16 with a page clock
/// 100 ppm slow (test `five_minutes_of_jittered_chunks_play_without_a_gap`). With 80 ms: 0 and 1 (XTM#83).
const TARGET: usize = 3840;
/// The maximum frames in the queue: 200 ms. More than this, and the oldest audio goes.
/// Why: the delay from the page to the flow must stay short.
const MAX_DEPTH: usize = 9600;
/// The period of the writer. Why: the writer must follow the TAI clock closely.
const TICK: Duration = Duration::from_millis(2);
/// After this time with no chunk, the status shows "not receiving". The writer writes silence anyway.
/// Why: the face shows a green lamp only while the page sends.
const IDLE: Duration = Duration::from_secs(2);

/// One named ingest. Why: the plugin, the devices list and the signal path read the same table.
pub struct Spec {
    /// The name in the path: /api/ingest/<name>.
    pub name: &'static str,
    /// The id of the MXL flow that it writes.
    pub flow: &'static str,
    /// The name that the flow pickers show.
    pub label: &'static str,
    /// The channels of the flow, and of each chunk that the page sends.
    pub channels: usize,
    /// What the ingest is, for the signal path (wbs_plugin::path).
    pub what: &'static str,
}

/// Each ingest, in the order of the BROWSER rack. Why: the devices list keeps this order.
pub const INGESTS: [Spec; 2] = [
    Spec { name: "browser-tab", flow: "wbs-flow-browser-tab", label: "BROWSER TAB", channels: 2,
           what: "the XTM page's shared tab or window (getDisplayMedia), sent by the page" },
    Spec { name: "browser-mic", flow: "wbs-flow-browser-mic", label: "BROWSER MIC", channels: 1,
           what: "the XTM page's microphone (getUserMedia, sent only while MIC ON is pressed)" },
];

/// Gives the index and the spec of the ingest named `name`. Why: each route finds its ingest by name.
pub fn spec(name: &str) -> Option<(usize, &'static Spec)> {
    INGESTS.iter().enumerate().find(|(_, s)| s.name == name)
}

/// Gives the ingest that writes `flow`. Why: the signal path (plugin.rs `hop`) starts from a flow id.
pub fn spec_of_flow(flow: &str) -> Option<&'static Spec> {
    INGESTS.iter().find(|s| s.flow == flow)
}

/// Decodes one chunk: raw little-endian Float32, whole interleaved frames of `channels`, max. 1 s.
///
/// Why: the page sends raw bytes. A value that is not a number becomes silence, so that it cannot damage the flow.
/// An error tells the page what is wrong.
pub fn decode(body: &[u8], channels: usize) -> Result<Vec<f32>, String> {
    let max = RATE as usize * channels * 4;
    if body.is_empty() || !body.len().is_multiple_of(channels * 4) {
        return Err(format!("{} bytes: whole frames of {channels} little-endian Float32", body.len()));
    }
    if body.len() > max {
        return Err(format!("{} bytes: at most one second ({max})", body.len()));
    }
    Ok(body
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .map(|v| if v.is_finite() { v } else { 0.0 })
        .collect())
}

/// The queue between the chunks of the page and the clock (interleaved samples).
///
/// Why: the page sends at its own clock. The queue lets the writer take audio at the Tap clock.
pub struct Queue {
    ch: usize,
    q: VecDeque<f32>,
    primed: bool,
    last: Option<Instant>,
    frames_in: u64,
    underruns: u64,
    dropped: u64,
    /// The peak of each channel, held and falling. The meter on the face shows the value of the Tap.
    peak: Vec<f32>,
}

impl Queue {
    /// Makes an empty queue for `ch` channels. Why: each ingest has one queue.
    pub fn new(ch: usize) -> Queue {
        Queue { ch, q: VecDeque::new(), primed: false, last: None, frames_in: 0, underruns: 0, dropped: 0, peak: vec![0.0; ch] }
    }

    /// Gives the frames in the queue. Why: the limits and the status count in frames.
    fn depth(&self) -> usize {
        self.q.len() / self.ch
    }

    /// Adds one chunk (interleaved). When the queue is too full, it goes back to the live edge.
    ///
    /// Why: `post` puts each chunk of the page here. The cut keeps the delay short.
    pub fn push(&mut self, s: &[f32]) {
        for (i, v) in s.iter().enumerate() {
            let c = i % self.ch;
            self.peak[c] = self.peak[c].max(v.abs());
        }
        self.q.extend(s.iter().copied());
        self.frames_in += (s.len() / self.ch) as u64;
        self.last = Some(Instant::now());
        if self.depth() > MAX_DEPTH {
            let cut = (self.depth() - TARGET) * self.ch;
            self.q.drain(..cut);
            self.dropped += (cut / self.ch) as u64;
        }
    }

    /// Takes `n` frames out, planar.
    ///
    /// Why: the writer needs audio for each tick. Until approx. 80 ms is in the queue, it gives silence. When the
    /// queue becomes empty, the remaining frames are silence and the queue waits for 80 ms again.
    pub fn take(&mut self, n: usize) -> Vec<Vec<f64>> {
        let mut out = vec![vec![0.0f64; n]; self.ch];
        // The held peak falls approx. 20 dB each second, also when no audio comes.
        let fall = 0.1f32.powf(n as f32 / RATE as f32);
        self.peak.iter_mut().for_each(|p| *p *= fall);
        if !self.primed {
            if self.depth() < TARGET {
                return out;
            }
            self.primed = true;
        }
        let have = self.depth().min(n);
        for i in 0..have {
            for c in out.iter_mut() {
                c[i] = self.q.pop_front().unwrap_or(0.0) as f64;
            }
        }
        if have < n {
            self.underruns += 1;
            self.primed = false;
        }
        out
    }
}

/// The queue and the writer state of one ingest. Why: each ingest has its own queue and its own writer thread.
struct Slot {
    q: Mutex<Queue>,
    started: OnceLock<()>,
}

/// Gives the slots, one for each ingest in `INGESTS`. Why: the routes and the writers share them.
fn slots() -> &'static [Slot] {
    static S: OnceLock<Vec<Slot>> = OnceLock::new();
    S.get_or_init(|| INGESTS.iter().map(|s| Slot { q: Mutex::new(Queue::new(s.channels)), started: OnceLock::new() }).collect())
}

/// POST /api/ingest/<name>: puts the chunk into the queue. The first chunk starts the writer.
///
/// Why: each chunk from the page (POST or WebSocket message) comes here.
pub fn post(name: &str, body: &[u8]) -> Result<(), String> {
    let (i, sp) = spec(name).ok_or_else(|| format!("no ingest {name:?}"))?;
    let s = decode(body, sp.channels)?;
    lock(&slots()[i].q).push(&s);
    start(i);
    Ok(())
}

/// GET /api/ingest/<name>: the state of one ingest, or `None` for an unknown name.
///
/// Why: the TAP screen on the face shows the lamp, the queue, U and D from this reply.
pub fn status(name: &str) -> Option<Value> {
    let (i, sp) = spec(name)?;
    let slot = &slots()[i];
    let q = lock(&slot.q);
    let receiving = q.last.is_some_and(|t| t.elapsed() < IDLE);
    let dbfs: Vec<f64> = q.peak.iter().map(|p| if *p > 0.0 && receiving { (200.0 * (*p as f64).log10()).round() / 10.0 } else { -120.0 }).collect();
    Some(json!({"name": sp.name, "flow": sp.flow, "label": sp.label, "channels": sp.channels, "rate": RATE,
                "receiving": receiving, "depth_ms": (q.depth() as f64 * 1000.0 / RATE as f64).round(), "frames_in": q.frames_in,
                "underruns": q.underruns, "dropped": q.dropped, "dbfs": dbfs, "writing": slot.started.get().is_some()}))
}

/// GET /api/ingest: the state of each ingest. Why: the face reads all ingests in one call.
pub fn all() -> Value {
    json!({"ingests": INGESTS.iter().filter_map(|s| status(s.name)).collect::<Vec<_>>()})
}

/// Starts the writer thread of ingest `i` one time (with the first chunk).
///
/// Why: the flow must not exist before the page sends. After that, it must not stop.
fn start(i: usize) {
    if slots()[i].started.set(()).is_err() {
        return;
    }
    std::thread::Builder::new().name(format!("ingest-{}", INGESTS[i].name)).spawn(move || writer(i)).ok();
}

/// Makes the flow of ingest `i` and writes it on the TAI clock, for as long as the Tap runs.
///
/// Why: the head of the flow must always be at the clock, so that the router outputs do not wait.
fn writer(i: usize) {
    let sp = &INGESTS[i];
    let e = engine();
    let flow = Arc::new(MxlFlow::new(&e.shm_base_dir(), &e.domain_id(), sp.flow, sp.label, RATE, sp.channels, RATE as usize * RING_S, 256, "browser"));
    wbs_mxl::register_flow(flow.clone());
    wbs_log::info("browser", &format!("writing {} ({}, {} ch)", sp.flow, sp.what, sp.channels));
    let mut next = 0u64;
    loop {
        let now = ((wbs_common::current_tai_ns() as u128 * RATE as u128) / 1_000_000_000u128) as u64;
        if next == 0 || next > now || now - next > MAX_BLOCK as u64 {
            next = now; // A start or a stall: write from the live edge.
        } else if now > next {
            let n = (now - next) as usize;
            let planar = lock(&slots()[i].q).take(n);
            wbs_mxl::write_planar_at(&flow, next, &planar);
            next = now;
        }
        std::thread::sleep(TICK);
    }
}

/// Tests of the ingests: names, decode, queue and peak.
#[cfg(test)]
mod tests {
    use super::*;

    /// Encodes samples as the page does. Why: the tests send the same bytes as the page.
    fn bytes(v: &[f32]) -> Vec<u8> {
        v.iter().flat_map(|x| x.to_le_bytes()).collect()
    }

    #[test]
    fn the_two_ingests() {
        assert_eq!(spec("browser-tab").unwrap().1.flow, "wbs-flow-browser-tab", "the tab's flow kept (tab-uplink.ts, kit.ts TAB_FLOW)");
        assert_eq!(spec("browser-mic").unwrap().1.flow, "wbs-flow-browser-mic");
        assert_eq!(spec("browser-mic").unwrap().1.channels, 1);
        assert!(spec("nothing").is_none());
        assert!(post("nothing", &bytes(&[0.0, 0.0])).is_err());
        assert_eq!(spec_of_flow("wbs-flow-browser-mic").unwrap().label, "BROWSER MIC");
    }

    #[test]
    fn decodes_whole_frames() {
        assert_eq!(decode(&bytes(&[0.5, -0.25, 1.0, f32::NAN]), 2).unwrap(), vec![0.5, -0.25, 1.0, 0.0]);
        assert!(decode(&[], 2).is_err());
        assert!(decode(&bytes(&[0.5]), 2).is_err(), "half a frame");
        assert_eq!(decode(&bytes(&[0.5]), 1).unwrap(), vec![0.5], "one mono frame");
        assert!(decode(&[0u8; 9], 2).is_err());
        assert!(decode(&vec![0u8; RATE as usize * 8 + 8], 2).is_err(), "over a second");
        assert!(decode(&vec![0u8; RATE as usize * 4 + 4], 1).is_err(), "over a second, mono");
    }

    #[test]
    fn primes_plays_and_runs_dry() {
        let mut q = Queue::new(2);
        let chunk: Vec<f32> = (0..TARGET).flat_map(|i| [i as f32, -(i as f32)]).collect();
        q.push(&chunk[..chunk.len() / 2]);
        assert!(q.take(10).iter().all(|c| c.iter().all(|v| *v == 0.0)), "silence until 80 ms queued");
        q.push(&chunk[chunk.len() / 2..]);
        let out = q.take(4);
        assert_eq!(out[0], vec![0.0, 1.0, 2.0, 3.0], "left, de-interleaved, in order");
        assert_eq!(out[1], vec![0.0, -1.0, -2.0, -3.0]);
        let rest = q.take(TARGET); // 4 frames short: the tail is silence, and the queue waits for 80 ms again.
        assert_eq!(rest[0][TARGET - 5], (TARGET - 1) as f32 as f64);
        assert_eq!(rest[0][TARGET - 4], 0.0);
        assert_eq!(q.underruns, 1);
        assert!(!q.primed);
    }

    #[test]
    fn mono_plays_in_order() {
        let mut q = Queue::new(1);
        let s: Vec<f32> = (0..TARGET).map(|i| i as f32).collect();
        q.push(&s);
        let out = q.take(3);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0], vec![0.0, 1.0, 2.0]);
    }

    #[test]
    fn an_overfull_queue_goes_to_the_live_edge() {
        let mut q = Queue::new(2);
        let frames = MAX_DEPTH + 100;
        let s: Vec<f32> = (0..frames).flat_map(|i| [i as f32, 0.0]).collect();
        q.push(&s);
        assert_eq!(q.depth(), TARGET);
        assert_eq!(q.dropped as usize, frames - TARGET);
        assert_eq!(q.take(1)[0][0], (frames - TARGET) as f64, "the newest 80 ms kept");
    }

    /// Plays `secs` seconds of 40 ms chunks (as tab-uplink.ts sends them) into a queue that the writer empties in
    /// 2 ms ticks. Each chunk is late by 0 to `late_ms` (a fixed pseudo-random series), and the page clock is
    /// `ppm` fast (negative: slow). Gives (underruns, dropped).
    ///
    /// Why: the counters of the live Tap (315 underruns, 499,906 dropped, XTM#83) cannot be read back to a cause
    /// without a browser. This plays the same timing with no browser and no clock.
    fn soak(secs: u64, late_ms: u64, ppm: f64) -> (u64, u64) {
        let chunk = 1920usize;
        let mut q = Queue::new(2);
        let block = vec![0.1f32; chunk * 2];
        let mut seed = 12345u64;
        let mut arrived = 0u64; // The arrival of the last chunk, µs. A WebSocket keeps the order.
        let mut next_chunk = 0u64;
        let tick_us = 2000u64;
        let mut t = 0u64;
        while t < secs * 1_000_000 {
            loop {
                let sent = (next_chunk as f64 * 40_000.0 / (1.0 + ppm * 1e-6)) as u64;
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                let at = (sent + (seed >> 33) % (late_ms * 1000 + 1)).max(arrived);
                if at > t {
                    break;
                }
                arrived = at;
                q.push(&block);
                next_chunk += 1;
            }
            q.take(96);
            t += tick_us;
        }
        (q.underruns, q.dropped)
    }

    #[test]
    fn five_minutes_of_jittered_chunks_play_without_a_gap() {
        // A chunk up to 30 ms late, the page clock in time, 100 ppm fast, 100 ppm slow.
        assert_eq!(soak(300, 30, 0.0), (0, 0), "jitter only");
        assert_eq!(soak(300, 30, 100.0), (0, 0), "page clock fast: 30 ms more in 5 min, under the 200 ms cut");
        let (u, d) = soak(300, 30, -100.0);
        assert!(u <= 1 && d == 0, "page clock slow: 30 ms less in 5 min, at most one gap ({u} underruns)");
    }

    #[test]
    fn the_peak_holds_and_falls() {
        let mut q = Queue::new(2);
        q.push(&[0.5, -0.8, 0.1, 0.2]);
        assert_eq!(q.peak, vec![0.5, 0.8]);
        q.take(RATE as usize); // 1 s: 20 dB lower.
        assert!((q.peak[1] - 0.08).abs() < 1e-3);
    }
}

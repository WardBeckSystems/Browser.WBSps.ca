// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The page's audio into the Tap, by name (user, 2026-12-09: "i cant seem to route the browser to the other modules";
//! 2026-12-12: "the very first module on the inputs should be a web browser reciever" · "and then another called web
//! browser microphone and heahone monitor inputs"). Until 2026-12-12 the tab alone, in apps/router (ingest.rs).
//!
//! Each ingest is audio only the browser has, sent by the page in ~40 ms chunks on one WebSocket (GET upgraded,
//! host/src/http.rs) or as POSTs, and made an MXL flow like any other:
//!
//!   browser-tab   wbs-flow-browser-tab   BROWSER TAB   2 ch   the shared tab or window (getDisplayMedia)
//!   browser-mic   wbs-flow-browser-mic   BROWSER MIC   1 ch   this browser's microphone (getUserMedia)
//!
//! POST /api/ingest/<name>   body: raw little-endian Float32, interleaved, 48 kHz (whole frames, ≤ 1 s); 204 at once
//! GET  /api/ingest/<name>   {name, flow, label, channels, rate, receiving, depth_ms, frames_in, underruns, dropped, writing}
//! GET  /api/ingest          {ingests: [the same, each]}
//!
//! The page's clock is not the TAP's: the chunks wait in a small queue and a writer on the TAI clock takes them out,
//! so the flow's head is always at the clock (the router's outputs run as far as their slowest input has written,
//! and a head that stood still would hold them back). Playback starts once ~40 ms is queued; the queue running dry
//! (a gap, the share stopped) writes silence and starts over from the next chunk; more than ~200 ms queued drops the
//! oldest back to ~40 ms (the live edge). A flow, once made (with its first chunk), is written for as long as the TAP
//! runs: silence when nothing is sent, never stopped, so a router output that takes it never waits on it.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wbs_mxl::{engine, MxlFlow};
use wbs_rackio::{lock, MAX_BLOCK, RING_S};

pub const RATE: u32 = 48000;
/// Queued before playing (and what an overfull queue is cut back to): 40 ms.
const TARGET: usize = 1920;
/// Most queued: 200 ms; more, the oldest goes.
const MAX_DEPTH: usize = 9600;
/// The writer's tick.
const TICK: Duration = Duration::from_millis(2);
/// No chunk for this long: not receiving (the status says so; the writer writes silence anyway).
const IDLE: Duration = Duration::from_secs(2);

/// One named ingest.
pub struct Spec {
    /// its name in the path: /api/ingest/<name>
    pub name: &'static str,
    pub flow: &'static str,
    pub label: &'static str,
    pub channels: usize,
    /// what it is, for the signal path (wbs_plugin::path)
    pub what: &'static str,
}

/// Every ingest, in the order the BROWSER rack shows them.
pub const INGESTS: [Spec; 2] = [
    Spec { name: "browser-tab", flow: "wbs-flow-browser-tab", label: "BROWSER TAB", channels: 2,
           what: "the XTM page's shared tab or window (getDisplayMedia), sent by the page" },
    Spec { name: "browser-mic", flow: "wbs-flow-browser-mic", label: "BROWSER MIC", channels: 1,
           what: "the XTM page's microphone (getUserMedia, sent only while MIC ON is pressed)" },
];

/// The ingest named `name`.
pub fn spec(name: &str) -> Option<(usize, &'static Spec)> {
    INGESTS.iter().enumerate().find(|(_, s)| s.name == name)
}

/// The ingest writing `flow`.
pub fn spec_of_flow(flow: &str) -> Option<&'static Spec> {
    INGESTS.iter().find(|s| s.flow == flow)
}

/// A chunk: raw little-endian Float32, whole interleaved frames of `channels`; not a number is silence.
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

/// The queue between the page's chunks and the clock (interleaved).
pub struct Queue {
    ch: usize,
    q: VecDeque<f32>,
    primed: bool,
    last: Option<Instant>,
    frames_in: u64,
    underruns: u64,
    dropped: u64,
    /// the newest chunk's peak per channel, held and falling (the face's meter reads the Tap's word)
    peak: Vec<f32>,
}

impl Queue {
    pub fn new(ch: usize) -> Queue {
        Queue { ch, q: VecDeque::new(), primed: false, last: None, frames_in: 0, underruns: 0, dropped: 0, peak: vec![0.0; ch] }
    }

    fn depth(&self) -> usize {
        self.q.len() / self.ch
    }

    /// A chunk in (interleaved); an overfull queue goes back to the live edge.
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

    /// `n` frames out, planar: silence until ~40 ms is queued; run dry, the rest is silence and it primes again.
    pub fn take(&mut self, n: usize) -> Vec<Vec<f64>> {
        let mut out = vec![vec![0.0f64; n]; self.ch];
        // the held peak falls ~20 dB a second whatever comes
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

struct Slot {
    q: Mutex<Queue>,
    started: OnceLock<()>,
}

fn slots() -> &'static [Slot] {
    static S: OnceLock<Vec<Slot>> = OnceLock::new();
    S.get_or_init(|| INGESTS.iter().map(|s| Slot { q: Mutex::new(Queue::new(s.channels)), started: OnceLock::new() }).collect())
}

/// POST /api/ingest/<name>: queue the chunk (the writer starts with the first).
pub fn post(name: &str, body: &[u8]) -> Result<(), String> {
    let (i, sp) = spec(name).ok_or_else(|| format!("no ingest {name:?}"))?;
    let s = decode(body, sp.channels)?;
    lock(&slots()[i].q).push(&s);
    start(i);
    Ok(())
}

/// GET /api/ingest/<name>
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

/// GET /api/ingest
pub fn all() -> Value {
    json!({"ingests": INGESTS.iter().filter_map(|s| status(s.name)).collect::<Vec<_>>()})
}

/// The flow and its writer, made once (with the first chunk).
fn start(i: usize) {
    if slots()[i].started.set(()).is_err() {
        return;
    }
    std::thread::Builder::new().name(format!("ingest-{}", INGESTS[i].name)).spawn(move || writer(i)).ok();
}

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
            next = now; // a start, or a stall: from the live edge
        } else if now > next {
            let n = (now - next) as usize;
            let planar = lock(&slots()[i].q).take(n);
            wbs_mxl::write_planar_at(&flow, next, &planar);
            next = now;
        }
        std::thread::sleep(TICK);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(q.take(10).iter().all(|c| c.iter().all(|v| *v == 0.0)), "silence until 40 ms queued");
        q.push(&chunk[chunk.len() / 2..]);
        let out = q.take(4);
        assert_eq!(out[0], vec![0.0, 1.0, 2.0, 3.0], "left, de-interleaved, in order");
        assert_eq!(out[1], vec![0.0, -1.0, -2.0, -3.0]);
        let rest = q.take(TARGET); // 4 short: the tail is silence and it primes again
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
        assert_eq!(q.take(1)[0][0], (frames - TARGET) as f64, "the newest 40 ms kept");
    }

    #[test]
    fn the_peak_holds_and_falls() {
        let mut q = Queue::new(2);
        q.push(&[0.5, -0.8, 0.1, 0.2]);
        assert_eq!(q.peak, vec![0.5, 0.8]);
        q.take(RATE as usize); // a second: 20 dB down
        assert!((q.peak[1] - 0.08).abs() < 1e-3);
    }
}

// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The feed of the HEADPHONE MONITOR: any MXL flow from the Tap back to the page.
//!
//! Why: an operator on a laptop listens with no install other than the page (XTM #83; user, 2026-12-12: "web
//! browser microphone and heahone monitor").
//!
//! Why a separate file: the egress is one job, apart from the ingests (ingest.rs). plugin.rs calls `valid_flow`,
//! `FlowEgress::new`, `all`, `status`, `flows` and `CHUNK_MS`.
//!
//! GET /api/egress/<flow>   upgraded to a WebSocket (host/src/http.rs egress_socket). First a text message
//!                          {flow, found, label, channels, rate}, sent again when it changes. Then binary messages,
//!                          each 40 ms of the flow as little-endian Float32, interleaved L R, at the rate of the flow.
//!                          A mono flow goes on both sides. A wider flow gives its first two channels.
//! GET /api/egress/<flow>   (no upgrade) {flow, found, label, channels, rate, listeners}
//! GET /api/egress          {chunk_ms, listeners: [{id, flow, since_s, frames_sent, dropped}]}
//!
//! The live edge:
//! - The reader starts 40 ms behind the head of the flow. It takes whole 40 ms chunks when they are written.
//! - When it is more than 200 ms behind (a slow page or network), it goes to the head again and counts the dropped
//!   frames.
//! - The jitter buffer of the page (web/monitor.ts) does the rest.
//! - When the flow is not there, the reader looks for it again each 1 s.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wbs_plugin::{Egress, EgressMsg};
use wbs_rackio::{lock, Reader};

/// The length of each binary message, in ms. Why: the page and the devices list use the same chunk.
pub const CHUNK_MS: u64 = 40;
/// The maximum delay behind the head, in ms. More than this, and the reader goes back to the live edge.
/// Why: the monitor must stay close to live.
const MAX_BEHIND_MS: u64 = 200;
/// The maximum wait in `next` before it gives `Idle`.
/// Why: between two calls, the host checks the socket and the shutdown.
const WAIT: Duration = Duration::from_millis(50);
/// The wait before the reader looks again for a flow that it did not find. Why: an open is not free.
const RETRY: Duration = Duration::from_secs(1);

/// Tells if `id` is a flow id that the egress accepts: letters, digits and `- _ . :`, max. 128 characters.
///
/// Why: the id comes from the URL path. This check refuses paths such as `../etc`.
pub fn valid_flow(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c))
}

/// One page that listens, for GET /api/egress. Why: the status shows each listener and its counts.
struct Listener {
    flow: String,
    since: Instant,
    frames_sent: u64,
    dropped: u64,
}

/// Gives the table of listeners, by id. Why: each `FlowEgress` adds itself and removes itself on drop.
fn listeners() -> &'static Mutex<HashMap<u64, Listener>> {
    static L: OnceLock<Mutex<HashMap<u64, Listener>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(HashMap::new()))
}
/// The id of the next listener. Why: each listener has its own id in the table and in the log.
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Gives the head of the flow as an absolute (TAI) sample count, as the router reads its inputs.
///
/// Why: the reader compares its position with the head on one count, without the wrap of the ring.
fn head_abs(now_abs: u64, rd: &Reader) -> Option<u64> {
    let len = rd.len().max(1) as u64;
    let h = rd.head()? as u64;
    let behind = (now_abs % len + len - h) % len;
    // A head ahead of the clock (a writer that stamps the future) counts as now.
    Some(now_abs - if behind > len / 2 { 0 } else { behind })
}

/// Changes planar samples into interleaved stereo little-endian Float32.
///
/// Why: the page plays stereo. A mono flow goes on both sides. A wider flow gives its first two channels.
pub fn to_stereo_le(planar: &[Vec<f32>], n: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(n * 8);
    let l = planar.first();
    let r = planar.get(1).or(l);
    for i in 0..n {
        let a = l.and_then(|c| c.get(i)).copied().unwrap_or(0.0);
        let b = r.and_then(|c| c.get(i)).copied().unwrap_or(0.0);
        out.extend_from_slice(&a.to_le_bytes());
        out.extend_from_slice(&b.to_le_bytes());
    }
    out
}

/// Gives the next read position and the dropped frames: (start, dropped).
///
/// Why: the reader must stay at the live edge. `next` = 0 is a start. When the reader is more than `max` behind,
/// or ahead of the head (the flow was made again), it starts again one chunk behind the head.
pub fn place(next: u64, end: u64, chunk: u64, max: u64) -> (u64, u64) {
    if next == 0 || next > end {
        return (end.saturating_sub(chunk), 0);
    }
    if end - next > max {
        return (end.saturating_sub(chunk), end - chunk - next);
    }
    (next, 0)
}

/// One page that listens to one flow. Why: the host keeps one egress for each open WebSocket.
pub struct FlowEgress {
    id: u64,
    flow: String,
    rd: Option<Reader>,
    tried: Option<Instant>,
    next: u64,
    /// The last hello sent. The egress sends the hello again when it changes.
    said: String,
}

impl FlowEgress {
    /// Makes the egress for `flow` and adds it to the listeners. Why: plugin.rs calls it for each new WebSocket.
    pub fn new(flow: &str) -> FlowEgress {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        lock(listeners()).insert(id, Listener { flow: flow.to_string(), since: Instant::now(), frames_sent: 0, dropped: 0 });
        wbs_log::info("browser", &format!("headphone monitor {id}: {flow} to the page"));
        FlowEgress { id, flow: flow.to_string(), rd: None, tried: None, next: 0, said: String::new() }
    }

    /// Gives the hello text when it changed, else `None`.
    ///
    /// Why: the page must know the label, the width and the rate before it plays, and when they change.
    fn hello(&mut self) -> Option<EgressMsg> {
        let v = match &self.rd {
            Some(rd) => json!({"flow": self.flow, "found": true, "label": rd.label(), "channels": rd.channels(), "rate": rd.rate(), "chunk_ms": CHUNK_MS}),
            None => json!({"flow": self.flow, "found": false}),
        };
        let s = v.to_string();
        if s == self.said {
            return None;
        }
        self.said = s.clone();
        Some(EgressMsg::Text(s))
    }
}

impl Drop for FlowEgress {
    /// Removes the listener. Why: the status must not show a closed WebSocket.
    fn drop(&mut self) {
        lock(listeners()).remove(&self.id);
        wbs_log::info("browser", &format!("headphone monitor {}: {} closed", self.id, self.flow));
    }
}

impl Egress for FlowEgress {
    /// Gives the next message: the hello, 40 ms of audio, or `Idle` after 50 ms with nothing.
    ///
    /// Why: the host calls this in a loop and sends each message on the WebSocket.
    fn next(&mut self) -> Option<EgressMsg> {
        let t0 = Instant::now();
        loop {
            if self.rd.is_none() && self.tried.is_none_or(|t| t.elapsed() >= RETRY) {
                self.tried = Some(Instant::now());
                self.rd = Reader::open(&self.flow).filter(|rd| rd.rate() > 0 && rd.channels() > 0);
                self.next = 0;
            }
            if let Some(m) = self.hello() {
                return Some(m);
            }
            if let Some(rd) = &self.rd {
                let rate = rd.rate() as u64;
                let chunk = rate * CHUNK_MS / 1000;
                let now_abs = ((wbs_common::current_tai_ns() as u128 * rate as u128) / 1_000_000_000u128) as u64;
                let Some(end) = head_abs(now_abs, rd) else {
                    self.rd = None; // The flow is gone. The reader looks for it again.
                    continue;
                };
                let (at, dropped) = place(self.next, end, chunk, rate * MAX_BEHIND_MS / 1000);
                self.next = at;
                if dropped > 0 {
                    if let Some(l) = lock(listeners()).get_mut(&self.id) {
                        l.dropped += dropped;
                    }
                }
                if end - self.next >= chunk {
                    let n = chunk as usize;
                    let pos = (self.next % rd.len().max(1) as u64) as usize;
                    let planar = rd.read(pos, n);
                    self.next += chunk;
                    if let Some(l) = lock(listeners()).get_mut(&self.id) {
                        l.frames_sent += chunk;
                    }
                    return Some(EgressMsg::Binary(to_stereo_le(&planar, n)));
                }
            }
            if t0.elapsed() >= WAIT {
                return Some(EgressMsg::Idle);
            }
            std::thread::sleep(Duration::from_millis(4));
        }
    }
}

/// GET /api/egress: the chunk, the limit and each listener. Why: the face and the tests read the listeners.
pub fn all() -> Value {
    let l = lock(listeners());
    let mut v: Vec<(&u64, &Listener)> = l.iter().collect();
    v.sort_by_key(|(id, _)| **id);
    json!({"chunk_ms": CHUNK_MS, "max_behind_ms": MAX_BEHIND_MS, "listeners": v.iter().map(|(id, x)| json!({
        "id": id, "flow": x.flow, "since_s": x.since.elapsed().as_secs(), "frames_sent": x.frames_sent, "dropped": x.dropped,
    })).collect::<Vec<_>>()})
}

/// GET /api/egress/<flow> without an upgrade: the flow and its number of listeners.
///
/// Why: the face can see if a flow exists before it opens the WebSocket.
pub fn status(flow: &str) -> Value {
    let n = lock(listeners()).values().filter(|l| l.flow == flow).count();
    match Reader::open(flow) {
        Some(rd) => json!({"flow": flow, "found": true, "label": rd.label(), "channels": rd.channels(), "rate": rd.rate(), "listeners": n}),
        None => json!({"flow": flow, "found": false, "listeners": n}),
    }
}

/// Gives the flows that pages listen to now, sorted, each one time.
///
/// Why: the device of the headphone monitor (plugin.rs) reads these flows.
pub fn flows() -> Vec<String> {
    let mut v: Vec<String> = lock(listeners()).values().map(|l| l.flow.clone()).collect();
    v.sort();
    v.dedup();
    v
}

/// Tests of the egress: flow ids, stereo, the live edge and the listeners.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flow_ids() {
        assert!(valid_flow("wbs-flow-master-stereo"));
        assert!(valid_flow("wbs-rx1-ams81"));
        assert!(!valid_flow(""));
        assert!(!valid_flow("../etc"));
        assert!(!valid_flow("a b"));
    }

    #[test]
    fn stereo_from_mono_and_wide() {
        let f = |b: &[u8]| b.chunks_exact(4).map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]])).collect::<Vec<_>>();
        assert_eq!(f(&to_stereo_le(&[vec![0.5, -0.5]], 2)), vec![0.5, 0.5, -0.5, -0.5], "mono on both sides");
        assert_eq!(f(&to_stereo_le(&[vec![0.1], vec![0.2], vec![0.3]], 1)), vec![0.1, 0.2], "the first two of a wider flow");
        assert_eq!(f(&to_stereo_le(&[], 1)), vec![0.0, 0.0], "nothing: silence");
    }

    #[test]
    fn the_live_edge() {
        // A start: one chunk behind the head.
        assert_eq!(place(0, 10_000, 1920, 9600), (8080, 0));
        // In time: no change.
        assert_eq!(place(9000, 10_000, 1920, 9600), (9000, 0));
        // Too far behind: back to the edge. The skipped frames are counted.
        assert_eq!(place(100, 20_000, 1920, 9600), (18_080, 17_980));
        // Ahead of the head (the flow was made again): start again.
        assert_eq!(place(30_000, 20_000, 1920, 9600), (18_080, 0));
    }

    #[test]
    fn a_missing_flow_says_so_once() {
        let mut e = FlowEgress::new("wbs-no-such-flow-for-the-test");
        match e.next() {
            Some(EgressMsg::Text(t)) => assert!(t.contains("\"found\":false"), "{t}"),
            _ => panic!("a hello first"),
        }
        assert!(matches!(e.next(), Some(EgressMsg::Idle)), "then idle, not the hello again");
        assert!(all()["listeners"].as_array().unwrap().iter().any(|l| l["flow"] == "wbs-no-such-flow-for-the-test"));
        assert_eq!(status("wbs-no-such-flow-for-the-test")["listeners"], 1);
        drop(e);
        assert_eq!(status("wbs-no-such-flow-for-the-test")["listeners"], 0);
    }
}

// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The HEADPHONE MONITOR's feed: any MXL flow from the Tap back to the page (XTM #83; user, 2026-12-12: "web browser
//! microphone and heahone monitor"), so an operator on a laptop listens with nothing installed but the page.
//!
//! GET /api/egress/<flow>   upgraded to a WebSocket (host/src/http.rs egress_socket): first a text message
//!                          {flow, found, label, channels, rate} (again whenever that changes), then binary messages,
//!                          each 40 ms of the flow as little-endian Float32, interleaved L R (a mono flow on both, a
//!                          wider one its first two channels), at the flow's own rate
//! GET /api/egress/<flow>   (no upgrade) {flow, found, label, channels, rate, listeners}
//! GET /api/egress          {chunk_ms, listeners: [{id, flow, since_s, frames_sent, dropped}]}
//!
//! Live edge: the reader starts 40 ms behind the flow's head and takes whole 40 ms chunks as they are written; more
//! than 200 ms behind (the page or the network slow) it skips to the head again and counts what it dropped. The
//! page's own jitter buffer (web/monitor.ts) does the rest. A flow not there yet is looked for once a second.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wbs_plugin::{Egress, EgressMsg};
use wbs_rackio::{lock, Reader};

/// A message every 40 ms.
pub const CHUNK_MS: u64 = 40;
/// More than this behind the head: back to the live edge.
const MAX_BEHIND_MS: u64 = 200;
/// Longest a `next` waits before saying it has nothing (the host checks the socket and the shutdown between).
const WAIT: Duration = Duration::from_millis(50);
/// A flow not found: looked for again after this.
const RETRY: Duration = Duration::from_secs(1);

/// A flow id the egress takes: the Tap's own ids (letters, digits, - _ . : and spaces as %20 already undone).
pub fn valid_flow(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c))
}

struct Listener {
    flow: String,
    since: Instant,
    frames_sent: u64,
    dropped: u64,
}

fn listeners() -> &'static Mutex<HashMap<u64, Listener>> {
    static L: OnceLock<Mutex<HashMap<u64, Listener>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(HashMap::new()))
}
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// The ring index of the flow's head on the absolute (TAI) sample count (as the router reads its inputs).
fn head_abs(now_abs: u64, rd: &Reader) -> Option<u64> {
    let len = rd.len().max(1) as u64;
    let h = rd.head()? as u64;
    let behind = (now_abs % len + len - h) % len;
    // a head ahead of the clock (a writer stamping the future) is taken as now
    Some(now_abs - if behind > len / 2 { 0 } else { behind })
}

/// Planar → interleaved stereo little-endian Float32: a mono flow on both sides, a wider one its first two.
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

/// Where the reader goes next: (start, frames dropped). `next` 0 is a start; behind more than `max`, or ahead of the
/// head (a flow made again), it starts over one chunk behind the head.
pub fn place(next: u64, end: u64, chunk: u64, max: u64) -> (u64, u64) {
    if next == 0 || next > end {
        return (end.saturating_sub(chunk), 0);
    }
    if end - next > max {
        return (end.saturating_sub(chunk), end - chunk - next);
    }
    (next, 0)
}

/// One page listening to one flow.
pub struct FlowEgress {
    id: u64,
    flow: String,
    rd: Option<Reader>,
    tried: Option<Instant>,
    next: u64,
    /// the last hello sent (sent again when it changes)
    said: String,
}

impl FlowEgress {
    pub fn new(flow: &str) -> FlowEgress {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        lock(listeners()).insert(id, Listener { flow: flow.to_string(), since: Instant::now(), frames_sent: 0, dropped: 0 });
        wbs_log::info("browser", &format!("headphone monitor {id}: {flow} to the page"));
        FlowEgress { id, flow: flow.to_string(), rd: None, tried: None, next: 0, said: String::new() }
    }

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
    fn drop(&mut self) {
        lock(listeners()).remove(&self.id);
        wbs_log::info("browser", &format!("headphone monitor {}: {} closed", self.id, self.flow));
    }
}

impl Egress for FlowEgress {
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
                    self.rd = None; // gone: looked for again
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

/// GET /api/egress
pub fn all() -> Value {
    let l = lock(listeners());
    let mut v: Vec<(&u64, &Listener)> = l.iter().collect();
    v.sort_by_key(|(id, _)| **id);
    json!({"chunk_ms": CHUNK_MS, "max_behind_ms": MAX_BEHIND_MS, "listeners": v.iter().map(|(id, x)| json!({
        "id": id, "flow": x.flow, "since_s": x.since.elapsed().as_secs(), "frames_sent": x.frames_sent, "dropped": x.dropped,
    })).collect::<Vec<_>>()})
}

/// GET /api/egress/<flow> (no upgrade)
pub fn status(flow: &str) -> Value {
    let n = lock(listeners()).values().filter(|l| l.flow == flow).count();
    match Reader::open(flow) {
        Some(rd) => json!({"flow": flow, "found": true, "label": rd.label(), "channels": rd.channels(), "rate": rd.rate(), "listeners": n}),
        None => json!({"flow": flow, "found": false, "listeners": n}),
    }
}

/// The flows being listened to now (the headphone monitor device's reads).
pub fn flows() -> Vec<String> {
    let mut v: Vec<String> = lock(listeners()).values().map(|l| l.flow.clone()).collect();
    v.sort();
    v.dedup();
    v
}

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
        // a start: one chunk behind the head
        assert_eq!(place(0, 10_000, 1920, 9600), (8080, 0));
        // keeping up: where it was
        assert_eq!(place(9000, 10_000, 1920, 9600), (9000, 0));
        // too far behind: back to the edge, what was skipped counted
        assert_eq!(place(100, 20_000, 1920, 9600), (18_080, 17_980));
        // ahead of the head (the flow made again): over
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

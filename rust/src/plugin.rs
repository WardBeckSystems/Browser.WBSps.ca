// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The plugin of BROWSER for the Tap host: the routes /api/ingest/<name> (the audio of the page in) and
//! /api/egress/<flow> (a flow back to the page), the devices and the signal path of the flows.
//!
//! Why a separate file: the host contract is one job, apart from the ingests (ingest.rs) and the egress
//! (egress.rs). lib.rs re-exports `plug`, and the Tap host calls it when it starts.

use wbs_plugin::{json_reply, Plugin, Reply, RouteResult};

use crate::{egress, ingest};

/// The BROWSER plugin. Why: the host calls the `Plugin` trait on one object for each plugin.
struct BrowserPlugin;

impl Plugin for BrowserPlugin {
    wbs_plugin::endpoints!();
    /// Gives the plugin name "browser". Why: the host logs and lists the plugin by this name.
    fn name(&self) -> &'static str {
        "browser"
    }
    /// Gives one device for each ingest and one for the headphone monitor.
    ///
    /// Why: the devices list (Discovery, NMOS, the signal path) shows what the plugin writes and reads.
    fn devices(&self) -> Vec<wbs_plugin::Device> {
        let mut d: Vec<wbs_plugin::Device> = ingest::INGESTS
            .iter()
            .map(|s| {
                let st = ingest::status(s.name).unwrap_or_default();
                wbs_plugin::Device {
                    id: s.name.to_string(),
                    label: s.label.to_string(),
                    kind: "browser-ingest".into(),
                    on: st["receiving"].as_bool().unwrap_or(false),
                    writes: vec![s.flow.to_string()],
                    reads: Vec::new(),
                    endpoints: vec![format!("/api/ingest/{}", s.name)],
                    extra: serde_json::json!({"channels": s.channels, "what": s.what}),
                }
            })
            .collect();
        let listening = egress::flows();
        d.push(wbs_plugin::Device {
            id: "headphone-monitor".into(),
            label: "BROWSER HEADPHONE MONITOR".into(),
            kind: "browser-egress".into(),
            on: !listening.is_empty(),
            writes: Vec::new(),
            reads: listening,
            endpoints: vec!["/api/egress".into()],
            extra: serde_json::json!({"chunk_ms": egress::CHUNK_MS}),
        });
        d
    }

    /// Answers GET /api/ingest, /api/ingest/<name>, /api/egress and /api/egress/<flow>.
    ///
    /// Why: the face polls these paths for the state of each ingest and listener. An unknown ingest gives `None`,
    /// so that another plugin can answer it. A flow id that is not valid gives 400.
    fn get(&self, path: &str, _query: &str) -> Option<RouteResult> {
        if path == "/api/ingest" {
            return Some(Ok(json_reply(&ingest::all())));
        }
        if path == "/api/egress" {
            return Some(Ok(json_reply(&egress::all())));
        }
        if let Some(name) = path.strip_prefix("/api/ingest/") {
            return ingest::status(name).map(|v| Ok(json_reply(&v)));
        }
        let flow = path.strip_prefix("/api/egress/")?;
        Some(if egress::valid_flow(flow) { Ok(json_reply(&egress::status(flow))) } else { Ok(Reply::Empty(400)) })
    }

    /// Accepts POST /api/ingest/<name>: one chunk of audio. It replies 204.
    ///
    /// Why: a page without a WebSocket sends its audio with POSTs.
    fn post_bytes(&self, path: &str, body: &[u8]) -> Option<RouteResult> {
        let name = path.strip_prefix("/api/ingest/")?;
        ingest::spec(name)?;
        Some(ingest::post(name, body).map(|_| Reply::Empty(204)))
    }

    /// Opens the WebSocket feed of GET /api/egress/<flow> for one listener.
    ///
    /// Why: the headphone monitor plays a flow of the Tap in the page. The host sends what `FlowEgress` gives.
    fn egress(&self, path: &str, _query: &str) -> Option<Result<Box<dyn wbs_plugin::Egress>, String>> {
        let flow = path.strip_prefix("/api/egress/")?;
        Some(if egress::valid_flow(flow) { Ok(Box::new(egress::FlowEgress::new(flow))) } else { Err(format!("{flow:?}: not a flow id")) })
    }
}

/// Connects BROWSER to the host: it registers the plugin and the signal path of its flows.
///
/// Why: the Tap host calls this function when it starts. Without it, the routes and the flows are not there.
pub fn plug() {
    wbs_plugin::register(&BrowserPlugin);
    wbs_plugin::path::provide(hop);
}

/// Gives the signal path of the flow of an ingest, or `None` for another flow.
///
/// Why: the signal path view shows where a browser flow comes from.
fn hop(flow: &str) -> Option<wbs_plugin::path::Hop> {
    let s = ingest::spec_of_flow(flow)?;
    Some(wbs_plugin::path::Hop::new().step(format!("{}: {} (/api/ingest/{})", s.label, s.what, s.name)))
}

/// Tests of the plugin contract.
#[cfg(test)]
mod tests {
    use wbs_plugin::Plugin;

    /// Checks the order of the devices and the flow of the microphone.
    #[test]
    fn devices_are_the_ingests_and_the_monitor() {
        let d = super::BrowserPlugin.devices();
        let ids: Vec<&str> = d.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["browser-tab", "browser-mic", "headphone-monitor"]);
        assert_eq!(d[1].writes, ["wbs-flow-browser-mic"]);
    }

    /// Checks each route, the refusals and the signal path.
    #[test]
    fn routes() {
        let p = super::BrowserPlugin;
        assert!(p.get("/api/ingest/browser-mic", "").is_some());
        assert!(p.get("/api/ingest/nothing", "").is_none(), "another plugin's ingest, if any");
        assert!(p.get("/api/ingest", "").is_some());
        assert!(p.get("/api/egress", "").is_some());
        assert!(matches!(p.get("/api/egress/../x", ""), Some(Ok(wbs_plugin::Reply::Empty(400)))));
        assert!(p.post_bytes("/api/ingest/nothing", &[0; 8]).is_none());
        assert!(matches!(p.post_bytes("/api/ingest/browser-mic", &[0; 3]), Some(Err(_))), "not whole frames");
        assert!(p.egress("/api/router", "").is_none());
        assert!(matches!(p.egress("/api/egress/a b", ""), Some(Err(_))));
        assert!(super::hop("wbs-flow-browser-tab").is_some());
        assert!(super::hop("wbs-router-out-1").is_none());
    }
}

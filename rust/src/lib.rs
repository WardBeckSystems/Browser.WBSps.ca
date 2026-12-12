// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! BROWSER (XTM #83; user, 2026-12-12: "the very first module on the inputs should be a web browser reciever" · "and
//! then another called web browser microphone and heahone monitor inputs"): the page's own audio in and out of the
//! Tap, the plugin behind the XTM's INPUTS ▸ BROWSER rack (this repo's web/).
//!
//! - ingest.rs: named ingests, each a flow: the shared tab (wbs-flow-browser-tab) and this browser's microphone
//!   (wbs-flow-browser-mic). /api/ingest/<name>, a WebSocket or POSTs.
//! - egress.rs: the headphone monitor's feed, any flow back to the page. /api/egress/<flow>, a WebSocket.

pub mod egress;
pub mod ingest;
mod plugin;
pub use plugin::plug;

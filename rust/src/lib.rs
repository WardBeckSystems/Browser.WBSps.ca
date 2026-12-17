// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! BROWSER: the page's own audio in and out of the Tap. The XTM shows it as the INPUTS ▸ BROWSER rack (this
//! repository's web/).
//!
//! Why: the user asked for it (XTM #83; user, 2026-12-12: "the very first module on the inputs should be a web
//! browser reciever" · "and then another called web browser microphone and heahone monitor inputs"). The page
//! sends and gets audio with no other install.
//!
//! Files:
//! - ingest.rs: the named ingests. Each ingest is one flow: the shared tab (wbs-flow-browser-tab) and the
//!   microphone of this browser (wbs-flow-browser-mic). The page sends to /api/ingest/<name> on a WebSocket or
//!   with POSTs.
//! - egress.rs: the feed of the headphone monitor. It sends any flow back to the page on the WebSocket
//!   /api/egress/<flow>.
//! - plugin.rs: the plugin that connects the crate to the Tap host.

/// A flow of the Tap back to the page: the HEADPHONE of the M470W.
pub mod egress;
/// The audio of the page into the Tap: the M490W and the MIC of the M470W.
pub mod ingest;
mod plugin;
pub use plugin::plug;

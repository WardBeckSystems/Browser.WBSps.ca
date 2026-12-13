// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! Build step: writes the endpoint catalogue of this plugin.
//!
//! Why: `wbs_plugin::endpoints!()` in plugin.rs reads the catalogue. The host lists each endpoint from it.

fn main() {
    wbs_plugin_build::endpoints();
}

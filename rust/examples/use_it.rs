// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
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

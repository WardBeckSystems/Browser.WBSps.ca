# Test: Browser

## Automated

From the XTM ([XTM.WBSps.ca](https://github.com/WardBeckSystems/XTM.WBSps.ca)):

```sh
node tools/module-test.mjs Browser.WBSps.ca
```

It runs [test/module-test.json](test/module-test.json): links, `cargo test -p wbs-browser`, the XTM headless (WBR and WBM in INPUTS ▸ BROWSER), and the `GET` calls when the Tap answers.

`cargo test -p wbs-browser` covers:

- The two ingests, their flows and widths; an unknown name refused.
- Decoding whole frames (stereo and mono), not a number as silence, at most a second.
- The queue: silence until 40 ms is in, in order, run dry and primed again, cut back to the live edge past 200 ms; the held peak.
- The egress: flow ids, stereo from mono and wider flows, the live edge (start, keeping up, too far behind, a flow made again), a missing flow said once, listeners counted and gone.
- The plugin's routes and devices.

## By hand

Audio plays and goes out: do these yourself, never from a headless test.

1. INPUTS ▸ BROWSER. **SHARE**, pick a tab playing audio with "share audio" ticked: SHARED shows its title, the VU moves, TAP turns green (`40MS U0 D0`). The router's CH 2 shows the same tab. **STOP**: the share ends (the browser's bar goes too).
2. **MIC ON**: the browser asks for the microphone. Allow: the VU moves as you speak, TAP turns green; `wbs-flow-browser-mic` is in the console's channel pickers. ECHO / NOISE / AGC in: the microphone is opened again with them.
3. Deny the microphone: `NOT ALLOWED`, nothing sent.
4. HEADPHONE: SOURCE the master, **LISTEN**: the master plays here, LINK green with the buffer in ms. LEVEL turns it, MUTE silences it (the VU drops), OUTPUT moves it to another output (where the browser can).
5. Stop the Tap while listening: LINK `NO TAP`; start it: it plays again within 2 s.

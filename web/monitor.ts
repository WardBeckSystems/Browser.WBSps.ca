/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * HEADPHONE MONITOR: any flow of the Tap, played on the output of this browser.
 *
 * Why: an operator on a laptop listens with no install other than the page (XTM #83; user, 2026-12-12: "web browser
 * microphone and heahone monitor"). Why a separate file: the monitor is one job, apart from the drawing (index.ts)
 * and the microphone (mic.ts). Used by index.ts.
 *
 * - LISTEN opens one WebSocket, /api/egress/<flow> (this repository's rust/ egress.rs). The Tap sends a text hello
 *   {found, label, channels, rate}, then 40 ms of stereo Float32 in each message.
 * - The audio goes into the ring of an AudioWorklet, a small jitter buffer. Playback starts when 80 ms is in. When the
 *   ring is empty, it waits for 80 ms again. When more than 300 ms is in, the oldest audio goes (the live edge).
 * - The AudioContext runs at the rate of the flow. Thus this file does not resample.
 * - LEVEL and MUTE are a gain after the worklet. The output device is the device of the context (setSinkId, when the
 *   browser has it).
 * - When the socket closes while LISTEN is in, the monitor opens it again each 2 s.
 * - This browser keeps the picks. It never keeps LISTEN: after a reload, nothing plays until the user pushes it.
 */

import { DAEMON } from './browser';

/** The localStorage key of the picks. Why: the picks stay in this browser after a reload. */
const KEY = 'xtm.browser.monitor';
/** The audio in the ring before playback starts, in ms. Why: it absorbs the jitter of the network. */
const TARGET_MS = 80;
/** The maximum audio in the ring, in ms. More than this, and the ring goes back to TARGET_MS. Why: the delay stays short. */
const MAX_MS = 300;
/** The lowest LEVEL, in dB. At this level the gain is 0. Why: the LEVEL control of index.ts has this range. */
export const LEVEL_MIN = -60;
/** The highest LEVEL, in dB. Why: the LEVEL control of index.ts has this range. */
export const LEVEL_MAX = 6;

/** The picks that this browser keeps. Why: `load` and `save` use the same shape. */
interface Saved { flow: string; sink: string; level: number; mute: boolean }
/** Reads the picks, or the defaults (the master, −12 dB). Why: the picks come back after a reload. */
const load = (): Saved => {
  const d: Saved = { flow: 'wbs-flow-master-stereo', sink: '', level: -12, mute: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return d; }
};

/**
 * The source of the AudioWorklet: a stereo ring with a jitter buffer. It reports the depth, the underruns and the
 * dropped frames each 50 blocks.
 *
 * Why: the audio must play on the audio thread, with no gaps from the main thread. A Blob URL loads it, so that the
 * face needs no extra file.
 */
const WORKLET = `
class WbsMonitor extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const p = o.processorOptions;
    this.cap = p.cap; this.target = p.target; this.max = p.max;
    this.buf = new Float32Array(this.cap * 2); this.r = 0; this.w = 0; this.n = 0;
    this.primed = false; this.under = 0; this.drop = 0; this.tick = 0;
    this.port.onmessage = (e) => this.push(e.data);
  }
  push(b) {
    const f = b.length >> 1;
    for (let i = 0; i < f; i++) { this.buf[2 * this.w] = b[2 * i]; this.buf[2 * this.w + 1] = b[2 * i + 1]; this.w = (this.w + 1) % this.cap; }
    this.n += f;
    if (this.n > this.max) { const cut = this.n - this.target; this.r = (this.r + cut) % this.cap; this.n -= cut; this.drop += cut; }
  }
  process(_in, outputs) {
    const o = outputs[0], L = o[0], R = o[1] || o[0], k = L.length;
    if (!this.primed && this.n >= this.target) this.primed = true;
    for (let i = 0; i < k; i++) {
      if (this.primed && this.n > 0) { L[i] = this.buf[2 * this.r]; R[i] = this.buf[2 * this.r + 1]; this.r = (this.r + 1) % this.cap; this.n--; }
      else { L[i] = 0; R[i] = 0; if (this.primed) { this.primed = false; this.under++; } }
    }
    if (++this.tick % 50 === 0) this.port.postMessage({ depth: this.n, under: this.under, drop: this.drop });
    return true;
  }
}
registerProcessor('wbs-monitor', WbsMonitor);
`;

/** An AudioContext that can have `setSinkId`. Why: not every browser has `setSinkId` on a context. */
type SinkCtx = AudioContext & { setSinkId?: (id: string) => Promise<void> };

/**
 * The headphone monitor: the socket, the jitter buffer, LEVEL, MUTE and the output.
 *
 * Why: one monitor plays for the page. The face reads its state and calls `set`, `setFlow`, `setSink`, `setLevel`
 * and `setMute`.
 */
class HeadphoneMonitor {
  s: Saved = load();
  on = false;
  /** The hello of the Tap: the flow is found, and its name, channels and rate. */
  hello: { found: boolean; label?: string; channels?: number; rate?: number } | null = null;
  /** The jitter buffer: the ms in it, the times it was empty, the frames dropped (from the worklet, two times each second). */
  buf = { ms: 0, under: 0, drop: 0 };
  /** True while the socket is open. */
  linked = false;
  outputs: { id: string; label: string }[] = [];
  private ws: WebSocket | null = null;
  private ctx: SinkCtx | null = null;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private retry = 0;
  private gen = 0;
  private held = 0;
  private heldAt = 0;
  private listeners = new Set<() => void>();

  /** True when the AudioContext has setSinkId. Why: the face shows OUTPUT only when the browser can pick an output. */
  readonly canPickOutput = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;

  /** Calls `cb` at each change. Why: the face draws the HEADPHONE section again. */
  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  /** Tells each listener of a change. Why: one place for each change of state. */
  private emit(): void { this.listeners.forEach((cb) => cb()); }
  /** Keeps the picks in this browser. Why: the picks stay after a reload. */
  private save(): void { try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch { /* none */ } }

  /** Gives the level that is heard, in dBFS after LEVEL and MUTE, held and falling approx. 20 dB each second. Why: the VU of HEADPHONE shows it. */
  peakDb(): number {
    if (!this.on || this.s.mute) return -120;
    const p = this.held * Math.pow(0.1, (performance.now() - this.heldAt) / 1000) * Math.pow(10, this.s.level / 20);
    return p > 1e-6 ? 20 * Math.log10(p) : -120;
  }

  /** Gets the outputs that the browser lists. Why: the OUTPUT pick shows them. */
  async listOutputs(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      this.outputs = all.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, k) => ({ id: d.deviceId, label: d.label || `OUTPUT ${k + 1}` }));
    } catch { this.outputs = []; }
  }

  /** Picks the SOURCE flow and opens the socket again while LISTEN is in. Why: the SOURCE pick calls it. */
  setFlow(flow: string): void {
    if (flow === this.s.flow) return;
    this.s.flow = flow;
    this.save();
    if (this.on) { this.close(); this.open(); }
    this.emit();
  }

  /** Picks the output device. Why: the OUTPUT pick calls it. */
  setSink(id: string): void {
    this.s.sink = id;
    this.save();
    void this.ctx?.setSinkId?.(id).catch(() => {});
    this.emit();
  }

  /** Sets LEVEL in dB, in the range LEVEL_MIN … LEVEL_MAX. Why: the LEVEL control calls it. */
  setLevel(db: number): void {
    this.s.level = Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, Math.round(db)));
    this.save();
    this.applyGain();
  }

  /** Sets MUTE. Why: the MUTE key calls it. */
  setMute(m: boolean): void { this.s.mute = m; this.save(); this.applyGain(); this.emit(); }

  /** Sets the gain from LEVEL and MUTE, with a 15 ms ramp. Why: a step in the gain gives a click. */
  private applyGain(): void {
    if (!this.gain || !this.ctx) return;
    const g = this.s.mute || this.s.level <= LEVEL_MIN ? 0 : Math.pow(10, this.s.level / 20);
    this.gain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.015);
  }

  /** Turns LISTEN in or out. Why: the LISTEN key calls it. The AudioContext can start now, because a click started it. */
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) this.open(); else this.close(true);
    this.emit();
  }

  /**
   * Opens the WebSocket of the flow and sends each binary message to the worklet.
   *
   * Why: the audio comes from the Tap on this socket. `gen` ignores the messages of an old socket.
   */
  private open(): void {
    const gen = ++this.gen;
    window.clearTimeout(this.retry);
    let ws: WebSocket;
    try { ws = new WebSocket(`${DAEMON.replace(/^http/, 'ws')}/api/egress/${encodeURIComponent(this.s.flow)}`); } catch { this.again(gen); return; }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { if (gen === this.gen) { this.linked = true; this.emit(); } };
    ws.onclose = () => { if (gen !== this.gen) return; this.linked = false; this.ws = null; this.emit(); this.again(gen); };
    ws.onmessage = (e) => {
      if (gen !== this.gen) return;
      if (typeof e.data === 'string') { void this.greet(e.data, gen); return; }
      const b = new Float32Array(e.data as ArrayBuffer);
      const fall = Math.pow(0.1, (performance.now() - this.heldAt) / 1000);
      let p = this.held * fall;
      for (let i = 0; i < b.length; i++) { const v = Math.abs(b[i]!); if (v > p) p = v; }
      this.held = p;
      this.heldAt = performance.now();
      this.node?.port.postMessage(b, [b.buffer]);
    };
  }

  /** Opens the socket again after 2 s while LISTEN is in. Why: the monitor comes back when the Tap starts again. */
  private again(gen: number): void {
    if (!this.on || gen !== this.gen) return;
    this.retry = window.setTimeout(() => { if (this.on && gen === this.gen) this.open(); }, 2000);
  }

  /** Reads the hello of the Tap. When the rate is new, it makes a new context at that rate. Why: no resampling in the page. */
  private async greet(text: string, gen: number): Promise<void> {
    try { this.hello = JSON.parse(text); } catch { return; }
    const rate = this.hello?.rate;
    if (this.hello?.found && rate && (!this.ctx || this.ctx.sampleRate !== rate)) await this.context(rate, gen);
    this.emit();
  }

  /**
   * Makes the AudioContext at `rate`, loads the worklet and connects worklet → gain → output.
   *
   * Why: the context must run at the rate of the flow. A context from an old socket (`gen`) is not used.
   */
  private async context(rate: number, gen: number): Promise<void> {
    this.dropContext();
    let ctx: SinkCtx;
    try { ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }) as SinkCtx; } catch { return; }
    this.ctx = ctx;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } catch { return; } finally { URL.revokeObjectURL(url); }
    if (gen !== this.gen || this.ctx !== ctx) return;
    const node = new AudioWorkletNode(ctx, 'wbs-monitor', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: { cap: rate, target: Math.round((rate * TARGET_MS) / 1000), max: Math.round((rate * MAX_MS) / 1000) },
    });
    node.port.onmessage = (e: MessageEvent<{ depth: number; under: number; drop: number }>) => {
      const d = e.data, ms = Math.round((d.depth * 1000) / rate);
      const moved = d.under !== this.buf.under || d.drop !== this.buf.drop;
      this.buf = { ms, under: d.under, drop: d.drop };
      if (moved) this.emit();
    };
    const gain = ctx.createGain();
    node.connect(gain).connect(ctx.destination);
    this.node = node;
    this.gain = gain;
    gain.gain.value = 0;
    this.applyGain();
    if (this.s.sink && ctx.setSinkId) await ctx.setSinkId(this.s.sink).catch(() => {});
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  }

  /** Disconnects and closes the context. Why: a new rate or LISTEN out needs a new context or none. */
  private dropContext(): void {
    try { this.node?.disconnect(); } catch { /* gone */ }
    this.node = null;
    this.gain = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  /** Closes the socket and clears the state. With `all`, it also closes the context. Why: a new SOURCE keeps the context; LISTEN out does not. */
  private close(all = false): void {
    this.gen++;
    window.clearTimeout(this.retry);
    const ws = this.ws;
    this.ws = null;
    this.linked = false;
    if (ws) { ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch { /* gone */ } }
    this.hello = null;
    this.held = 0;
    this.buf = { ms: 0, under: 0, drop: 0 };
    if (all) this.dropContext();
  }
}

/** The one headphone monitor of the page. Why: index.ts reads and drives it. */
export const headphoneMonitor = new HeadphoneMonitor();

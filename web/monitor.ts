/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * HEADPHONE MONITOR (XTM #83; user, 2026-12-12: "web browser microphone and heahone monitor"): any flow of the Tap
 * played on this browser's own output, so an operator on a laptop listens with nothing installed but the page.
 *
 * LISTEN opens one WebSocket, /api/egress/<flow> (this repo's rust/ egress.rs): a text hello {found, label, channels,
 * rate}, then 40 ms of stereo Float32 at a time. They go into an AudioWorklet's ring, a small jitter buffer: playing
 * starts once 80 ms is in; run dry, it waits for 80 ms again; more than 300 ms in, the oldest goes (the live edge).
 * The AudioContext runs at the flow's own rate, so nothing is resampled here. LEVEL and MUTE are a gain after it; the
 * output device is the context's (setSinkId, where the browser has it). A dropped socket is opened again every 2 s
 * while LISTEN is in. The picks are kept in this browser; LISTEN never is (nothing plays after a reload until pressed).
 */

import { DAEMON } from './browser';

const KEY = 'xtm.browser.monitor';
/** played once this much is in, ms */
const TARGET_MS = 80;
/** more than this in: back to TARGET_MS */
const MAX_MS = 300;
export const LEVEL_MIN = -60;
export const LEVEL_MAX = 6;

interface Saved { flow: string; sink: string; level: number; mute: boolean }
const load = (): Saved => {
  const d: Saved = { flow: 'wbs-flow-master-stereo', sink: '', level: -12, mute: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return d; }
};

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

type SinkCtx = AudioContext & { setSinkId?: (id: string) => Promise<void> };

class HeadphoneMonitor {
  s: Saved = load();
  on = false;
  /** the Tap's hello: the flow found, its name, channels and rate */
  hello: { found: boolean; label?: string; channels?: number; rate?: number } | null = null;
  /** the jitter buffer: ms in it, times run dry, frames dropped (the worklet's word, twice a second) */
  buf = { ms: 0, under: 0, drop: 0 };
  /** the socket is open */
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

  /** setSinkId on an AudioContext: the output can be picked */
  readonly canPickOutput = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;

  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  private emit(): void { this.listeners.forEach((cb) => cb()); }
  private save(): void { try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch { /* none */ } }

  /** what is heard, dBFS after LEVEL and MUTE, held and falling ~20 dB a second */
  peakDb(): number {
    if (!this.on || this.s.mute) return -120;
    const p = this.held * Math.pow(0.1, (performance.now() - this.heldAt) / 1000) * Math.pow(10, this.s.level / 20);
    return p > 1e-6 ? 20 * Math.log10(p) : -120;
  }

  async listOutputs(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      this.outputs = all.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, k) => ({ id: d.deviceId, label: d.label || `OUTPUT ${k + 1}` }));
    } catch { this.outputs = []; }
  }

  setFlow(flow: string): void {
    if (flow === this.s.flow) return;
    this.s.flow = flow;
    this.save();
    if (this.on) { this.close(); this.open(); }
    this.emit();
  }

  setSink(id: string): void {
    this.s.sink = id;
    this.save();
    void this.ctx?.setSinkId?.(id).catch(() => {});
    this.emit();
  }

  setLevel(db: number): void {
    this.s.level = Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, Math.round(db)));
    this.save();
    this.applyGain();
  }

  setMute(m: boolean): void { this.s.mute = m; this.save(); this.applyGain(); this.emit(); }

  private applyGain(): void {
    if (!this.gain || !this.ctx) return;
    const g = this.s.mute || this.s.level <= LEVEL_MIN ? 0 : Math.pow(10, this.s.level / 20);
    this.gain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.015);
  }

  /** LISTEN in / out (a click: the AudioContext may start now). */
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) this.open(); else this.close(true);
    this.emit();
  }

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

  private again(gen: number): void {
    if (!this.on || gen !== this.gen) return;
    this.retry = window.setTimeout(() => { if (this.on && gen === this.gen) this.open(); }, 2000);
  }

  /** the Tap's hello: a context at the flow's rate, made (again) when that rate is new */
  private async greet(text: string, gen: number): Promise<void> {
    try { this.hello = JSON.parse(text); } catch { return; }
    const rate = this.hello?.rate;
    if (this.hello?.found && rate && (!this.ctx || this.ctx.sampleRate !== rate)) await this.context(rate, gen);
    this.emit();
  }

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

  private dropContext(): void {
    try { this.node?.disconnect(); } catch { /* gone */ }
    this.node = null;
    this.gain = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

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

export const headphoneMonitor = new HeadphoneMonitor();

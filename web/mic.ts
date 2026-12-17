/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * WEB BROWSER MICROPHONE: the microphone of this browser into the Tap, as its own flow wbs-flow-browser-mic (mono,
 * 48 kHz).
 *
 * Why: the user asked for it (XTM #83; user, 2026-12-12: "and then another called web browser microphone").
 * Why a separate file: the microphone is one job, apart from the drawing (index.ts) and the monitor (monitor.ts).
 * Used by index.ts.
 *
 * - The uplink is the same as the uplink of the shared tab (src/modules/tab-uplink.ts in the XTM shell: one WebSocket
 *   to /api/ingest/browser-mic, or POSTs when there is no WebSocket).
 * - The browser asks for the microphone only when the user pushes MIC ON (its own permission prompt, at that time).
 *   Nothing is sent before.
 * - Echo cancelling, noise suppression and automatic gain are off until their keys are in. Thus a broadcast
 *   microphone is heard as it is.
 * - This browser keeps the picks. It never keeps MIC ON: after a reload, the microphone is off.
 */

import { TabUplink } from '../../src/modules/tab-uplink';
import { DAEMON } from './browser';

/** One of the three processing keys: ECHO, NOISE, AGC. Why: index.ts and `toggle` name the keys the same way. */
export type Proc = 'echo' | 'ns' | 'agc';
/** The localStorage key of the picks. Why: the picks stay in this browser after a reload. */
const KEY = 'xtm.browser.mic';

/** The picks that this browser keeps. Why: `load` and `save` use the same shape. */
interface Saved { device: string; echo: boolean; ns: boolean; agc: boolean }
/** Reads the picks, or the defaults (all processing off). Why: the picks come back after a reload. */
const load = (): Saved => {
  try { return { device: '', echo: false, ns: false, agc: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { device: '', echo: false, ns: false, agc: false }; }
};

/**
 * The microphone, its picks and its uplink.
 *
 * Why: one microphone is open for the page. The face reads its state and calls `set`, `toggle` and `setDevice`.
 */
class BrowserMic {
  s: Saved = load();
  on = false;
  /** The reason why the microphone is not on after MIC ON (not allowed, no microphone, fault). */
  error = '';
  devices: { id: string; label: string }[] = [];
  private stream: MediaStream | null = null;
  private uplink = new TabUplink(() => DAEMON, '/api/ingest/browser-mic', 1);
  private listeners = new Set<() => void>();
  private gen = 0;

  /** Calls `cb` at each change. Why: the face draws the M470W module again. */
  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  /** Tells each listener of a change. Why: one place for each change of state. */
  private emit(): void { this.listeners.forEach((cb) => cb()); }
  /** Keeps the picks in this browser. Why: the picks stay after a reload. */
  private save(): void { try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch { /* none */ } }

  /** Gives the level of the microphone, in dBFS (−120 when off or quiet). Why: the VU of the MIC section shows it. */
  peakDb(): number { return this.on ? this.uplink.peakDb()[0] ?? -120 : -120; }
  /** Gives the VU level (300 ms average) of the microphone in dB (−120: off). Why: the VU of the face reads the average, not the peak. */
  vuDb(): number { return this.on ? this.uplink.vuDb()[0] ?? -120 : -120; }
  /** Tells if the uplink sends now. Why: the face shows this on the TAP screen. */
  get sending(): boolean { return this.uplink.sending; }

  /**
   * Gets the inputs that the browser lists. The names show only after the user allows a microphone.
   *
   * Why: the INPUT pick of the MIC section shows these inputs.
   */
  async list(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      this.devices = all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, k) => ({ id: d.deviceId, label: d.label || `MIC ${k + 1}` }));
    } catch { this.devices = []; }
  }

  /** Picks the input `id`, keeps it and opens the microphone again. Why: the INPUT pick calls it. */
  setDevice(id: string): void { this.s.device = id; this.save(); this.again(); }
  /** Turns ECHO, NOISE or AGC in or out and opens the microphone again. Why: the three keys call it. */
  toggle(p: Proc): void { this.s[p] = !this.s[p]; this.save(); this.again(); }

  /**
   * Turns the microphone on or off.
   *
   * Why: MIC ON calls it. The browser can open its permission prompt now, because a click started it. A second call
   * while the first waits cancels the first (`gen`).
   */
  async set(on: boolean): Promise<void> {
    if (!on) { this.stop(); this.emit(); return; }
    const gen = ++this.gen;
    this.error = '';
    try {
      const want = (v: boolean) => ({ ideal: v });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(this.s.device ? { deviceId: { exact: this.s.device } } : {}),
        echoCancellation: want(this.s.echo), noiseSuppression: want(this.s.ns), autoGainControl: want(this.s.agc),
        channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 },
      } });
      if (gen !== this.gen) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stop(false);
      this.stream = stream;
      this.on = true;
      // The device is unplugged, or the browser stopped the track.
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { if (this.stream === stream) { this.stop(); this.error = 'MIC GONE'; this.emit(); } });
      this.uplink.sync(stream);
      void this.list().then(() => this.emit());
    } catch (e) {
      this.on = false;
      const n = (e as DOMException)?.name;
      this.error = n === 'NotAllowedError' ? 'NOT ALLOWED' : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'NO MIC' : 'MIC FAULT';
    }
    this.emit();
  }

  /** Opens the microphone again with the new constraints when a pick changes while it is on. Why: the browser applies constraints only on open. */
  private again(): void { if (this.on) void this.set(true); else this.emit(); }

  /** Stops the uplink and the tracks. Why: MIC off, a new open and a gone device all stop the same way. */
  private stop(bump = true): void {
    if (bump) this.gen++;
    this.uplink.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.on = false;
  }
}

/** The one microphone of the page. Why: index.ts reads and drives it. */
export const browserMic = new BrowserMic();

/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * WEB BROWSER MICROPHONE (XTM #83; user, 2026-12-12: "and then another called web browser microphone"): this browser's
 * microphone into the Tap as its own flow, wbs-flow-browser-mic (mono, 48 kHz), on the same uplink the shared tab
 * takes (WebRouter tab-uplink.ts: one WebSocket to /api/ingest/browser-mic, POSTs where there is none).
 *
 * The browser asks for the microphone only when MIC ON is pressed (its own permission prompt, at that moment), and
 * nothing is sent until then. Echo cancelling, noise suppression and automatic gain are off unless their keys are in:
 * a broadcast microphone is heard as it is. The picks are kept in this browser; MIC ON never is (a reload is off).
 */

import { TabUplink } from '../../WebRouter/src/tab-uplink';
import { DAEMON } from './browser';

export type Proc = 'echo' | 'ns' | 'agc';
const KEY = 'xtm.browser.mic';

interface Saved { device: string; echo: boolean; ns: boolean; agc: boolean }
const load = (): Saved => {
  try { return { device: '', echo: false, ns: false, agc: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { device: '', echo: false, ns: false, agc: false }; }
};

class BrowserMic {
  s: Saved = load();
  on = false;
  /** why the microphone is not on although asked (denied, none) */
  error = '';
  devices: { id: string; label: string }[] = [];
  private stream: MediaStream | null = null;
  private uplink = new TabUplink(() => DAEMON, '/api/ingest/browser-mic', 1);
  private listeners = new Set<() => void>();
  private gen = 0;

  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  private emit(): void { this.listeners.forEach((cb) => cb()); }
  private save(): void { try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch { /* none */ } }

  /** the microphone's level, dBFS (−120: off or quiet) */
  peakDb(): number { return this.on ? this.uplink.peakDb()[0] ?? -120 : -120; }
  get sending(): boolean { return this.uplink.sending; }

  /** The inputs the browser lists (named once the page has been allowed a microphone). */
  async list(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      this.devices = all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, k) => ({ id: d.deviceId, label: d.label || `MIC ${k + 1}` }));
    } catch { this.devices = []; }
  }

  setDevice(id: string): void { this.s.device = id; this.save(); this.again(); }
  toggle(p: Proc): void { this.s[p] = !this.s[p]; this.save(); this.again(); }

  /** MIC ON / off (a click: the permission prompt may open now). */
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
      // the device unplugged, or the browser's own stop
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

  /** a pick changed while on: open it again with the new constraints */
  private again(): void { if (this.on) void this.set(true); else this.emit(); }

  private stop(bump = true): void {
    if (bump) this.gen++;
    this.uplink.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.on = false;
  }
}

export const browserMic = new BrowserMic();

/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * What the Ward-Beck Audio Tap says of the BROWSER rack's audio (this repo's rust/): each ingest (GET /api/ingest: the
 * shared tab and the microphone as they arrive) and the headphone monitor's listeners (GET /api/egress). Polled twice
 * a second while the rack shows; nothing while it does not.
 */

import { ShownTimer } from '../../src/modules/visible-loop';

export const DAEMON = 'http://localhost:8467';

export interface IngestStatus {
  name: string; flow: string; label: string; channels: number; rate: number; receiving: boolean;
  depth_ms: number; frames_in: number; underruns: number; dropped: number; dbfs: number[]; writing: boolean;
}
export interface EgressListener { id: number; flow: string; since_s: number; frames_sent: number; dropped: number }

class BrowserTap {
  online = false;
  ingests: Record<string, IngestStatus> = {};
  listeners: EgressListener[] = [];
  private listenersCb = new Set<() => void>();
  private timer = new ShownTimer(500, () => void this.poll());
  private busy = false;
  private shape = '';

  /** the lamps or words changed (not every poll) */
  onChange(cb: () => void): () => void { this.listenersCb.add(cb); return () => this.listenersCb.delete(cb); }
  watch(el: Element): void { this.timer.watch(el); }

  async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const get = (p: string) => fetch(`${DAEMON}${p}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
      const [i, e] = await Promise.all([get('/api/ingest'), get('/api/egress').catch(() => null)]);
      // a Tap from before 2026-12-12 has the tab's ingest alone (in its router), no list and no microphone
      const list: IngestStatus[] = i?.ingests ?? [await get('/api/ingest/browser-tab').catch(() => null)].filter(Boolean).map((t) => ({ ...t, name: 'browser-tab', dbfs: [] }));
      this.ingests = Object.fromEntries(list.map((s) => [s.name, s]));
      this.listeners = e?.listeners ?? [];
      this.online = true;
    } catch {
      this.online = false;
      this.ingests = {};
      this.listeners = [];
    } finally { this.busy = false; }
    const shape = JSON.stringify([this.online, Object.values(this.ingests).map((s) => [s.receiving, s.depth_ms, s.underruns, s.dropped, s.writing])]);
    if (shape !== this.shape) { this.shape = shape; this.listenersCb.forEach((cb) => cb()); }
  }
}

export const browserTap = new BrowserTap();

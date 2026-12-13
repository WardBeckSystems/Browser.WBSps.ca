/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * The state of the BROWSER audio in the Ward-Beck Audio Tap (this repository's rust/).
 *
 * - GET /api/ingest: each ingest (the shared tab and the microphone) as the Tap receives it.
 * - GET /api/egress: the listeners of the headphone monitor.
 *
 * The face polls the Tap two times each second while the rack shows, and not at all while it is hidden.
 *
 * Why a separate file: the poll of the Tap is one job, apart from the drawing (index.ts), the microphone (mic.ts) and
 * the monitor (monitor.ts). Used by index.ts, mic.ts and monitor.ts (`DAEMON`).
 */

import { ShownTimer } from '../../src/modules/visible-loop';
import { tapBase } from '../../src/core/tap-base';

/** The address of the Tap. Why: each file of the face calls the same Tap. */
export const DAEMON = tapBase();

/** The reply of GET /api/ingest/<name>. Why: the TAP screens and the VUs read these fields. */
export interface IngestStatus {
  name: string; flow: string; label: string; channels: number; rate: number; receiving: boolean;
  depth_ms: number; frames_in: number; underruns: number; dropped: number; dbfs: number[]; writing: boolean;
}
/** One listener in the reply of GET /api/egress. Why: the face shows the listeners of the monitor. */
export interface EgressListener { id: number; flow: string; since_s: number; frames_sent: number; dropped: number }

/**
 * The poll of the Tap and its last reply.
 *
 * Why: the face needs one shared state of the ingests and listeners. Many draws read it, but only one poll runs.
 */
class BrowserTap {
  online = false;
  ingests: Record<string, IngestStatus> = {};
  listeners: EgressListener[] = [];
  private listenersCb = new Set<() => void>();
  private timer = new ShownTimer(500, () => void this.poll());
  private busy = false;
  private shape = '';

  /** Calls `cb` when the lamps or the words change (not at each poll). Why: the face draws again only on a change. */
  onChange(cb: () => void): () => void { this.listenersCb.add(cb); return () => this.listenersCb.delete(cb); }
  /** Polls while `el` shows. Why: a hidden rack must not load the Tap ("lazy off screen"). */
  watch(el: Element): void { this.timer.watch(el); }

  /**
   * Gets the ingests and the listeners from the Tap one time.
   *
   * Why: the timer calls it each 500 ms. A Tap that does not answer sets `online` to false.
   */
  async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const get = (p: string) => fetch(`${DAEMON}${p}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
      const [i, e] = await Promise.all([get('/api/ingest'), get('/api/egress').catch(() => null)]);
      // A Tap from before 2026-12-12 has only the ingest of the tab (in its router), no list and no microphone.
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

/** The one poll of the BROWSER rack. Why: index.ts and the other files share it. */
export const browserTap = new BrowserTap();

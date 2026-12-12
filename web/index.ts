/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * The BROWSER rack, first in INPUTS (XTM #83; user, 2026-12-12: "the very first module on the inputs should be a web
 * browser reciever" · "and then another called web browser microphone and heahone monitor inputs"). This browser's
 * own audio in and out of the Tap, with nothing installed but the page.
 *
 * WBR  WEB BROWSER RECEIVER (one wide)
 *   SHARED     what is shared: the tab or window's title on yellow (a name), its origin under it, green while live
 *   the VU     the shared tab's level as the page sends it
 *   SHARE      picks a tab (the browser's own picker); lit, it reads STOP and stops the share. One share for the page:
 *              the router's CH 2 is the same tab and the same uplink (WebRouter tab-uplink.ts sharedTabUplink)
 *   TAP        the Tap's ingest of it (/api/ingest/browser-tab): lamp green while it receives, the queue in ms,
 *              U = times run dry, D = frames dropped at the live edge
 *
 * WBM  WEB BROWSER MICROPHONE + HEADPHONE MONITOR (two wide)
 *   MIC        the input (the browser's list; named once a microphone has been allowed), ECHO / NOISE / AGC (all
 *              out: the microphone as it is), its VU, MIC ON (the permission prompt opens then, and only then; nothing
 *              is sent before), the Tap's ingest of it (/api/ingest/browser-mic → wbs-flow-browser-mic)
 *   HEADPHONE  SOURCE: any flow of the Tap (default the master); OUTPUT: this computer's output (where the browser can
 *              pick one); its VU (what is heard), LEVEL, LISTEN (opens /api/egress/<flow>), MUTE
 *
 * The two flows are flows like any other: every red flow picker (the console's channels, PLACEMENT, the insert racks,
 * NDI, the meters' sources) lists them (/api/racks/flows).
 */

import { registerApiHover, type ApiTarget } from '../../src/app/api-hover';
import { shownEvery, shownFrames } from '../../src/modules/visible-loop';
import { dotName, twoLines } from '../../src/views/xtm/lib/dot-name';
import { openDotMenu, dotMenuOpenFrom, closeDotMenu, type DotChoice } from '../../src/views/xtm/lib/dot-select';
import { squareVuSvg, moveDial } from '../../src/modules/square-vu';
import { elmaKnobSvg, installKnobDefs } from '../../src/modules/insert-rack';
import { racks } from '../../src/audio/engine/racks';
import { layoutFootTitles } from '../../src/modules/foot-title';
import { sharedTabUplink } from '../../WebRouter/src/tab-uplink';
import type { BrowserTabInfo } from '../../WebRouter/src';
import { browserTap, DAEMON, type IngestStatus } from './browser';
import { browserMic, type Proc } from './mic';
import { headphoneMonitor as mon, LEVEL_MIN, LEVEL_MAX } from './monitor';

/** The page's audio engine, as far as this rack drives it (src/audio/audio-engine.ts). */
export interface BrowserAudio {
  tabStream?(): MediaStream | null;
  tabInfo?: BrowserTabInfo | null;
  connectSystemAudio(surface: 'browser', forcePrompt?: boolean): unknown;
  stopTabShare?(): void;
}

const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const COLS = 8;
/** a name on two rows of the screen */
const two = (text: string, colour: 'yellow' | 'green' | 'red'): string =>
  `<span class="bw-two">${twoLines(text, COLS).map((t) => dotName(t || ' ', COLS, '', colour)).join('')}</span>`;
/** dBFS on the VU: −18 dBFS reads 0 VU (EBU alignment) */
const VU_AT = 18;
const PROCS: [Proc, string, string][] = [
  ['echo', 'ECHO', 'echo cancelling'], ['ns', 'NOISE', 'noise suppression'], ['agc', 'AGC', 'automatic gain'],
];
const MASTER = 'wbs-flow-master-stereo';

/** The Tap's word on an ingest, as lamps and a few characters. */
function tapLine(s: IngestStatus | undefined, sent: boolean): { lamp: string; text: string; colour: 'green' | 'red'; title: string } {
  if (!browserTap.online) return { lamp: '', text: 'NO TAP', colour: 'red', title: 'The Ward-Beck Audio Tap does not answer: nothing is sent' };
  if (!s) return { lamp: ' bad', text: 'OLD TAP', colour: 'red', title: 'This Tap has no such ingest: update it' };
  const title = `${s.flow} (${s.label}, ${s.channels} ch, ${s.rate / 1000} kHz): ${s.receiving ? 'receiving' : 'nothing coming'}; queue ${s.depth_ms} ms, ran dry ${s.underruns}×, ${s.dropped} frames dropped at the live edge`;
  if (!s.receiving) return { lamp: sent ? ' bad' : '', text: sent ? 'NO RX' : 'IDLE', colour: 'red', title };
  return { lamp: ' lit', text: `${s.depth_ms}MS U${Math.min(99, s.underruns)} D${s.dropped > 999 ? 'K' : s.dropped}`, colour: 'green', title };
}

const knobAngle = (db: number) => -135 + (270 * (db - LEVEL_MIN)) / (LEVEL_MAX - LEVEL_MIN);
const levelText = (db: number) => (db <= LEVEL_MIN ? 'OFF' : `${db > 0 ? '+' : ''}${db} DB`);

export class BrowserView {
  private shape = '';
  /** the LEVEL knob held: nothing is drawn again under the pointer */
  private holding = false;
  constructor(private el: HTMLElement, private audio: BrowserAudio | null) {}

  build(): this {
    installKnobDefs();
    browserTap.watch(this.el);
    racks.watch(this.el); // the flows for SOURCE
    const again = () => this.render();
    browserTap.onChange(again);
    browserMic.onChange(again);
    mon.onChange(again);
    racks.onChange(again);
    // the shared tab is the engine's: looked at twice a second while the rack shows (a share stopped in the browser's
    // own bar, or made from the router's CH 2)
    shownEvery(this.el, 500, () => this.render());
    shownFrames(this.el, () => this.paint());
    this.el.addEventListener('click', (e) => this.click(e));
    this.el.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if ((e.key === 'Enter' || e.key === ' ') && t.matches('[role="button"]')) { e.preventDefault(); this.click(e); }
      if (t.matches('[data-bw-level]') && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
        e.preventDefault();
        mon.setLevel(mon.s.level + (/Up|Right/.test(e.key) ? 1 : -1));
        this.knob();
      }
    });
    this.el.addEventListener('wheel', (e) => {
      if (!(e.target as HTMLElement).closest('[data-bw-level]')) return;
      e.preventDefault();
      mon.setLevel(mon.s.level + (e.deltaY < 0 ? 1 : -1));
      this.knob();
    }, { passive: false });
    this.el.addEventListener('pointerdown', (e) => {
      const k = (e.target as HTMLElement).closest<HTMLElement>('[data-bw-level]');
      if (!k) return;
      e.preventDefault();
      k.setPointerCapture(e.pointerId);
      this.holding = true;
      const y0 = e.clientY, v0 = mon.s.level;
      const move = (m: PointerEvent) => { mon.setLevel(v0 + (y0 - m.clientY) / 3); this.knob(); };
      const up = () => {
        k.removeEventListener('pointermove', move); k.removeEventListener('pointerup', up); k.removeEventListener('pointercancel', up);
        this.holding = false;
        this.render();
      };
      k.addEventListener('pointermove', move);
      k.addEventListener('pointerup', up);
      k.addEventListener('pointercancel', up);
    });
    registerApiHover((el) => this.apiOf(el));
    this.render();
    return this;
  }

  private get tab(): { stream: MediaStream | null; info: BrowserTabInfo | null } {
    const stream = this.audio?.tabStream?.() ?? null;
    return { stream, info: stream ? this.audio?.tabInfo ?? null : null };
  }

  private rxHtml(): string {
    const { stream, info } = this.tab, shared = !!stream;
    const up = sharedTabUplink(() => DAEMON);
    const tap = tapLine(browserTap.ingests['browser-tab'], up.sending);
    const title = info?.title || (shared ? 'SHARED TAB' : 'NOT SHARED');
    // unshared, the name says so alone (never the same thing twice)
    const where = !shared ? ' ' : info?.origin || (info?.surface === 'window' ? 'WINDOW' : info?.surface === 'monitor' ? 'SCREEN' : 'TAB');
    const tip = shared ? `${info?.title ?? ''}${info?.origin ? ` · ${info.origin}` : ''}${info?.sampleRate ? ` · ${info.sampleRate / 1000} kHz` : ''}` : 'Nothing shared: SHARE picks a tab or window';
    return `<section class="wbs-mod bw-mod bw-rx" data-bw="rx" aria-label="WBR Web Browser Receiver" title="WBR: the browser's own audio (a shared tab or window) into the Tap as wbs-flow-browser-tab">
      <div class="wbs-mod-top"><span>WBS</span><i class="wbs-screw"></i><span>WBR</span></div>
      <div class="wbs-mod-grp" data-title="SHARED" title="${esc(tip)}">${two(title, shared ? 'yellow' : 'red')}${dotName(where, COLS, '', shared ? 'green' : 'red')}</div>
      <div class="wbs-mod-grp bw-vu" data-bw-vu="tab" title="The shared tab's level as this page sends it (−18 dBFS = 0 VU)">${squareVuSvg(undefined, 'crop')}</div>
      <div class="wbs-mod-grp"><div class="wbs-keys bw-keys1">
        <button type="button" class="wbs-key${shared ? ' active' : ''}" data-bw-share aria-pressed="${shared}" title="${esc(shared ? 'Sharing: press to stop' : 'Share a tab or window (its audio): the browser asks which')}">${shared ? 'STOP' : 'SHARE'}</button>
      </div></div>
      <div class="wbs-mod-grp" data-title="TAP"><div class="bw-row" title="${esc(tap.title)}"><i class="bw-lamp${tap.lamp}"></i>${dotName(tap.text, COLS, '', tap.colour)}</div></div>
      <div class="wbs-mod-does">BROWSER / RECEIVER</div>
    </section>`;
  }

  private micHtml(): string {
    const m = browserMic, s = m.s;
    const dev = s.device ? m.devices.find((d) => d.id === s.device)?.label ?? 'PICKED MIC' : 'DEFAULT';
    const tap = tapLine(browserTap.ingests['browser-mic'], m.sending);
    const state = m.error ? { lamp: ' bad', text: m.error, colour: 'red' as const, title: m.error } : m.on ? tap : { lamp: '', text: 'MIC OFF', colour: 'red' as const, title: 'Nothing is sent until MIC ON' };
    return `<div class="bw-col" data-bw-col="mic">
      <div class="wbs-mod-grp" data-title="MIC">
        <span class="bw-screen" data-bw-mic-dev role="button" tabindex="0" title="${esc(`${dev}: click to pick the input`)}">${two(dev, m.on ? 'green' : 'red')}</span>
      </div>
      <div class="wbs-mod-grp"><div class="wbs-keys bw-keys3">${PROCS.map(([k, l, what]) =>
        `<button type="button" class="wbs-key${s[k] ? ' active' : ''}" data-bw-proc="${k}" aria-pressed="${s[k]}" title="${esc(`${what}: ${s[k] ? 'in' : 'out (the microphone as it is)'}`)}">${l}</button>`).join('')}</div></div>
      <div class="wbs-mod-grp bw-vu" data-bw-vu="mic" title="The microphone's level as this page sends it (−18 dBFS = 0 VU)">${squareVuSvg(undefined, 'crop')}</div>
      <div class="wbs-mod-grp"><div class="wbs-keys bw-keys1">
        <button type="button" class="wbs-key${m.on ? ' active' : ''}" data-bw-mic aria-pressed="${m.on}" title="${esc(m.on ? 'The microphone is on and sent: press to stop' : 'Turn the microphone on (the browser asks for it now) and send it to the Tap as wbs-flow-browser-mic')}">MIC ON</button>
      </div></div>
      <div class="wbs-mod-grp" data-title="TAP"><div class="bw-row" title="${esc(state.title)}"><i class="bw-lamp${state.lamp}"></i>${dotName(state.text, COLS, '', state.colour)}</div></div>
    </div>`;
  }

  private hpHtml(): string {
    const s = mon.s;
    const flow = racks.flows.find((f) => f.id === s.flow);
    const src = (flow?.label || mon.hello?.label || s.flow || 'NONE').toUpperCase();
    const out = !mon.canPickOutput ? 'DEFAULT' : s.sink ? mon.outputs.find((o) => o.id === s.sink)?.label ?? 'PICKED OUT' : 'DEFAULT';
    const playing = mon.on && mon.linked && !!mon.hello?.found;
    const state = !mon.on ? { lamp: '', text: 'OFF', colour: 'red' as const, title: 'LISTEN plays the source here' }
      : !mon.linked ? { lamp: ' bad', text: 'NO TAP', colour: 'red' as const, title: 'The Tap does not answer: tried again every 2 s' }
      : !mon.hello?.found ? { lamp: ' bad', text: 'NO FLOW', colour: 'red' as const, title: `${s.flow}: not in the Tap (looked for every second)` }
      : { lamp: ' lit', text: `${mon.buf.ms}MS U${Math.min(99, mon.buf.under)}`, colour: 'green' as const,
          title: `${s.flow}: ${mon.hello.channels} ch at ${(mon.hello.rate ?? 0) / 1000} kHz; buffer ${mon.buf.ms} ms, ran dry ${mon.buf.under}×, ${mon.buf.drop} frames dropped` };
    return `<div class="bw-col" data-bw-col="hp">
      <div class="wbs-mod-grp" data-title="HEADPHONE">
        <span class="bw-screen" data-bw-src role="button" tabindex="0" title="${esc(`${s.flow}: click to pick the flow to hear`)}">${two(src, playing ? 'green' : 'red')}</span>
      </div>
      <div class="wbs-mod-grp" data-title="OUTPUT">
        <span class="bw-screen${mon.canPickOutput ? '' : ' bw-fixed'}" data-bw-out role="button" tabindex="0" title="${esc(mon.canPickOutput ? `${out}: click to pick this computer's output` : 'This browser plays on its default output only')}">${dotName(out, COLS, '', 'red')}</span>
      </div>
      <div class="wbs-mod-grp bw-vu" data-bw-vu="hp" title="What is heard, after LEVEL and MUTE (−18 dBFS = 0 VU)">${squareVuSvg(undefined, 'crop')}</div>
      <div class="wbs-mod-grp bw-level">
        <span class="bw-knob ir-knob" data-bw-level role="slider" tabindex="0" aria-label="HEADPHONE LEVEL" aria-valuemin="${LEVEL_MIN}" aria-valuemax="${LEVEL_MAX}" aria-valuenow="\u0001LV" title="LEVEL: drag up or down, the wheel, or the arrow keys" style="--rot:\u0001ROT">${elmaKnobSvg('black')}</span>
        <span class="bw-level-val" data-bw-level-val>\u0001LVDOT</span>
      </div>
      <div class="wbs-mod-grp"><div class="wbs-keys bw-keys2">
        <button type="button" class="wbs-key${mon.on ? ' active' : ''}" data-bw-listen aria-pressed="${mon.on}" title="${esc(mon.on ? 'Listening: press to stop' : `Play ${s.flow} on this computer`)}">LISTEN</button>
        <button type="button" class="wbs-key${s.mute ? ' active' : ''}" data-bw-mute aria-pressed="${s.mute}" title="${s.mute ? 'Muted: press to hear' : 'Mute the headphones (the source keeps coming)'}">MUTE</button>
      </div></div>
      <div class="wbs-mod-grp" data-title="LINK"><div class="bw-row" title="${esc(state.title)}"><i class="bw-lamp${state.lamp}"></i>${dotName(state.text, COLS, '', state.colour)}</div></div>
    </div>`;
  }

  private render(): void {
    if (this.holding || document.querySelector('.dm-menu, .dm-kbd')) return;
    // the LEVEL is not part of the shape (turning it moves the knob alone, knob())
    const html = `<div class="wbs-bay bw-bay">${this.rxHtml()}
      <section class="wbs-mod bw-mod bw-mh" data-bw="mh" data-rack-units="2" style="--rack-units:2" aria-label="WBM Web Browser Microphone and Headphone Monitor" title="WBM: this browser's microphone into the Tap (wbs-flow-browser-mic), and any flow of the Tap on this computer's headphones">
        <div class="wbs-mod-top"><span>WBS</span><i class="wbs-screw"></i><span>WBM</span></div>
        <div class="bw-cols">${this.micHtml()}${this.hpHtml()}</div>
        <div class="wbs-mod-does">WEB BROWSER MIC / HEADPHONE MONITOR</div>
      </section></div>`;
    if (html === this.shape) return;
    this.shape = html;
    const lv = mon.s.level;
    this.el.innerHTML = html.replace('\u0001LVDOT', dotName(levelText(lv), 6, '', 'red')).replace('\u0001ROT', `${knobAngle(lv).toFixed(1)}deg`).replace('\u0001LV', String(lv));
    layoutFootTitles(this.el);
  }

  /** the knob and its value, without drawing the rack again */
  private knob(): void {
    const k = this.el.querySelector<HTMLElement>('[data-bw-level]');
    if (k) { k.style.setProperty('--rot', `${knobAngle(mon.s.level).toFixed(1)}deg`); k.setAttribute('aria-valuenow', String(mon.s.level)); }
    const v = this.el.querySelector('[data-bw-level-val]');
    if (v) v.innerHTML = dotName(levelText(mon.s.level), 6, '', 'red');
  }

  /** the three needles, each frame while the rack shows */
  private paint(): void {
    const up = sharedTabUplink(() => DAEMON);
    const db: Record<string, number> = {
      tab: up.sending ? Math.max(...up.peakDb()) : -120,
      mic: browserMic.peakDb(),
      hp: mon.peakDb(),
    };
    this.el.querySelectorAll<HTMLElement>('[data-bw-vu]').forEach((v) => {
      const n = v.querySelector('.ir-vusq-needle');
      if (n) moveDial(n, (db[v.dataset.bwVu!] ?? -120) + VU_AT);
    });
  }

  private click(e: Event): void {
    const t = e.target as HTMLElement;
    if (t.closest('[data-bw-share]')) { this.share(); return; }
    if (t.closest('[data-bw-mic]')) { void browserMic.set(!browserMic.on); return; }
    const proc = t.closest<HTMLElement>('[data-bw-proc]');
    if (proc) { browserMic.toggle(proc.dataset.bwProc as Proc); return; }
    if (t.closest('[data-bw-listen]')) { mon.set(!mon.on); return; }
    if (t.closest('[data-bw-mute]')) { mon.setMute(!mon.s.mute); return; }
    const dev = t.closest<HTMLElement>('[data-bw-mic-dev]');
    if (dev) {
      e.preventDefault();
      if (dotMenuOpenFrom(dev)) { closeDotMenu(); return; }
      void browserMic.list().then(() => {
        const choices: DotChoice[] = [{ value: '', label: 'DEFAULT', title: "the browser's default microphone" },
          ...browserMic.devices.map((d) => ({ value: d.id, label: d.label.toUpperCase(), title: d.label }))];
        openDotMenu(dev, choices, browserMic.s.device, (v) => browserMic.setDevice(v), undefined, 'WEB BROWSER MIC input');
      });
      return;
    }
    const src = t.closest<HTMLElement>('[data-bw-src]');
    if (src) {
      e.preventDefault();
      if (dotMenuOpenFrom(src)) { closeDotMenu(); return; }
      const flows = racks.flows;
      const choices: DotChoice[] = flows.map((f) => ({ value: f.id, label: `${(f.label || f.id).toUpperCase()}${f.channels ? ` (${f.channels})` : ''}`, title: `${f.id} · ${f.rate / 1000} kHz` }));
      if (!flows.some((f) => f.id === MASTER)) choices.unshift({ value: MASTER, label: 'MASTER', title: MASTER });
      if (mon.s.flow && !choices.some((c) => c.value === mon.s.flow)) choices.push({ value: mon.s.flow, label: `${mon.s.flow.toUpperCase()} (NOT HEARD)` });
      openDotMenu(src, choices, mon.s.flow, (v) => mon.setFlow(v), undefined, 'HEADPHONE source');
      return;
    }
    const out = t.closest<HTMLElement>('[data-bw-out]');
    if (out && mon.canPickOutput) {
      e.preventDefault();
      if (dotMenuOpenFrom(out)) { closeDotMenu(); return; }
      void mon.listOutputs().then(() => {
        const choices: DotChoice[] = [{ value: '', label: 'DEFAULT', title: "the browser's default output" },
          ...mon.outputs.map((o) => ({ value: o.id, label: o.label.toUpperCase(), title: o.label }))];
        openDotMenu(out, choices, mon.s.sink, (v) => mon.setSink(v), undefined, 'HEADPHONE output');
      });
    }
  }

  /** SHARE: the browser's picker (a click, so it may open); lit, STOP ends the share. The router's CH 2 is the same tab. */
  private share(): void {
    const a = this.audio;
    if (!a) return;
    const up = sharedTabUplink(() => DAEMON);
    if (a.tabStream?.()) {
      a.stopTabShare?.();
      up.sync(null);
      this.shape = '';
      this.render();
      return;
    }
    void Promise.resolve(a.connectSystemAudio('browser', true)).then(() => {
      // sent at once when the Tap is there (the router's tick would send it within 1.5 s anyway)
      if (browserTap.online) up.sync(a.tabStream?.() ?? null);
      this.shape = '';
      this.render();
    });
  }

  private apiOf(el: Element): ApiTarget | null {
    if (!this.el.contains(el)) return null;
    const h = (el as HTMLElement).closest<HTMLElement>('[data-bw-share], [data-bw-mic], [data-bw-proc], [data-bw-listen], [data-bw-mute], [data-bw-src], [data-bw-level]');
    if (!h) return null;
    const rx = 'WBR Web Browser Receiver', mh = 'WBM Web Browser Microphone + Headphone Monitor';
    if (h.dataset.bwShare !== undefined) return { module: rx, does: 'The shared tab into the Tap as wbs-flow-browser-tab', control: 'SHARE', value: this.tab.stream ? 'shared' : 'not shared', method: 'LOCAL', path: '/api/ingest/browser-tab', read: '/api/ingest/browser-tab → .receiving' };
    if (h.dataset.bwMic !== undefined) return { module: mh, does: "This browser's microphone into the Tap as wbs-flow-browser-mic", control: 'MIC ON', value: String(browserMic.on), method: 'LOCAL', path: '/api/ingest/browser-mic', read: '/api/ingest/browser-mic → .receiving' };
    if (h.dataset.bwProc !== undefined) { const p = h.dataset.bwProc as Proc; return { module: mh, control: PROCS.find((x) => x[0] === p)![1], value: String(browserMic.s[p]), range: 'true | false (getUserMedia constraint)', method: 'LOCAL', path: '/api/ingest/browser-mic' }; }
    if (h.dataset.bwListen !== undefined || h.dataset.bwSrc !== undefined) return { module: mh, does: 'A flow of the Tap played on this computer', control: h.dataset.bwListen !== undefined ? 'LISTEN' : 'SOURCE', value: mon.s.flow, range: 'any MXL flow (/api/racks/flows)', method: 'GET', path: `/api/egress/${mon.s.flow}`, read: '/api/egress → .listeners' };
    if (h.dataset.bwMute !== undefined) return { module: mh, control: 'MUTE', value: String(mon.s.mute), method: 'LOCAL', path: `/api/egress/${mon.s.flow}` };
    return { module: mh, control: 'LEVEL', value: levelText(mon.s.level), range: `${LEVEL_MIN} … +${LEVEL_MAX} dB`, method: 'LOCAL', path: `/api/egress/${mon.s.flow}` };
  }
}

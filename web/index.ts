/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * The BROWSER rack, the first rack in INPUTS: the audio of this browser in and out of the Tap, with no install other
 * than the page.
 *
 * Why: the user asked for it (XTM #83; user, 2026-12-12: "the very first module on the inputs should be a web browser
 * reciever" · "and then another called web browser microphone and heahone monitor inputs"). This file draws the two
 * modules and sends the clicks. browser.ts, mic.ts and monitor.ts hold the state.
 *
 * M490W  WEB BROWSER RECEIVER (one wide)
 *   SHARED     What is shared: the title of the tab or window on yellow (a name), its origin below it, green while live.
 *   the VU     The level of the shared tab, as the page sends it: the 300 ms average (a VU, not the peak).
 *   SHARE      Picks a tab (the picker of the browser). When lit, it shows STOP and stops the share. The page has one
 *              share: the CH 2 of the router is the same tab on the same uplink (sharedTabUplink, through the shell
 *              src/modules/tab-uplink.ts).
 *   TAP        The ingest of the Tap (/api/ingest/browser-tab). The lamp is green while the Tap receives. Then the
 *              queue in ms, U = the times the queue was empty, D = the frames dropped at the live edge.
 *
 * M470W  WEB BROWSER MICROPHONE + HEADPHONE MONITOR (two wide)
 *   MIC        The input (the list of the browser; the names show after the user allows a microphone).
 *              ECHO / NOISE / AGC (all out: the microphone as it is). Its VU. MIC ON (the permission prompt opens
 *              then, and only then; nothing is sent before). The ingest of the Tap (/api/ingest/browser-mic →
 *              wbs-flow-browser-mic).
 *   HEADPHONE  SOURCE: any flow of the Tap (the default is the master). OUTPUT: the output of this computer (when the
 *              browser can pick one). Its VU (what is heard), LEVEL, LISTEN (opens /api/egress/<flow>), MUTE.
 *
 * The two flows are the same as all other flows. Each red flow picker (the channels of the console, PLACEMENT, the
 * insert racks, NDI, the sources of the meters) lists them (/api/racks/flows).
 */

import { registerApiHover, type ApiTarget } from '../../src/app/api-hover';
import { shownEvery, shownFrames } from '../../src/modules/visible-loop';
import { dotName } from '../../src/views/xtm/lib/dot-name';
import { samePhase } from '../../src/modules/rack-patch';
import { openDotMenu, dotMenuOpenFrom, closeDotMenu, type DotChoice } from '../../src/views/xtm/lib/dot-select';
import { squareVuSvg, moveDial } from '../../src/modules/square-vu';
import { elmaKnobSvg, installKnobDefs } from '../../src/modules/insert-rack';
import { knobDragT, wheelT } from '../../src/modules/knob-drag';
import { racks } from '../../src/audio/engine/racks';
import { layoutFootTitles } from '../../src/modules/foot-title';
import { sharedTabUplink, type BrowserTabInfo } from '../../src/modules/tab-uplink';
import { browserTap, DAEMON, type IngestStatus } from './browser';
import { browserMic, type Proc } from './mic';
import { headphoneMonitor as mon, LEVEL_MIN, LEVEL_MAX } from './monitor';
import { shortFlowName, screenLines } from './screen-name';

/**
 * The part of the audio engine of the page (src/audio/audio-engine.ts) that this rack uses.
 *
 * Why: the engine owns the shared tab. The rack only starts and stops the share and reads it.
 */
export interface BrowserAudio {
  tabStream?(): MediaStream | null;
  tabInfo?: BrowserTabInfo | null;
  connectSystemAudio(surface: 'browser', forcePrompt?: boolean): unknown;
  stopTabShare?(): void;
}

/** Escapes text for HTML. Why: tab titles and device names go into innerHTML. */
const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
/** The width of each dot-matrix screen, in characters. Why: all screens on the modules have the same width. */
const COLS = 7;
/** Gives a name on two rows of a dot-matrix screen, in whole words (screenLines). Why: titles and device names are long. */
const two = (text: string, colour: 'yellow' | 'green' | 'red'): string =>
  `<span class="bw-two">${screenLines(text, COLS).map((t) => dotName(t || ' ', COLS, '', colour)).join('')}</span>`;
/** The offset from dBFS to VU: −18 dBFS shows 0 VU (EBU alignment). Why: the three VUs use the same alignment. */
const VU_AT = 18;
/** The three processing keys: the key, its label and its description. Why: the keys and the API hover use the same list. */
const PROCS: [Proc, string, string][] = [
  ['echo', 'ECHO', 'echo cancelling'], ['ns', 'NOISE', 'noise suppression'], ['agc', 'AGC', 'automatic gain'],
];
/** The flow id of the master. Why: SOURCE always offers the master, also when the Tap does not list it. */
const MASTER = 'wbs-flow-master-stereo';

/**
 * Gives the TAP line of an ingest: the lamp, a short text, its colour and a tooltip.
 *
 * Why: the M490W and the MIC section show the state of their ingests in the same way.
 */
function tapLine(s: IngestStatus | undefined, sent: boolean): { lamp: string; text: string; colour: 'green' | 'red'; title: string } {
  if (!browserTap.online) return { lamp: '', text: 'NO TAP', colour: 'red', title: 'The Ward-Beck Audio Tap does not answer: nothing is sent' };
  if (!s) return { lamp: ' bad', text: 'OLD TAP', colour: 'red', title: 'This Tap has no such ingest: update it' };
  const title = `${s.flow} (${s.label}, ${s.channels} ch, ${s.rate / 1000} kHz): ${s.receiving ? 'receiving' : 'nothing coming'}; queue ${s.depth_ms} ms, ran dry ${s.underruns}×, ${s.dropped} frames dropped at the live edge`;
  if (!s.receiving) return { lamp: sent ? ' bad' : '', text: sent ? 'NO RX' : 'IDLE', colour: 'red', title };
  return { lamp: ' lit', text: `${s.depth_ms}MS U${Math.min(99, s.underruns)} D${s.dropped > 999 ? 'K' : s.dropped}`, colour: 'green', title };
}

/** Gives the angle of the LEVEL knob for `db`, −135° … +135°. Why: the knob shows the level. */
const knobAngle = (db: number) => -135 + (270 * (db - LEVEL_MIN)) / (LEVEL_MAX - LEVEL_MIN);
/** Gives the LEVEL text: OFF at LEVEL_MIN, else the signed dB. Why: the screen below the knob shows it. */
const levelText = (db: number) => (db <= LEVEL_MIN ? 'OFF' : `${db > 0 ? '+' : ''}${db} DB`);

/**
 * The view of the BROWSER rack: the M490W and M470W modules.
 *
 * Why: the XTM makes one BrowserView for the INPUTS ▸ BROWSER rack (src/app.ts) and gives it the audio engine.
 */
export class BrowserView {
  private shape = '';
  /** True while the LEVEL knob is held. Then the rack is not drawn again under the pointer. */
  private holding = false;
  constructor(private el: HTMLElement, private audio: BrowserAudio | null) {}

  /**
   * Starts the polls, the listeners and the input events, and draws the rack.
   *
   * Why: the XTM calls it one time after it makes the view.
   */
  build(): this {
    installKnobDefs();
    browserTap.watch(this.el);
    racks.watch(this.el); // The flows for SOURCE.
    const again = () => this.render();
    browserTap.onChange(again);
    browserMic.onChange(again);
    mon.onChange(again);
    racks.onChange(again);
    // The engine owns the shared tab. The view looks at it two times each second while the rack shows, because the
    // share can stop in the bar of the browser, or start from the CH 2 of the router.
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
    // A double-click (or CTRL + click, src/modules/ctrl-reset.ts) sets the HEADPHONE LEVEL back to unity (0 dB).
    this.el.addEventListener('dblclick', (e) => { if ((e.target as HTMLElement).closest('[data-bw-level]')) mon.setLevel(0); });
    // The drag law (src/modules/knob-drag.ts): up / down, 200 px for the whole LEVEL travel, fine with Shift / Ctrl /
    // a second finger; the wheel a dB a notch.
    const LEVEL = { min: LEVEL_MIN, max: LEVEL_MAX, step: 1 };
    const tOf = () => (mon.s.level - LEVEL_MIN) / (LEVEL_MAX - LEVEL_MIN);
    const toLevel = (t: number) => mon.setLevel(LEVEL_MIN + t * (LEVEL_MAX - LEVEL_MIN));
    this.el.addEventListener('wheel', (e) => {
      if (!(e.target as HTMLElement).closest('[data-bw-level]')) return;
      e.preventDefault();
      const d = wheelT(e, LEVEL);
      if (d) { toLevel(Math.max(0, Math.min(1, tOf() + d))); this.knob(); }
    }, { passive: false });
    this.el.addEventListener('pointerdown', (e) => {
      const k = (e.target as HTMLElement).closest<HTMLElement>('[data-bw-level]');
      if (!k || e.button > 0) return;
      this.holding = true;
      knobDragT(e, k, LEVEL, tOf(), (t) => { toLevel(t); this.knob(); }, () => { this.holding = false; this.render(); });
    });
    registerApiHover((el) => this.apiOf(el));
    this.render();
    return this;
  }

  /** Gives the shared stream and its info, or nulls. Why: the M490W, SHARE and the API hover read it. */
  private get tab(): { stream: MediaStream | null; info: BrowserTabInfo | null } {
    const stream = this.audio?.tabStream?.() ?? null;
    return { stream, info: stream ? this.audio?.tabInfo ?? null : null };
  }

  /** Gives the HTML of the M490W module. Why: `render` draws the rack from the state. */
  private rxHtml(): string {
    const { stream, info } = this.tab, shared = !!stream;
    const up = sharedTabUplink(() => DAEMON);
    const tap = tapLine(browserTap.ingests['browser-tab'], up.sending);
    const title = info?.title || (shared ? 'SHARED TAB' : 'NOT SHARED');
    // When nothing is shared, the name tells it, and the second row is empty (never the same information two times).
    const where = !shared ? ' ' : info?.origin || (info?.surface === 'window' ? 'WINDOW' : info?.surface === 'monitor' ? 'SCREEN' : 'TAB');
    const tip = shared ? `${info?.title ?? ''}${info?.origin ? ` · ${info.origin}` : ''}${info?.sampleRate ? ` · ${info.sampleRate / 1000} kHz` : ''}` : 'Nothing shared: SHARE picks a tab or window';
    return `<section class="wbs-mod bw-mod bw-rx" data-bw="rx" aria-label="M490W Web Browser Receiver" title="M490W: the browser's own audio (a shared tab or window) into the Tap as wbs-flow-browser-tab">
      <div class="wbs-mod-top"><span>WBS</span><i class="wbs-screw"></i><span>M490W</span></div>
      <div class="wbs-mod-grp" data-title="SHARED" title="${esc(tip)}">${two(title, shared ? 'yellow' : 'red')}${dotName(where, COLS, '', shared ? 'green' : 'red')}</div>
      <div class="wbs-mod-grp bw-vu" data-bw-vu="tab" title="The shared tab's level as this page sends it (−18 dBFS = 0 VU)">${squareVuSvg(undefined, 'crop')}</div>
      <div class="wbs-mod-grp bw-grow bw-main"><div class="wbs-keys bw-keys1">
        <button type="button" class="wbs-key${shared ? ' active' : ''}" data-bw-share aria-pressed="${shared}" title="${esc(shared ? 'Sharing: press to stop' : 'Share a tab or window (its audio): the browser asks which')}">${shared ? 'STOP' : 'SHARE'}</button>
      </div></div>
      <div class="wbs-mod-grp" data-title="TAP"><div class="bw-row" title="${esc(tap.title)}"><i class="bw-lamp${tap.lamp}"></i>${dotName(tap.text, COLS, '', tap.colour)}</div></div>
      <div class="wbs-mod-does">BROWSER / RECEIVER</div>
    </section>`;
  }

  /** Gives the HTML of the MIC section of the M470W. Why: `render` draws the rack from the state. */
  private micHtml(): string {
    const m = browserMic, s = m.s;
    const dev = s.device ? m.devices.find((d) => d.id === s.device)?.label ?? 'PICKED MIC' : 'DEFAULT';
    const tap = tapLine(browserTap.ingests['browser-mic'], m.sending);
    const state = m.error ? { lamp: ' bad', text: m.error, colour: 'red' as const, title: m.error } : m.on ? tap : { lamp: '', text: 'MIC OFF', colour: 'red' as const, title: 'Nothing is sent until MIC ON' };
    return `<div class="bw-col" data-bw-col="mic">
      <div class="wbs-mod-grp" data-title="MIC">
        <span class="bw-screen" data-bw-mic-dev role="button" tabindex="0" title="${esc(`${dev}: click to pick the input`)}">${two(dev, m.on ? 'green' : 'red')}</span>
      </div>
      <div class="wbs-mod-grp bw-grow"><div class="wbs-keys bw-keys3">${PROCS.map(([k, l, what]) =>
        `<button type="button" class="wbs-key${s[k] ? ' active' : ''}" data-bw-proc="${k}" aria-pressed="${s[k]}" title="${esc(`${what}: ${s[k] ? 'in' : 'out (the microphone as it is)'}`)}">${l}</button>`).join('')}</div></div>
      <div class="wbs-mod-grp bw-vu" data-bw-vu="mic" title="The microphone's level as this page sends it (−18 dBFS = 0 VU)">${squareVuSvg(undefined, 'crop')}</div>
      <div class="wbs-mod-grp bw-grow bw-main"><div class="wbs-keys bw-keys1">
        <button type="button" class="wbs-key${m.on ? ' active' : ''}" data-bw-mic aria-pressed="${m.on}" title="${esc(m.on ? 'The microphone is on and sent: press to stop' : 'Turn the microphone on (the browser asks for it now) and send it to the Tap as wbs-flow-browser-mic')}">MIC ON</button>
      </div></div>
      <div class="wbs-mod-grp" data-title="TAP"><div class="bw-row" title="${esc(state.title)}"><i class="bw-lamp${state.lamp}"></i>${dotName(state.text, COLS, '', state.colour)}</div></div>
    </div>`;
  }

  /** Gives the HTML of the HEADPHONE section of the M470W. Why: `render` draws the rack from the state. */
  private hpHtml(): string {
    const s = mon.s;
    const flow = racks.flows.find((f) => f.id === s.flow);
    // With no Tap there is no label: the master still has its name, not a cut id.
    const label = flow?.label || mon.hello?.label || (s.flow === MASTER ? 'MASTER' : s.flow) || 'NONE';
    const src = shortFlowName(label).toUpperCase(); // The full label is in the tooltip.
    const out = !mon.canPickOutput ? 'DEFAULT' : s.sink ? mon.outputs.find((o) => o.id === s.sink)?.label ?? 'PICKED OUT' : 'DEFAULT';
    const playing = mon.on && mon.linked && !!mon.hello?.found;
    const state = !mon.on ? { lamp: '', text: 'OFF', colour: 'red' as const, title: 'LISTEN plays the source here' }
      : !mon.linked ? { lamp: ' bad', text: 'NO TAP', colour: 'red' as const, title: 'The Tap does not answer: tried again every 2 s' }
      : !mon.hello?.found ? { lamp: ' bad', text: 'NO FLOW', colour: 'red' as const, title: `${s.flow}: not in the Tap (looked for every second)` }
      : { lamp: ' lit', text: `${mon.buf.ms}MS U${Math.min(99, mon.buf.under)}`, colour: 'green' as const,
          title: `${s.flow}: ${mon.hello.channels} ch at ${(mon.hello.rate ?? 0) / 1000} kHz; buffer ${mon.buf.ms} ms, ran dry ${mon.buf.under}×, ${mon.buf.drop} frames dropped` };
    return `<div class="bw-col" data-bw-col="hp">
      <div class="wbs-mod-grp" data-title="HEADPHONE">
        <span class="bw-screen" data-bw-src role="button" tabindex="0" title="${esc(`${label} (${s.flow}): click to pick the flow to hear`)}">${two(src, playing ? 'green' : 'red')}</span>
      </div>
      <div class="wbs-mod-grp" data-title="OUTPUT">
        <span class="bw-screen${mon.canPickOutput ? '' : ' bw-fixed'}" data-bw-out role="button" tabindex="0" title="${esc(mon.canPickOutput ? `${out}: click to pick this computer's output` : 'This browser plays on its default output only')}">${dotName(out, COLS, '', 'red')}</span>
      </div>
      <div class="wbs-mod-grp bw-vu" data-bw-vu="hp" title="What is heard, after LEVEL and MUTE (−18 dBFS = 0 VU)">${squareVuSvg(undefined, 'crop')}</div>
      <div class="wbs-mod-grp bw-level">
        <span class="bw-knob ir-knob" data-bw-level role="slider" tabindex="0" aria-label="HEADPHONE LEVEL" aria-valuemin="${LEVEL_MIN}" aria-valuemax="${LEVEL_MAX}" aria-valuenow="\u0001LV" title="LEVEL: drag up or down, the wheel, or the arrow keys" style="--rot:\u0001ROT">${elmaKnobSvg('black')}</span>
        <span class="bw-level-val" data-bw-level-val>\u0001LVDOT</span>
      </div>
      <div class="wbs-mod-grp bw-grow"><div class="wbs-keys bw-keys2">
        <button type="button" class="wbs-key${mon.on ? ' active' : ''}" data-bw-listen aria-pressed="${mon.on}" title="${esc(mon.on ? 'Listening: press to stop' : `Play ${s.flow} on this computer`)}">LISTEN</button>
        <button type="button" class="wbs-key${s.mute ? ' active' : ''}" data-bw-mute aria-pressed="${s.mute}" title="${s.mute ? 'Muted: press to hear' : 'Mute the headphones (the source keeps coming)'}">MUTE</button>
      </div></div>
      <div class="wbs-mod-grp" data-title="LINK"><div class="bw-row" title="${esc(state.title)}"><i class="bw-lamp${state.lamp}"></i>${dotName(state.text, COLS, '', state.colour)}</div></div>
    </div>`;
  }

  /**
   * Draws the rack again when its HTML changed.
   *
   * Why: each change of state calls it. It does nothing while the knob is held or a dot menu or keyboard is open,
   * so that the user does not lose the control.
   */
  private render(): void {
    if (this.holding || document.querySelector('.dm-menu, .dm-kbd')) return;
    // LEVEL is not part of the shape. A turn moves only the knob (knob()).
    const html = `<div class="wbs-bay bw-bay">${this.rxHtml()}
      <section class="wbs-mod bw-mod bw-mh" data-bw="mh" data-rack-units="2" style="--rack-units:2" aria-label="M470W Web Browser Microphone and Headphone Monitor" title="M470W: this browser's microphone into the Tap (wbs-flow-browser-mic), and any flow of the Tap on this computer's headphones">
        <div class="wbs-mod-top"><span>WBS</span><i class="wbs-screw"></i><span>M470W</span></div>
        <div class="bw-cols">${this.micHtml()}${this.hpHtml()}</div>
        <div class="wbs-mod-does">WEB BROWSER MIC / HEADPHONE MONITOR</div>
      </section></div>`;
    // (a scrolling screen's phase is not a change: samePhase, rack-patch.ts)
    if (samePhase(this.shape, html)) return;
    this.shape = html;
    const lv = mon.s.level;
    this.el.innerHTML = html.replace('\u0001LVDOT', dotName(levelText(lv), 6, '', 'red')).replace('\u0001ROT', `${knobAngle(lv).toFixed(1)}deg`).replace('\u0001LV', String(lv));
    layoutFootTitles(this.el);
  }

  /** Moves the knob and its value, without a draw of the rack. Why: a turn must not stop the drag. */
  private knob(): void {
    const k = this.el.querySelector<HTMLElement>('[data-bw-level]');
    if (k) { k.style.setProperty('--rot', `${knobAngle(mon.s.level).toFixed(1)}deg`); k.setAttribute('aria-valuenow', String(mon.s.level)); }
    const v = this.el.querySelector('[data-bw-level-val]');
    if (v) v.innerHTML = dotName(levelText(mon.s.level), 6, '', 'red');
  }

  /** Moves the three needles, at each frame while the rack shows. Why: the VUs show the levels live. */
  private paint(): void {
    const up = sharedTabUplink(() => DAEMON);
    const db: Record<string, number> = {
      tab: up.sending ? Math.max(...up.vuDb()) : -120,
      mic: browserMic.vuDb(),
      hp: mon.peakDb(),
    };
    this.el.querySelectorAll<HTMLElement>('[data-bw-vu]').forEach((v) => {
      const n = v.querySelector('.ir-vusq-needle');
      if (n) moveDial(n, (db[v.dataset.bwVu!] ?? -120) + VU_AT);
    });
  }

  /** Does the action of a click or a key push on a control. Why: one listener on the rack serves all controls. */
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

  /**
   * SHARE: opens the picker of the browser. When lit, STOP ends the share.
   *
   * Why: the browser opens its picker only from a click. The CH 2 of the router is the same tab.
   */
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
      // Send at once when the Tap is there. Without this, the tick of the router sends it within 1.5 s.
      if (browserTap.online) up.sync(a.tabStream?.() ?? null);
      this.shape = '';
      this.render();
    });
  }

  /** Gives the API target of a control, for the API hover. Why: the hover shows the path and the value of each control. */
  private apiOf(el: Element): ApiTarget | null {
    if (!this.el.contains(el)) return null;
    const h = (el as HTMLElement).closest<HTMLElement>('[data-bw-share], [data-bw-mic], [data-bw-proc], [data-bw-listen], [data-bw-mute], [data-bw-src], [data-bw-level]');
    if (!h) return null;
    const rx = 'M490W Web Browser Receiver', mh = 'M470W Web Browser Microphone + Headphone Monitor';
    if (h.dataset.bwShare !== undefined) return { module: rx, does: 'The shared tab into the Tap as wbs-flow-browser-tab', control: 'SHARE', value: this.tab.stream ? 'shared' : 'not shared', method: 'LOCAL', path: '/api/ingest/browser-tab', read: '/api/ingest/browser-tab → .receiving' };
    if (h.dataset.bwMic !== undefined) return { module: mh, does: "This browser's microphone into the Tap as wbs-flow-browser-mic", control: 'MIC ON', value: String(browserMic.on), method: 'LOCAL', path: '/api/ingest/browser-mic', read: '/api/ingest/browser-mic → .receiving' };
    if (h.dataset.bwProc !== undefined) { const p = h.dataset.bwProc as Proc; return { module: mh, control: PROCS.find((x) => x[0] === p)![1], value: String(browserMic.s[p]), range: 'true | false (getUserMedia constraint)', method: 'LOCAL', path: '/api/ingest/browser-mic' }; }
    if (h.dataset.bwListen !== undefined || h.dataset.bwSrc !== undefined) return { module: mh, does: 'A flow of the Tap played on this computer', control: h.dataset.bwListen !== undefined ? 'LISTEN' : 'SOURCE', value: mon.s.flow, range: 'any MXL flow (/api/racks/flows)', method: 'GET', path: `/api/egress/${mon.s.flow}`, read: '/api/egress → .listeners' };
    if (h.dataset.bwMute !== undefined) return { module: mh, control: 'MUTE', value: String(mon.s.mute), method: 'LOCAL', path: `/api/egress/${mon.s.flow}` };
    return { module: mh, control: 'LEVEL', value: levelText(mon.s.level), range: `${LEVEL_MIN} … +${LEVEL_MAX} dB`, method: 'LOCAL', path: `/api/egress/${mon.s.flow}` };
  }
}

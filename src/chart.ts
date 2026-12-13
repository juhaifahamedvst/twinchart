// createChart: glues the pure ChartModel (core), the Canvas painter (render) and the DOM host (platform).
// Raw series live only in private fields; nothing is put on window or in the DOM (CLAUDE.md rule 6).

import { ChartModel } from './core/state.ts';
import type {
  BarInput,
  ChartEvents,
  ChartOptions,
  ChartSnapshot,
  FeedStatus,
  Theme,
  TickInput,
  TickResult,
  Timeframe,
} from './core/types.ts';
import { drawMain, drawOverlay } from './render/canvas.ts';
import { DEFAULT_THEME } from './render/theme.ts';
import { DIRTY_ALL, DIRTY_MAIN, DIRTY_OVERLAY, WebHost } from './platform/web.ts';

export interface DebugStats {
  listeners: number;
  timers: number;
  rafs: number;
  observers: number;
  bars: number;
}

export interface Chart {
  setHistory(bars: BarInput[]): void;
  prependHistory(bars: BarInput[]): void;
  pushTick(tick: TickInput): TickResult;
  pushBar(bar: BarInput): void;
  setTimeframe(tf: Timeframe): void;
  setOptions(patch: Partial<ChartOptions>): void;
  setFeedStatus(s: FeedStatus): void;
  resize(width?: number, height?: number): void;
  on<E extends keyof ChartEvents>(e: E, cb: ChartEvents[E]): () => void;
  getState(): ChartSnapshot;
  debugStats(): DebugStats;
  destroy(): void;
}

type Subs = { [E in keyof ChartEvents]: Set<ChartEvents[E]> };

const EMPTY_STATE = new ChartModel().getState();

class TwinChart implements Chart {
  #model: ChartModel | null;
  #host: WebHost | null = null;
  #theme: Theme;
  #subs: Subs = { crosshair: new Set(), rangeChange: new Set(), timeframe: new Set() };
  #lastRange = '';
  #lastCross: number | null = null;

  constructor(container: HTMLElement, opts: ChartOptions) {
    this.#model = new ChartModel(opts);
    this.#theme = { ...DEFAULT_THEME, ...opts.theme };
    const m = this.#model;
    this.#host = new WebHost(
      container,
      {
        resize: (w, h) => m.setSize(w, h),
        pan: (dx) => this.#view(() => m.panBy(dx)),
        zoom: (x, f) => this.#view(() => m.zoomAt(x, f)),
        pinch: (cx, a, b) => this.#view(() => m.pinch(cx, a, b)),
        hover: (x, y) => {
          m.setCrosshair(x, y);
          this.#host?.requestDraw(DIRTY_OVERLAY);
        },
        leave: () => {
          m.clearCrosshair();
          this.#host?.requestDraw(DIRTY_OVERLAY);
        },
        fit: () => this.#view(() => m.fit()),
        live: () => this.#view(() => m.goLive()),
      },
      (dirty) => this.#paint(dirty),
    );
  }

  #view(fn: () => void): void {
    fn();
    this.#host?.requestDraw(DIRTY_ALL);
  }

  #paint(dirty: number): void {
    const m = this.#model;
    const h = this.#host;
    if (!m || !h || h.width === 0 || h.height === 0) return; // hidden: draw again on show (failure state 7)
    const frame = m.frame(Date.now() / 1000);
    if (dirty & DIRTY_MAIN) drawMain(h.mainCtx, frame, this.#theme, h.dpr);
    drawOverlay(h.overlayCtx, frame, this.#theme, h.dpr);
    h.placeButtons(frame.plotW, frame.plotH, frame.liveButton, frame.candles.length > 0);

    const r = m.visibleTimeRange();
    const key = r ? `${r.from}:${r.to}` : '';
    if (r && key !== this.#lastRange) for (const cb of this.#subs.rangeChange) cb(r);
    this.#lastRange = key;
    const c = m.crosshairInfo();
    const ct = c ? c.time : null;
    if (ct !== this.#lastCross) for (const cb of this.#subs.crosshair) cb(c);
    this.#lastCross = ct;
  }

  #data<R>(fn: (m: ChartModel) => R, fallback: R): R {
    const m = this.#model;
    if (!m) return fallback;
    const r = fn(m);
    this.#host?.requestDraw(DIRTY_ALL);
    return r;
  }

  setHistory(bars: BarInput[]): void {
    this.#data((m) => m.setHistory(bars), undefined);
  }
  prependHistory(bars: BarInput[]): void {
    this.#data((m) => m.prependHistory(bars), undefined);
  }
  pushTick(tick: TickInput): TickResult {
    return this.#data((m) => {
      const r = m.pushTick(tick);
      if (r !== 'invalid') m.noteArrival(Date.now() / 1000); // the F1 badge's "last tick N s ago" (D60)
      return r;
    }, 'invalid');
  }
  pushBar(bar: BarInput): void {
    this.#data((m) => m.pushBar(bar), undefined);
  }

  setTimeframe(tf: Timeframe): void {
    const m = this.#model;
    if (!m) return;
    const t0 = performance.now();
    if (!m.setTimeframe(tf)) return;
    this.#paint(DIRTY_ALL); // synchronous, so switchMs covers the whole switch
    const ms = performance.now() - t0;
    for (const cb of this.#subs.timeframe) cb(tf, ms);
  }

  setOptions(patch: Partial<ChartOptions>): void {
    const m = this.#model;
    if (!m) return;
    if (patch.theme) this.#theme = { ...this.#theme, ...patch.theme };
    const { timeframe, ...rest } = patch;
    m.setOptions(rest);
    if (timeframe !== undefined) this.setTimeframe(timeframe);
    this.#host?.requestDraw(DIRTY_ALL);
  }

  setFeedStatus(s: FeedStatus): void {
    this.#data((m) => m.setFeed(s, Date.now() / 1000), undefined);
    this.#host?.startClock(); // "N s ago" must count even when no data arrives (D64)
  }

  resize(width?: number, height?: number): void {
    this.#host?.resize(width, height);
  }

  on<E extends keyof ChartEvents>(e: E, cb: ChartEvents[E]): () => void {
    const set = this.#subs[e] as Set<ChartEvents[E]> | undefined;
    if (!this.#model || !set || typeof cb !== 'function') return () => {};
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  getState(): ChartSnapshot {
    return this.#model ? this.#model.getState() : structuredClone(EMPTY_STATE);
  }

  debugStats(): DebugStats {
    const s = this.#host?.disposer.stats() ?? { listeners: 0, timers: 0, rafs: 0, observers: 0 };
    return { ...s, bars: this.#model?.baseBars ?? 0 };
  }

  destroy(): void {
    if (!this.#model) return;
    this.#host?.destroy();
    this.#host = null;
    this.#model = null;
    for (const set of Object.values(this.#subs)) set.clear();
  }
}

export function createChart(container: HTMLElement, options: ChartOptions = {}): Chart {
  if (!container || typeof container.appendChild !== 'function') throw new TypeError('createChart: container must be an HTMLElement');
  return new TwinChart(container, options);
}

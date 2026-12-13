// ChartModel: the headless chart. Data + viewport + crosshair + feed status, and the rules that tie them:
// the view follows only at the live edge (rule 7, D15), prepends keep candles in place (rule 9), and a
// timeframe switch keeps your place (rule 8). Pure: runs in node --test; the web layer only calls it.

import { BarStore, barView, findGaps } from './bars.ts';
import { buildFrame } from './frame.ts';
import type { RenderModel } from './frame.ts';
import type { PriceRange } from './pricescale.ts';
import { TimeframeCache, isTimeframe } from './timeframe.ts';
import * as ts from './timescale.ts';
import type { Viewport } from './timescale.ts';
import type {
  BarInput,
  BarView,
  ChartOptions,
  ChartSnapshot,
  FeedStatus,
  SeriesView,
  TickInput,
  TickResult,
  Timeframe,
} from './types.ts';

const DEFAULT_AXIS_W = 64;

export class ChartModel {
  #store: BarStore;
  #cache: TimeframeCache;
  #tf: Timeframe;
  #vp: Viewport = ts.defaultViewport();
  #w = 0;
  #h = 0;
  #axisW = DEFAULT_AXIS_W;
  #range: PriceRange | null = null;
  #cross: { x: number; y: number } | null = null;
  /** What crosshairChange() last reported. */
  #crossKey = '';
  /**
   * The exact place a timeframe switch started from, so 1m → 1h → 1m comes back to the same minute, not to the start
   * of the hour (D76). Valid only while `vp` is still the current viewport object: any pan, zoom, Fit or Live replaces it.
   */
  #place: { time: number; fromRight: number; crossX: number | undefined; vp: Viewport } | null = null;
  #feed: FeedStatus = { state: 'connecting' };
  /** Set once the app calls setFeedStatus: no badge before that (D60). */
  #feedSet = false;
  #feedAt = 0;
  #lastArrival: number | null = null;
  #timeZone: string | undefined;
  #htfGhost: Timeframe | null;

  constructor(opts: ChartOptions = {}) {
    this.#store = new BarStore({ maxBars: opts.maxBars, lateWindowBuckets: opts.lateWindowBuckets });
    this.#cache = new TimeframeCache(this.#store);
    this.#tf = isTimeframe(opts.timeframe) ? opts.timeframe : 60;
    this.#timeZone = opts.timeZone;
    this.#htfGhost = opts.htfGhost === undefined ? 3600 : isTimeframe(opts.htfGhost) ? opts.htfGhost : null;
  }

  get tf(): Timeframe {
    return this.#tf;
  }
  get series(): SeriesView {
    return this.#cache.get(this.#tf);
  }
  get baseBars(): number {
    return this.#store.length;
  }
  get plotW(): number {
    return Math.max(0, this.#w - this.#axisW);
  }
  get viewport(): Viewport {
    return { ...this.#vp };
  }
  get htfGhost(): Timeframe | null {
    return this.#htfGhost;
  }

  // ---- data (each change keeps the view: follow at the live edge, else anchor by time) ----

  setHistory(bars: readonly BarInput[]): void {
    this.#keepView(() => this.#store.setHistory(bars));
    this.#place = null;
    this.#lastArrival = null; // the last tick belonged to the replaced data (a symbol switch, a resync)
  }
  prependHistory(bars: readonly BarInput[]): void {
    this.#keepView(() => this.#store.prependHistory(bars));
  }
  pushBar(bar: BarInput): void {
    this.#keepView(() => this.#store.pushBar(bar));
  }
  pushTick(tick: TickInput): TickResult {
    return this.#keepView(() => this.#store.pushTick(tick));
  }

  #keepView<R>(mutate: () => R): R {
    const pw = this.plotW;
    const before = this.series;
    const last = before.length > 0 ? before.time[before.length - 1]! : null;
    const a = ts.isLive(this.#vp) ? null : ts.captureAnchor(this.#vp, before, pw, pw);
    const r = mutate();
    const s = this.series;
    this.#moveView(a ? ts.restoreAnchor(this.#vp, s, pw, a) : ts.clampViewport(this.#vp, s.length, pw));
    // The view followed a new bar at the live edge: that is the place now.
    if (!a && (s.length === 0 || s.time[s.length - 1] !== last)) this.#place = null;
    return r;
  }

  /** A viewport change that is not the user's (data, size, axis width): the remembered place stays valid. */
  #moveView(vp: Viewport): void {
    if (this.#place?.vp === this.#vp) this.#place.vp = vp;
    this.#vp = vp;
  }

  setTimeframe(tf: Timeframe): boolean {
    if (!isTimeframe(tf) || tf === this.#tf) return false;
    const pw = this.plotW;
    const crossX = this.#cross?.x;
    const p = this.#place;
    const a =
      p && p.vp === this.#vp && p.crossX === crossX
        ? { time: p.time, x: pw - p.fromRight } // nothing moved since the last switch: the same place, to the minute
        : ts.isLive(this.#vp)
          ? null
          : ts.captureAnchor(this.#vp, this.series, pw, crossX ?? pw);
    this.#tf = tf;
    this.#range = null;
    const s = this.series;
    this.#vp = a ? ts.restoreAnchor(this.#vp, s, pw, a) : ts.clampViewport(this.#vp, s.length, pw);
    this.#place = a ? { time: a.time, fromRight: pw - a.x, crossX, vp: this.#vp } : null;
    return true;
  }

  setOptions(patch: Partial<ChartOptions>): void {
    if ('timeZone' in patch) this.#timeZone = patch.timeZone;
    if (patch.lateWindowBuckets !== undefined) this.#store.setLateWindow(patch.lateWindowBuckets);
    if ('htfGhost' in patch) this.#htfGhost = isTimeframe(patch.htfGhost) ? patch.htfGhost : null;
    if (patch.timeframe !== undefined) this.setTimeframe(patch.timeframe);
  }

  /** The adapter's connection state; `nowSec` = when it was set (for the retry countdown). */
  setFeed(s: FeedStatus, nowSec: number): void {
    this.#feed = { ...s };
    this.#feedSet = true;
    this.#feedAt = nowSec;
  }

  /** A tick reached the chart at `nowSec` (the platform's clock; the core never reads one). */
  noteArrival(nowSec: number): void {
    if (Number.isFinite(nowSec)) this.#lastArrival = nowSec;
  }

  /** The F2 ghost series: only when its timeframe is above the current one. */
  #ghostSeries(): SeriesView | null {
    const g = this.#htfGhost;
    return g !== null && g > this.#tf ? this.#cache.get(g) : null;
  }

  // ---- size + gestures (pure math in timescale.ts) ----

  setSize(w: number, h: number): void {
    // Hidden (0×0), or squeezed to less than the price axis while a panel closes: nothing can be drawn, and a 0-wide
    // plot has no anchor, so the view would drift. Keep the last real size until there is room again (D15, D82).
    if (this.plotW > 0 && this.#h > 0 && !(w > this.#axisW && h > 0)) return;
    this.#w = Number.isFinite(w) && w > 0 ? w : 0;
    this.#h = Number.isFinite(h) && h > 0 ? h : 0;
    this.#moveView(ts.clampViewport(this.#vp, this.series.length, this.plotW));
  }
  panBy(dx: number): void {
    this.#vp = ts.panBy(this.#vp, this.series.length, this.plotW, dx);
  }
  zoomAt(x: number, factor: number): void {
    this.#vp = ts.zoomAt(this.#vp, this.series.length, this.plotW, x, factor);
  }
  pinch(cx: number, prevDist: number, dist: number): void {
    this.#vp = ts.pinch(this.#vp, this.series.length, this.plotW, cx, prevDist, dist);
  }
  fit(): void {
    this.#vp = ts.fit(this.series.length, this.plotW);
    this.#range = null;
  }
  goLive(): void {
    this.#vp = ts.goLive(this.#vp, this.series.length, this.plotW);
    this.#range = null;
  }
  setCrosshair(x: number, y: number): void {
    this.#cross = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  clearCrosshair(): void {
    this.#cross = null;
  }

  // ---- output ----

  frame(nowSec: number): RenderModel {
    const input = {
      series: this.series,
      vp: this.#vp,
      width: this.#w,
      height: this.#h,
      axisW: this.#axisW,
      prevRange: this.#range,
      crosshair: this.#cross,
      timeZone: this.#timeZone,
      feed: this.#feedSet ? this.#feed : null,
      feedAt: this.#feedAt,
      lastArrival: this.#lastArrival,
      counters: this.#store.counters,
      ghost: this.#ghostSeries(),
      nowSec,
    };
    let out = buildFrame(input);
    if (out.axisW !== this.#axisW) {
      // The price labels need a different axis width: lay out once more with it (D21 hysteresis keeps this rare).
      this.#axisW = out.axisW;
      this.#moveView(ts.clampViewport(this.#vp, input.series.length, this.plotW));
      out = buildFrame({ ...input, vp: this.#vp, axisW: this.#axisW });
    }
    this.#range = out.range;
    return out.model;
  }

  /** The bar under the crosshair, for the crosshair event. */
  crosshairInfo(): { time: number; bar?: BarView } | null {
    const s = this.series;
    const n = s.length;
    const c = this.#cross;
    if (!c || n === 0 || c.x < 0 || c.x > this.plotW) return null;
    const i = Math.min(n - 1, Math.max(0, Math.round(ts.xToIndex(this.#vp, n, this.plotW, c.x))));
    const bar = barView(s, i);
    return bar ? { time: bar.time, bar } : null;
  }

  /**
   * crosshairInfo() when it differs from the last call, else undefined. The bar's values count, not only its time: a
   * mouse resting on the forming candle must see every tick (D86).
   */
  crosshairChange(): { time: number; bar?: BarView } | null | undefined {
    const c = this.crosshairInfo();
    const key = c ? JSON.stringify(c) : '';
    if (key === this.#crossKey) return undefined;
    this.#crossKey = key;
    return c;
  }

  visibleTimeRange(): { from: number; to: number } | null {
    const s = this.series;
    const vr = ts.visibleRange(this.#vp, s.length, this.plotW);
    return vr ? { from: s.time[vr.from]!, to: s.time[vr.to]! } : null;
  }

  getState(): ChartSnapshot {
    const s = this.series;
    const vr = ts.visibleRange(this.#vp, s.length, this.plotW);
    let ohlc: ChartSnapshot['ohlc'] = null;
    let gaps: ChartSnapshot['gaps'] = [];
    if (vr) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let i = vr.from; i <= vr.to; i++) {
        if (s.high[i]! > hi) hi = s.high[i]!;
        if (s.low[i]! < lo) lo = s.low[i]!;
      }
      ohlc = { open: s.open[vr.from]!, high: hi, low: lo, close: s.close[vr.to]! };
      gaps = findGaps(s, vr.from, vr.to).map((i) => ({ from: s.time[i]!, to: s.time[i + 1]! }));
    }
    return {
      tf: this.#tf,
      bars: s.length,
      visible: vr ? { from: s.time[vr.from]!, to: s.time[vr.to]!, bars: vr.to - vr.from + 1 } : null,
      ohlc,
      gaps,
      priceRange: this.#range ? { ...this.#range } : null,
      barSpacing: this.#vp.barSpacing,
      atLiveEdge: ts.isLive(this.#vp),
      feed: { ...this.#feed },
      counters: this.#store.counters,
    };
  }
}

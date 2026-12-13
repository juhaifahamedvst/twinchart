// buildFrame: chart state → RenderModel, plain data for any painter (Canvas 2D today, Flutter later).
// Only the visible slice of bars becomes render data (data hygiene).

import { barView, findGaps, provenanceOf } from './bars.ts';
import { axisWidth, fitRange, formatPrice, niceTicks, nextRange, priceToY } from './pricescale.ts';
import type { PriceRange } from './pricescale.ts';
import { indexToX, isLive, visibleRange, xToIndex } from './timescale.ts';
import type { Viewport } from './timescale.ts';
import type { FeedStatus, Provenance, SeriesView } from './types.ts';

export const TIME_AXIS_H = 24;
const LABEL_MIN_PX = 80;
const GRID_MIN_PX = 40;

export interface CandleView {
  x: number;
  /** Wick top (high) and bottom (low) Y. */
  wTop: number;
  wBottom: number;
  oY: number;
  cY: number;
  /** Body width in CSS px. */
  w: number;
  up: boolean;
  provenance: Provenance;
}

export interface GhostView {
  x1: number;
  x2: number;
  oY: number;
  hY: number;
  lY: number;
  cY: number;
  up: boolean;
}

export interface RenderModel {
  width: number;
  height: number;
  plotW: number;
  plotH: number;
  candles: CandleView[];
  gaps: { x: number }[];
  ghost: GhostView[];
  grid: { y: number; label: string }[];
  timeLabels: { x: number; label: string }[];
  lastPrice: { y: number; label: string; up: boolean } | null;
  crosshair: { x: number; y: number; time: number; priceLabel: string; timeLabel: string } | null;
  /** The OHLC readout for the top legend (D22): the crosshair bar, else the last bar. */
  legend: { text: string; up: boolean } | null;
  badge: { text: string; tone: 'ok' | 'warn' | 'bad' } | null;
  empty: string | null;
  liveButton: boolean;
}

export interface FrameInput {
  series: SeriesView;
  vp: Viewport;
  width: number;
  height: number;
  axisW: number;
  prevRange: PriceRange | null;
  /** Raw pointer position in CSS px, or null. */
  crosshair: { x: number; y: number } | null;
  timeZone: string | undefined;
  feed: FeedStatus;
  nowSec: number;
}

export interface FrameOutput {
  model: RenderModel;
  range: PriceRange | null;
  axisW: number;
}

/** Decimals for prices shown in the legend and last-price label. */
export function priceDecimals(p: number): number {
  const a = Math.abs(p);
  if (a >= 100) return 2;
  if (a >= 1) return 5;
  return 6;
}

// ---- time labels (Intl is ECMA-402, not DOM; bucketing stays UTC, labels use the zone, D14) ----

const fmtCache = new Map<string, { hm: Intl.DateTimeFormat; day: Intl.DateTimeFormat }>();

function formatters(timeZone: string | undefined): { hm: Intl.DateTimeFormat; day: Intl.DateTimeFormat } {
  const key = timeZone ?? '';
  let f = fmtCache.get(key);
  if (!f) {
    let tz = timeZone;
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    } catch {
      tz = undefined; // an invalid zone falls back to the runtime zone
    }
    f = {
      hm: new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
      day: new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' }),
    };
    fmtCache.set(key, f);
  }
  return f;
}

export function formatTime(t: number, timeZone: string | undefined): string {
  const f = formatters(timeZone);
  const d = new Date(t * 1000);
  return `${f.day.format(d)} ${f.hm.format(d)}`;
}

const LABEL_STEPS = [60, 300, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800, 604800];

function labelStep(tf: number, barSpacing: number): number {
  for (const s of LABEL_STEPS) if (s >= tf && (s / tf) * barSpacing >= LABEL_MIN_PX) return s;
  return LABEL_STEPS[LABEL_STEPS.length - 1]!;
}

// ---- the frame ----

function emptyModel(width: number, height: number, plotW: number, plotH: number, empty: string | null): RenderModel {
  return {
    width,
    height,
    plotW,
    plotH,
    candles: [],
    gaps: [],
    ghost: [],
    grid: [],
    timeLabels: [],
    lastPrice: null,
    crosshair: null,
    legend: null,
    badge: null,
    empty,
    liveButton: false,
  };
}

export function buildFrame(inp: FrameInput): FrameOutput {
  const { series: s, vp, width, height, timeZone } = inp;
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const plotW = Math.max(0, w - inp.axisW);
  const plotH = Math.max(0, h - TIME_AXIS_H);
  const n = s.length;
  if (plotW === 0 || plotH === 0) return { model: emptyModel(w, h, plotW, plotH, null), range: inp.prevRange, axisW: inp.axisW };
  const vr = visibleRange(vp, n, plotW);
  if (n === 0 || !vr) {
    return { model: emptyModel(w, h, plotW, plotH, n === 0 ? 'No data yet' : null), range: null, axisW: inp.axisW };
  }
  const range = nextRange(inp.prevRange, fitRange(s, vr.from, vr.to));
  if (!range) return { model: emptyModel(w, h, plotW, plotH, 'No data yet'), range: null, axisW: inp.axisW };

  const Y = (p: number): number => priceToY(range, plotH, p);
  const X = (i: number): number => indexToX(vp, n, plotW, i);

  // Grid + price labels.
  const ticks = niceTicks(range.min, range.max, Math.max(2, Math.floor(plotH / GRID_MIN_PX)));
  const grid = ticks.values.map((v) => ({ y: Y(v), label: formatPrice(v, ticks.decimals) }));
  const lastClose = s.close[n - 1]!;
  const dec = priceDecimals(lastClose);
  const axisW = axisWidth(inp.axisW, [...grid.map((g) => g.label), formatPrice(lastClose, dec)]);

  // Candles: the visible slice only.
  const sp = vp.barSpacing;
  const bodyW = sp < 3 ? 1 : Math.max(1, Math.floor(sp * 0.7));
  const candles: CandleView[] = [];
  for (let i = vr.from; i <= vr.to; i++) {
    const o = s.open[i]!;
    const c = s.close[i]!;
    candles.push({
      x: X(i),
      wTop: Y(s.high[i]!),
      wBottom: Y(s.low[i]!),
      oY: Y(o),
      cY: Y(c),
      w: bodyW,
      up: c >= o,
      provenance: provenanceOf(s.flags[i]!),
    });
  }

  // Gaps sit between two bars (F1, D5).
  const gaps = findGaps(s, Math.max(0, vr.from - 1), vr.to).map((i) => ({ x: (X(i) + X(i + 1)) / 2 }));

  // Time labels.
  const step = labelStep(s.tf, sp);
  const f = formatters(timeZone);
  const timeLabels: { x: number; label: string }[] = [];
  let prevDay = '';
  for (let i = vr.from; i <= vr.to; i++) {
    const t = s.time[i]!;
    const prev = i > 0 ? s.time[i - 1]! : -Infinity;
    if (Math.floor(t / step) === Math.floor(prev / step)) continue;
    const d = new Date(t * 1000);
    const day = f.day.format(d);
    const label = step >= 86400 || (prevDay !== '' && day !== prevDay) ? day : f.hm.format(d);
    prevDay = day;
    timeLabels.push({ x: X(i), label });
  }

  // Last price line.
  const lastPrice = { y: Y(lastClose), label: formatPrice(lastClose, dec), up: lastClose >= s.open[n - 1]! };

  // Crosshair (snapped to a bar) + legend.
  let crosshair: RenderModel['crosshair'] = null;
  let legendIdx = n - 1;
  const ch = inp.crosshair;
  if (ch && ch.x >= 0 && ch.x <= plotW && ch.y >= 0 && ch.y <= plotH) {
    const i = Math.min(n - 1, Math.max(0, Math.round(xToIndex(vp, n, plotW, ch.x))));
    const t = s.time[i]!;
    const p = range.max - (ch.y / plotH) * (range.max - range.min);
    crosshair = { x: X(i), y: ch.y, time: t, priceLabel: formatPrice(p, dec), timeLabel: formatTime(t, timeZone) };
    legendIdx = i;
  }
  const b = barView(s, legendIdx)!;
  const vol = b.volume === null ? 'n/a' : String(b.volume);
  const legend = {
    text:
      `${formatTime(b.time, timeZone)}  O ${formatPrice(b.open, dec)}  H ${formatPrice(b.high, dec)}  ` +
      `L ${formatPrice(b.low, dec)}  C ${formatPrice(b.close, dec)}  V ${vol}  · ${b.provenance}`,
    up: b.close >= b.open,
  };

  return {
    model: {
      width: w,
      height: h,
      plotW,
      plotH,
      candles,
      gaps,
      ghost: [],
      grid,
      timeLabels,
      lastPrice,
      crosshair,
      legend,
      badge: null,
      empty: null,
      liveButton: !isLive(vp),
    },
    range,
    axisW,
  };
}

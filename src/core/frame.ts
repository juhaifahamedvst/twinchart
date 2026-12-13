// buildFrame: chart state → RenderModel, plain data for any painter (Canvas 2D today, Flutter later).
// Only the visible slice of bars becomes render data (data hygiene).

import { barView, bucketOf, findGaps, lowerBound, provenanceOf } from './bars.ts';
import { axisWidth, fitRange, formatPrice, niceTicks, nextRange, priceToY } from './pricescale.ts';
import type { PriceRange } from './pricescale.ts';
import { indexToX, isLive, visibleRange, xToIndex } from './timescale.ts';
import type { Viewport } from './timescale.ts';
import type { Counters, FeedStatus, Provenance, SeriesView } from './types.ts';

export const TIME_AXIS_H = 24;
const LABEL_MIN_PX = 80;
/** Two time labels are never closer than this: the widest one ("30 Sept") is ~50 px. */
const LABEL_GAP_PX = 56;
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
  /** The bucket hasn't ended yet: x2 reaches to where its last bar will be (F2, D63). */
  forming: boolean;
}

export interface Badge {
  text: string;
  tone: 'ok' | 'warn' | 'bad';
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
  /** F2: the higher-timeframe bar holding the legend bar. */
  ghostLegend: { text: string; up: boolean } | null;
  /** F1: the feed status (null until the app calls setFeedStatus). */
  badge: Badge | null;
  /** F1: the non-zero merge counters, e.g. "dup 1 · quarantined 2"; null when all are 0. */
  counters: string | null;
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
  /** null = the app never set a feed status (no badge). */
  feed: FeedStatus | null;
  /** When the feed status was set (UTC seconds), for the retry countdown. */
  feedAt: number;
  /** When the chart last received a tick (UTC seconds), or null. */
  lastArrival: number | null;
  counters: Counters;
  /** The higher-timeframe series for the F2 ghost, or null (off). */
  ghost: SeriesView | null;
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

/** Visible bars that start a new `step` bucket (it works across gaps, D47). */
function bucketStarts(s: SeriesView, vr: { from: number; to: number }, step: number): number[] {
  const out: number[] = [];
  for (let i = vr.from; i <= vr.to; i++) {
    const prev = i > 0 ? s.time[i - 1]! : -Infinity;
    if (Math.floor(s.time[i]! / step) !== Math.floor(prev / step)) out.push(i);
  }
  return out;
}

/**
 * The label step and the bars that carry a label. `s / tf` bars per step is only true without holes: a stock has no
 * bars at night, so its day labels come closer. Then take the next step, and skip a single label that a hole pushed
 * onto its neighbour (D73).
 */
function labelBars(s: SeriesView, vr: { from: number; to: number }, sp: number): { step: number; idx: number[] } {
  const last = LABEL_STEPS.length - 1;
  let k = LABEL_STEPS.findIndex((x) => x >= s.tf && (x / s.tf) * sp >= LABEL_MIN_PX);
  if (k < 0) k = last;
  let idx = bucketStarts(s, vr, LABEL_STEPS[k]!);
  while (k < last && idx.length > 1 && (idx[idx.length - 1]! - idx[0]!) * sp < LABEL_GAP_PX * (idx.length - 1)) {
    idx = bucketStarts(s, vr, LABEL_STEPS[++k]!);
  }
  let prev = -Infinity;
  idx = idx.filter((i) => {
    if ((i - prev) * sp < LABEL_GAP_PX) return false;
    prev = i;
    return true;
  });
  return { step: LABEL_STEPS[k]!, idx };
}

// ---- F1: badge, counters, provenance words (pure: every time comes in as a number) ----

const LIVE_FRESH_S = 5;
/** A live feed with no trade for longer than this is "connected · no trades" (D27, D61). */
const QUIET_S = 60;

function finite(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

function duration(s: number): string {
  if (s < 60) return `${Math.floor(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h`;
}

/**
 * The F1 status badge (D60). The last tick time is the newest of the adapter's `lastTickAt` and the chart's own
 * arrival time: the adapter reports status only on state changes, so its `lastTickAt` goes stale.
 */
export function badgeFor(feed: FeedStatus | null, feedAtSec: number, lastArrivalSec: number | null, nowSec: number): Badge | null {
  if (!feed) return null;
  const a = finite(feed.lastTickAt);
  const b = finite(lastArrivalSec);
  const last = a === null ? b : b === null ? a : Math.max(a, b);
  const ago = last === null ? null : Math.max(0, nowSec - last);
  const since = Math.max(0, nowSec - (finite(feedAtSec) ?? nowSec));
  const r = finite(feed.retryInS);
  const retry = r === null ? 0 : Math.max(0, Math.ceil(r - since));
  switch (feed.state) {
    case 'live':
      if (ago === null) {
        return since <= QUIET_S
          ? { text: 'live · waiting for the first tick', tone: 'ok' }
          : { text: `connected · no trades for ${duration(since)} (market may be closed)`, tone: 'warn' };
      }
      if (ago < LIVE_FRESH_S) return { text: 'live', tone: 'ok' };
      if (ago <= QUIET_S) return { text: `live · last tick ${duration(ago)} ago`, tone: 'ok' };
      return { text: `connected · no trades for ${duration(ago)} (market may be closed)`, tone: 'warn' };
    case 'connecting':
      return { text: 'connecting…', tone: 'warn' };
    case 'reconnecting':
      return {
        text: `reconnecting${ago === null ? '' : ` · last tick ${duration(ago)} ago`}${retry > 0 ? ` · retry in ${retry} s` : ''}`,
        tone: 'warn',
      };
    case 'offline':
      return { text: retry > 0 ? `offline · retrying in ${retry} s` : 'offline', tone: 'bad' };
    default:
      return null;
  }
}

/** The F1 counters pill: only the non-zero counters (quarantined = late-dropped, D16). */
export function countersText(c: Counters): string | null {
  const parts: string[] = [];
  if (c.duplicates > 0) parts.push(`dup ${c.duplicates}`);
  if (c.lateFixed > 0) parts.push(`late-fixed ${c.lateFixed}`);
  if (c.lateDropped > 0) parts.push(`quarantined ${c.lateDropped}`);
  if (c.invalid > 0) parts.push(`invalid ${c.invalid}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

const PROVENANCE_TEXT: Record<Provenance, string> = {
  history: 'history',
  live: 'live ticks',
  'late-fixed': 'fixed by a late tick',
  open: 'forming',
};

const TF_NAME: Record<number, string> = { 60: '1m', 300: '5m', 900: '15m', 3600: '1h' };

// ---- F2: the higher-timeframe ghost (D63) ----

/**
 * Ghost bars overlapping the visible slice. Each spans the candles of its bucket on the index axis; the forming one
 * (the last bucket, not over yet by the clock) reaches to where its last bar will be.
 */
function ghostBars(
  s: SeriesView,
  g: SeriesView,
  vr: { from: number; to: number },
  X: (i: number) => number,
  Y: (p: number) => number,
  nowSec: number,
  sp: number,
): GhostView[] {
  const G = g.tf;
  const n = s.length;
  const out: GhostView[] = [];
  if (G <= s.tf || g.length === 0 || n === 0) return out;
  const tTo = s.time[vr.to]!;
  for (let k = lowerBound(g.time, g.length, bucketOf(s.time[vr.from]!, G)); k < g.length && g.time[k]! <= tTo; k++) {
    const gt = g.time[k]!;
    const i1 = lowerBound(s.time, n, gt);
    const i2 = lowerBound(s.time, n, gt + G) - 1;
    if (i2 < i1) continue;
    const forming = k === g.length - 1 && gt + G > nowSec;
    const end = forming && i2 === n - 1 ? n - 1 + Math.max(0, (gt + G - s.tf - s.time[n - 1]!) / s.tf) : i2;
    const o = g.open[k]!;
    const c = g.close[k]!;
    out.push({ x1: X(i1) - sp / 2, x2: X(end) + sp / 2, oY: Y(o), hY: Y(g.high[k]!), lY: Y(g.low[k]!), cY: Y(c), up: c >= o, forming });
  }
  return out;
}

function ghostLegendFor(s: SeriesView, g: SeriesView | null, i: number, nowSec: number, dec: number): RenderModel['ghostLegend'] {
  if (!g || g.tf <= s.tf || g.length === 0) return null;
  const G = g.tf;
  const gt = bucketOf(s.time[i]!, G);
  const k = lowerBound(g.time, g.length, gt);
  if (k >= g.length || g.time[k] !== gt) return null;
  const o = g.open[k]!;
  const c = g.close[k]!;
  const forming = k === g.length - 1 && gt + G > nowSec;
  return {
    text:
      `${TF_NAME[G] ?? `${G / 60}m`}  O ${formatPrice(o, dec)}  H ${formatPrice(g.high[k]!, dec)}  ` +
      `L ${formatPrice(g.low[k]!, dec)}  C ${formatPrice(c, dec)}  · ${forming ? 'forming' : 'closed'}`,
    up: c >= o,
  };
}

// ---- the frame ----

interface Status {
  badge: Badge | null;
  counters: string | null;
}

function emptyModel(width: number, height: number, plotW: number, plotH: number, empty: string | null, st: Status): RenderModel {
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
    ghostLegend: null,
    badge: st.badge,
    counters: st.counters,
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
  const st: Status = { badge: badgeFor(inp.feed, inp.feedAt, inp.lastArrival, inp.nowSec), counters: countersText(inp.counters) };
  if (plotW === 0 || plotH === 0) return { model: emptyModel(w, h, plotW, plotH, null, st), range: inp.prevRange, axisW: inp.axisW };
  const vr = visibleRange(vp, n, plotW);
  if (n === 0 || !vr) {
    return { model: emptyModel(w, h, plotW, plotH, n === 0 ? 'No data yet' : null, st), range: null, axisW: inp.axisW };
  }
  const range = nextRange(inp.prevRange, fitRange(s, vr.from, vr.to));
  if (!range) return { model: emptyModel(w, h, plotW, plotH, 'No data yet', st), range: null, axisW: inp.axisW };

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

  // F2 ghost: behind the candles, never part of the autoscale (rule 10, D20).
  const ghost = inp.ghost ? ghostBars(s, inp.ghost, vr, X, Y, inp.nowSec, sp) : [];

  // Time labels.
  const { step, idx } = labelBars(s, vr, sp);
  const f = formatters(timeZone);
  const timeLabels: { x: number; label: string }[] = [];
  let prevDay = '';
  for (const i of idx) {
    const d = new Date(s.time[i]! * 1000);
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
      `L ${formatPrice(b.low, dec)}  C ${formatPrice(b.close, dec)}  V ${vol}  · ${PROVENANCE_TEXT[b.provenance]}`,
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
      ghost,
      grid,
      timeLabels,
      lastPrice,
      crosshair,
      legend,
      ghostLegend: ghostLegendFor(s, inp.ghost, legendIdx, inp.nowSec, dec),
      badge: st.badge,
      counters: st.counters,
      empty: null,
      liveButton: !isLive(vp),
    },
    range,
    axisW,
  };
}

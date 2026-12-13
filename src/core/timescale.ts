// The x axis: a logical index axis (D5) and the pure gesture math (contracts §3b, D23).
// rightOffset counts bars from the LAST bar to the right edge of the plot, so prepending older bars
// leaves the screen untouched by construction (rule 9).

import { bucketOf, lowerBound } from './bars.ts';
import type { SeriesView } from './types.ts';

export interface Viewport {
  /** Pixels per bar. */
  barSpacing: number;
  /** Bars between the last bar and the right edge (negative = the last bar is off-screen to the right). */
  rightOffset: number;
}

export const MIN_SPACING = 2; // D12
export const MAX_SPACING = 50;
export const DEFAULT_SPACING = 8;
export const LIVE_OFFSET = 5;
/** Bars that must stay on screen at either end. */
const KEEP_BARS = 2;

export function defaultViewport(): Viewport {
  return { barSpacing: DEFAULT_SPACING, rightOffset: LIVE_OFFSET };
}

/** Center x (CSS px) of bar i. */
export function indexToX(vp: Viewport, n: number, plotW: number, i: number): number {
  const s = vp.barSpacing;
  return plotW - (n - 1 + vp.rightOffset - i) * s - s / 2;
}

/** Fractional bar index at x (inverse of indexToX). */
export function xToIndex(vp: Viewport, n: number, plotW: number, x: number): number {
  const s = vp.barSpacing;
  return n - 1 + vp.rightOffset - (plotW - x - s / 2) / s;
}

/** Inclusive index range of bars at least partly on screen, or null. */
export function visibleRange(vp: Viewport, n: number, plotW: number): { from: number; to: number } | null {
  if (n === 0 || !(plotW > 0)) return null;
  const from = Math.max(0, Math.floor(xToIndex(vp, n, plotW, 0)));
  const to = Math.min(n - 1, Math.ceil(xToIndex(vp, n, plotW, plotW)));
  return from <= to ? { from, to } : null;
}

export function clampViewport(vp: Viewport, n: number, plotW: number): Viewport {
  const s = Math.min(MAX_SPACING, Math.max(MIN_SPACING, Number.isFinite(vp.barSpacing) ? vp.barSpacing : DEFAULT_SPACING));
  let r = Number.isFinite(vp.rightOffset) ? vp.rightOffset : LIVE_OFFSET;
  const screenBars = plotW > 0 ? plotW / s : 0;
  const maxR = Math.max(LIVE_OFFSET, screenBars - KEEP_BARS); // the last bar stays ≥ 2 bars from the left edge
  const minR = Math.min(0, KEEP_BARS - n); // the first bar stays ≥ 2 bars from the right edge
  r = Math.min(maxR, Math.max(minR, r));
  return { barSpacing: s, rightOffset: r };
}

/** At the live edge = the last bar is on screen; new bars then move the view (rule 7). */
export function isLive(vp: Viewport): boolean {
  return vp.rightOffset > -0.5;
}

/** The content follows the finger: dx > 0 (drag right) reveals older bars. */
export function panBy(vp: Viewport, n: number, plotW: number, dxPx: number): Viewport {
  return clampViewport({ barSpacing: vp.barSpacing, rightOffset: vp.rightOffset - dxPx / vp.barSpacing }, n, plotW);
}

/** Zoom by `factor` (> 1 = in) keeping the bar under anchorX exactly under anchorX. */
export function zoomAt(vp: Viewport, n: number, plotW: number, anchorX: number, factor: number): Viewport {
  if (!(factor > 0) || !Number.isFinite(factor)) return vp;
  const idx = xToIndex(vp, n, plotW, anchorX);
  const s = Math.min(MAX_SPACING, Math.max(MIN_SPACING, vp.barSpacing * factor));
  // Solve x(idx) = anchorX with the new spacing.
  const rightOffset = idx + (plotW - anchorX - s / 2) / s - (n - 1);
  return clampViewport({ barSpacing: s, rightOffset }, n, plotW);
}

/** Pinch: factor = distance ratio, so in and out are symmetric (D19). */
export function pinch(vp: Viewport, n: number, plotW: number, centerX: number, prevDist: number, dist: number): Viewport {
  if (!(prevDist > 0) || !(dist > 0)) return vp;
  return zoomAt(vp, n, plotW, centerX, dist / prevDist);
}

/** Show all bars, as far as the minimum spacing allows. */
export function fit(n: number, plotW: number): Viewport {
  const s = n > 0 && plotW > 0 ? plotW / (n + LIVE_OFFSET) : DEFAULT_SPACING;
  return clampViewport({ barSpacing: Math.min(DEFAULT_SPACING * 2, s), rightOffset: LIVE_OFFSET }, n, plotW);
}

export function goLive(vp: Viewport, n: number, plotW: number): Viewport {
  return clampViewport({ barSpacing: vp.barSpacing, rightOffset: LIVE_OFFSET }, n, plotW);
}

/** A time pinned to an x position, kept across data changes and timeframe switches (D15, rule 8). */
export interface Anchor {
  time: number;
  x: number;
}

export function captureAnchor(vp: Viewport, series: SeriesView, plotW: number, x: number): Anchor | null {
  const n = series.length;
  if (n === 0 || !(plotW > 0)) return null;
  const i = Math.min(n - 1, Math.max(0, Math.round(xToIndex(vp, n, plotW, x))));
  return { time: series.time[i]!, x: indexToX(vp, n, plotW, i) };
}

/** Solve rightOffset so the bar holding anchor.time (in this series' timeframe) sits at anchor.x. */
export function restoreAnchor(vp: Viewport, series: SeriesView, plotW: number, a: Anchor): Viewport {
  const n = series.length;
  if (n === 0) return vp;
  const t = bucketOf(a.time, series.tf);
  const i = Math.min(n - 1, lowerBound(series.time, n, t));
  const s = vp.barSpacing;
  const rightOffset = i + (plotW - a.x - s / 2) / s - (n - 1);
  return clampViewport({ barSpacing: s, rightOffset }, n, plotW);
}

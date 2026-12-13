// The y axis (contracts §3 rule 10): autoscale on the visible candles only, lazy shrink, the D34
// empty/flat guard, nice ticks and a stable axis width (D21).

import type { SeriesView } from './types.ts';

export interface PriceRange {
  min: number;
  max: number;
}

const PAD = 0.08;
const FLAT_PAD = 0.005; // D34: ±0.5% of the price
const KEEP_IF_COVERS = 0.7;
export const AXIS_CHAR_PX = 7;
const AXIS_PAD_PX = 16;

/** Min low / max high of bars from..to (inclusive), padded. null when there is nothing to fit (D34). */
export function fitRange(series: SeriesView, from: number, to: number): PriceRange | null {
  const a = Math.max(0, from);
  const b = Math.min(series.length - 1, to);
  if (b < a) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = a; i <= b; i++) {
    if (series.low[i]! < lo) lo = series.low[i]!;
    if (series.high[i]! > hi) hi = series.high[i]!;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (hi === lo) {
    const p = Math.abs(lo) * FLAT_PAD;
    return p > 0 ? { min: lo - p, max: hi + p } : { min: lo - 1, max: hi + 1 };
  }
  const pad = (hi - lo) * PAD;
  return { min: lo - pad, max: hi + pad };
}

/** Expand at once; shrink only when the fit covers less than 70% of the current range (no jitter). */
export function nextRange(prev: PriceRange | null, fit: PriceRange | null): PriceRange | null {
  if (!fit) return null;
  if (!prev) return fit;
  const inside = fit.min >= prev.min && fit.max <= prev.max;
  if (inside && fit.max - fit.min >= KEEP_IF_COVERS * (prev.max - prev.min)) return prev;
  return fit;
}

export function priceToY(r: PriceRange, plotH: number, p: number): number {
  return ((r.max - p) / (r.max - r.min)) * plotH;
}

export function yToPrice(r: PriceRange, plotH: number, y: number): number {
  return plotH > 0 ? r.max - (y / plotH) * (r.max - r.min) : r.max;
}

export interface Ticks {
  values: number[];
  decimals: number;
}

/** Nice tick values in [min, max]: steps of {1, 2, 2.5, 5} × 10^k. */
export function niceTicks(min: number, max: number, maxTicks: number): Ticks {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span) || maxTicks < 1) return { values: [], decimals: 2 };
  const raw = span / maxTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  let mult = 10;
  for (const m of [1, 2, 2.5, 5]) {
    if (mag * m >= raw) {
      mult = m;
      break;
    }
  }
  const step = mag * mult;
  const decimals = Math.max(0, Math.min(10, -Math.floor(Math.log10(step) + 1e-9) + (mult === 2.5 ? 1 : 0)));
  const values: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) {
    values.push(Number(v.toFixed(decimals)));
    if (values.length > 100) break;
  }
  return { values, decimals };
}

export function formatPrice(p: number, decimals: number): string {
  return Number.isFinite(p) ? p.toFixed(decimals) : '';
}

/** Axis width from the longest label: grow at once, shrink only when 2+ chars narrower (D21). */
export function axisWidth(prev: number, labels: readonly string[]): number {
  let chars = 0;
  for (const l of labels) if (l.length > chars) chars = l.length;
  const need = Math.max(4, chars) * AXIS_CHAR_PX + AXIS_PAD_PX;
  if (need > prev || need < prev - 2 * AXIS_CHAR_PX) return need;
  return prev;
}

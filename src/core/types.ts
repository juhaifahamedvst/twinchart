// Core types (contracts.md §1–§2). Times are UTC epoch seconds; prices are plain numbers.
// Pure data only: this file ports 1:1 to Dart classes.

export type Timeframe = 60 | 300 | 900 | 3600;

export interface BarInput {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface TickInput {
  time: number;
  price: number;
  volume?: number;
  seq?: number;
}

/** 'invalid' = a non-finite time or price, rejected before it can poison max/min (D36). */
export type TickResult = 'applied' | 'duplicate' | 'late-fixed' | 'late-dropped' | 'new-bar' | 'invalid';

export type Provenance = 'history' | 'live' | 'late-fixed' | 'open';

export interface BarView {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** null when the feed gives no volume; the legend shows "n/a", never 0 (D32). */
  volume: number | null;
  provenance: Provenance;
}

export interface Counters {
  duplicates: number;
  lateFixed: number;
  lateDropped: number;
  invalid: number;
}

/** Bit flags per bar (contracts §2). A const object, not an enum, so Node can strip the types. */
export const Flag = {
  OPEN: 1,
  LIVE: 2,
  LATE_FIXED: 4,
  HISTORY: 8,
} as const;

/**
 * Read-only column view shared by the base store and the derived timeframes.
 * Arrays may be longer than `length` (spare capacity): read only indices 0..length-1.
 */
export interface SeriesView {
  readonly tf: number;
  readonly length: number;
  readonly time: Float64Array;
  readonly open: Float64Array;
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly close: Float64Array;
  /** NaN = unknown volume (never a fake 0). */
  readonly volume: Float64Array;
  readonly flags: Uint8Array;
}

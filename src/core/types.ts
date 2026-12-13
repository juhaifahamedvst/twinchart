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

export interface FeedStatus {
  state: 'live' | 'connecting' | 'reconnecting' | 'offline';
  lastTickAt?: number;
  retryInS?: number;
}

export interface Theme {
  background: string;
  grid: string;
  text: string;
  axisText: string;
  up: string;
  down: string;
  crosshair: string;
  gap: string;
  /** F1 badge "warn" tone and the late-fixed dot. */
  warn: string;
  lastPrice: string;
  font: string;
}

export interface ChartOptions {
  /** Default 60. */
  timeframe?: Timeframe;
  /** IANA zone for axis labels only (bucketing stays UTC). Default: the runtime's zone. */
  timeZone?: string;
  theme?: Partial<Theme>;
  /** K, default 3: how far back a late tick may still fix a bar. */
  lateWindowBuckets?: number;
  /** Cap on stored base bars, default 50,000 (oldest dropped). */
  maxBars?: number;
  /** F2: higher-timeframe ghost. Default 3600 when tf = 60; null = off. */
  htfGhost?: Timeframe | null;
}

export interface ChartEvents {
  crosshair: (p: { time: number; bar?: BarView } | null) => void;
  rangeChange: (r: { from: number; to: number }) => void;
  timeframe: (tf: Timeframe, switchMs: number) => void;
}

/** Headless JSON view of the chart (getState). */
export interface ChartSnapshot {
  tf: Timeframe;
  bars: number;
  visible: { from: number; to: number; bars: number } | null;
  ohlc: { open: number; high: number; low: number; close: number } | null;
  gaps: { from: number; to: number }[];
  priceRange: { min: number; max: number } | null;
  barSpacing: number;
  atLiveEdge: boolean;
  feed: FeedStatus;
  counters: Counters;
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

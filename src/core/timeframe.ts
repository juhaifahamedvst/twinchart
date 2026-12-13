// Derived timeframes (D6, D17): 5m / 15m / 1h are built from the 1-minute base in memory,
// cached per timeframe and updated incrementally. 0 network calls per switch.

import { BASE_TF, bucketOf, lowerBound } from './bars.ts';
import type { BarStore } from './bars.ts';
import type { SeriesView, Timeframe } from './types.ts';

export const TIMEFRAMES: readonly Timeframe[] = [60, 300, 900, 3600];

export function isTimeframe(x: unknown): x is Timeframe {
  return x === 60 || x === 300 || x === 900 || x === 3600;
}

/** A growable column series with the store's layout (no seq columns: derived bars are read-only). */
export class ColumnSeries implements SeriesView {
  readonly tf: number;
  #cap: number;
  #len = 0;
  #time: Float64Array;
  #open: Float64Array;
  #high: Float64Array;
  #low: Float64Array;
  #close: Float64Array;
  #volume: Float64Array;
  #flags: Uint8Array;

  constructor(tf: number, capacity = 64) {
    this.tf = tf;
    this.#cap = Math.max(16, capacity);
    this.#time = new Float64Array(this.#cap);
    this.#open = new Float64Array(this.#cap);
    this.#high = new Float64Array(this.#cap);
    this.#low = new Float64Array(this.#cap);
    this.#close = new Float64Array(this.#cap);
    this.#volume = new Float64Array(this.#cap);
    this.#flags = new Uint8Array(this.#cap);
  }

  get length(): number {
    return this.#len;
  }
  get time(): Float64Array {
    return this.#time;
  }
  get open(): Float64Array {
    return this.#open;
  }
  get high(): Float64Array {
    return this.#high;
  }
  get low(): Float64Array {
    return this.#low;
  }
  get close(): Float64Array {
    return this.#close;
  }
  get volume(): Float64Array {
    return this.#volume;
  }
  get flags(): Uint8Array {
    return this.#flags;
  }

  truncate(len: number): void {
    if (len >= 0 && len < this.#len) this.#len = len;
  }

  push(time: number, open: number, high: number, low: number, close: number, volume: number, flags: number): void {
    if (this.#len === this.#cap) this.#grow();
    const i = this.#len++;
    this.#time[i] = time;
    this.#open[i] = open;
    this.#high[i] = high;
    this.#low[i] = low;
    this.#close[i] = close;
    this.#volume[i] = volume;
    this.#flags[i] = flags;
  }

  #grow(): void {
    const cap = this.#cap * 2;
    const grow = (a: Float64Array): Float64Array => {
      const b = new Float64Array(cap);
      b.set(a.subarray(0, this.#len));
      return b;
    };
    this.#time = grow(this.#time);
    this.#open = grow(this.#open);
    this.#high = grow(this.#high);
    this.#low = grow(this.#low);
    this.#close = grow(this.#close);
    this.#volume = grow(this.#volume);
    const f = new Uint8Array(cap);
    f.set(this.#flags.subarray(0, this.#len));
    this.#flags = f;
    this.#cap = cap;
  }
}

/**
 * Aggregate src bars from index `fromIdx` to the end into `dst` (appending).
 * open = first open, close = last close, high = max, low = min, volume = sum of known values
 * (all unknown → NaN), flags = OR. Returns how many base bars were scanned.
 */
function aggregateInto(src: SeriesView, fromIdx: number, dst: ColumnSeries, tf: number): number {
  const n = src.length;
  const { time, open, high, low, close, volume, flags } = src;
  let i = fromIdx;
  while (i < n) {
    const b = bucketOf(time[i]!, tf);
    const o = open[i]!;
    let h = high[i]!;
    let l = low[i]!;
    let c = close[i]!;
    let v = volume[i]!;
    let f = flags[i]!;
    i++;
    while (i < n && bucketOf(time[i]!, tf) === b) {
      if (high[i]! > h) h = high[i]!;
      if (low[i]! < l) l = low[i]!;
      c = close[i]!;
      const vi = volume[i]!;
      if (!Number.isNaN(vi)) v = Number.isNaN(v) ? vi : v + vi;
      f |= flags[i]!;
      i++;
    }
    dst.push(b, o, h, l, c, v, f);
  }
  return n - fromIdx;
}

/** Full (non-incremental) aggregation of a series to `tf`. The reference the cache is tested against. */
export function aggregate(src: SeriesView, tf: number): ColumnSeries {
  const out = new ColumnSeries(tf, Math.ceil((src.length * src.tf) / tf) + 1);
  aggregateInto(src, 0, out, tf);
  return out;
}

/** One derived timeframe, kept in sync with the store through its change log. */
export class DerivedSeries {
  readonly tf: number;
  #store: BarStore;
  #series: ColumnSeries;
  #rev = 0;
  #built = false;
  /** Base bars scanned by the last sync (a tick on the last bar scans ≤ tf/60). */
  lastSyncScanned = 0;

  constructor(store: BarStore, tf: number) {
    if (!(tf > 0) || tf % BASE_TF !== 0) throw new RangeError(`timeframe must be a positive multiple of ${BASE_TF}`);
    this.tf = tf;
    this.#store = store;
    this.#series = new ColumnSeries(tf);
  }

  sync(): SeriesView {
    const store = this.#store;
    const s = this.#series;
    const from = this.#built ? store.changedSince(this.#rev) : -Infinity;
    if (from === Infinity) {
      this.lastSyncScanned = 0;
      return s;
    }
    if (from === -Infinity) {
      s.truncate(0);
      this.lastSyncScanned = aggregateInto(store, 0, s, this.tf);
    } else {
      const b = bucketOf(from, this.tf);
      s.truncate(lowerBound(s.time, s.length, b));
      this.lastSyncScanned = aggregateInto(store, lowerBound(store.time, store.length, b), s, this.tf);
    }
    this.#rev = store.revision;
    this.#built = true;
    return s;
  }
}

/** Per-timeframe cache. tf 60 is the store itself. */
export class TimeframeCache {
  #store: BarStore;
  #derived = new Map<number, DerivedSeries>();

  constructor(store: BarStore) {
    this.#store = store;
  }

  get(tf: Timeframe): SeriesView {
    if (tf === BASE_TF) return this.#store;
    let d = this.#derived.get(tf);
    if (!d) {
      d = new DerivedSeries(this.#store, tf);
      this.#derived.set(tf, d);
    }
    return d.sync();
  }

  /** The derived series for `tf`, if built (for stats and tests). */
  derived(tf: Timeframe): DerivedSeries | undefined {
    return this.#derived.get(tf);
  }
}

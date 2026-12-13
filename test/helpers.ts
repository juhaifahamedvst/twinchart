// Test helpers: a seeded PRNG, tick generators, snapshots and a naive reference model. No dependencies.

import type { SeriesView, TickInput } from '../src/core/types.ts';

/** mulberry32: a tiny seeded PRNG, so every property-test failure is reproducible from its seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates shuffle, in place. */
export function shuffle<T>(arr: T[], rnd: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

export interface GenOptions {
  /** First tick time (UTC seconds). Default: a fixed Sunday, 13 Dec 2026 00:00 UTC. */
  start?: number;
  /** Time span in minutes. */
  minutes: number;
  ticks: number;
  /** Integer volumes 1..10 (exact in float64, so sums don't depend on order). */
  withVolume?: boolean;
  /** Minute offsets (from start) that get no ticks: makes gaps. */
  skipMinutes?: readonly number[];
}

export const T0 = Date.UTC(2026, 11, 13) / 1000;

/** Ticks sorted by time with seq 1..n increasing with time, like our server assigns them. */
export function genTicks(rnd: () => number, o: GenOptions): TickInput[] {
  const start = o.start ?? T0;
  const skip = new Set(o.skipMinutes ?? []);
  const times: number[] = [];
  while (times.length < o.ticks) {
    const off = Math.floor(rnd() * o.minutes * 60);
    if (!skip.has(Math.floor(off / 60))) times.push(start + off);
  }
  times.sort((a, b) => a - b);
  let price = 100;
  return times.map((time, i) => {
    price = Math.round((price + (rnd() - 0.5) * 2) * 100) / 100;
    const t: TickInput = { time, price, seq: i + 1 };
    if (o.withVolume) t.volume = 1 + Math.floor(rnd() * 10);
    return t;
  });
}

/** Each tick repeated 1–3 times, then shuffled: replay + duplicates + out-of-order delivery. */
export function chaos(ticks: readonly TickInput[], rnd: () => number): TickInput[] {
  const out: TickInput[] = [];
  for (const t of ticks) {
    const copies = 1 + Math.floor(rnd() * 3);
    for (let c = 0; c < copies; c++) out.push({ ...t });
  }
  return shuffle(out, rnd);
}

export interface Snapshot {
  time: number[];
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
  flags?: number[];
}

export function snapshot(v: SeriesView, withFlags = false): Snapshot {
  const n = v.length;
  const s: Snapshot = {
    time: Array.from(v.time.subarray(0, n)),
    open: Array.from(v.open.subarray(0, n)),
    high: Array.from(v.high.subarray(0, n)),
    low: Array.from(v.low.subarray(0, n)),
    close: Array.from(v.close.subarray(0, n)),
    volume: Array.from(v.volume.subarray(0, n)),
  };
  if (withFlags) s.flags = Array.from(v.flags.subarray(0, n));
  return s;
}

/**
 * The naive reference: bucket the raw ticks straight into `tf` (no 1-minute step).
 * open = price of the lowest seq, close = price of the highest seq, max/min, volume sum (none → NaN).
 */
export function referenceBars(ticks: readonly TickInput[], tf: number): Snapshot {
  const byBucket = new Map<number, TickInput[]>();
  for (const t of ticks) {
    const b = Math.floor(t.time / tf) * tf;
    const list = byBucket.get(b);
    if (list) list.push(t);
    else byBucket.set(b, [t]);
  }
  const s: Snapshot = { time: [], open: [], high: [], low: [], close: [], volume: [] };
  for (const b of [...byBucket.keys()].sort((x, y) => x - y)) {
    const list = byBucket.get(b)!.slice().sort((x, y) => x.seq! - y.seq!);
    s.time.push(b);
    s.open.push(list[0]!.price);
    s.close.push(list[list.length - 1]!.price);
    s.high.push(Math.max(...list.map((t) => t.price)));
    s.low.push(Math.min(...list.map((t) => t.price)));
    let v = NaN;
    for (const t of list) if (t.volume !== undefined) v = Number.isNaN(v) ? t.volume : v + t.volume;
    s.volume.push(v);
  }
  return s;
}

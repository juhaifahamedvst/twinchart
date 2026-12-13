// BarStore: the base (1-minute) series and the merge rules (contracts.md §2–§3).
// Pure TypeScript: no DOM, no timers, no clock. Time comes in as numbers.

import { Flag } from './types.ts';
import type { BarInput, BarView, Counters, Provenance, SeriesView, TickInput, TickResult } from './types.ts';

export const BASE_TF = 60;
/** How many recent `seq` values are remembered for duplicate detection (D30). */
export const SEEN_SEQ_CAPACITY = 4096;
const CHANGE_LOG_SIZE = 256;
const INITIAL_CAPACITY = 1024;
const NOT_OPEN = ~Flag.OPEN & 0xff;
/** closeSeq of a closed minute written by REST: it counts as after every tick, so no late tick changes it (D71). */
const REST_CLOSED = Infinity;

export interface BarStoreOptions {
  /** Cap on stored base bars; the oldest are dropped. Default 50,000. */
  maxBars?: number;
  /** K: how many buckets back a late tick may still fix a bar. Default 3. */
  lateWindowBuckets?: number;
}

/** Bucket start for a time: floor(t / tf) * tf, in UTC seconds. */
export function bucketOf(time: number, tf: number): number {
  return Math.floor(time / tf) * tf;
}

/** First index i in time[0..length) with time[i] >= t; `length` if none. Binary search. */
export function lowerBound(time: Float64Array, length: number, t: number): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (time[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Indices i in [fromIdx, toIdx) where a gap sits between bar i and bar i+1 (time step > tf). */
export function findGaps(view: SeriesView, fromIdx = 0, toIdx = view.length - 1): number[] {
  const out: number[] = [];
  const from = Math.max(0, fromIdx);
  const to = Math.min(view.length - 1, toIdx);
  const t = view.time;
  for (let i = from; i < to; i++) {
    if (t[i + 1]! - t[i]! > view.tf) out.push(i);
  }
  return out;
}

/** Priority: open > late-fixed > live > history. */
export function provenanceOf(flags: number): Provenance {
  if (flags & Flag.OPEN) return 'open';
  if (flags & Flag.LATE_FIXED) return 'late-fixed';
  if (flags & Flag.LIVE) return 'live';
  return 'history';
}

/** A plain-object copy of bar i (volume NaN becomes null, D32). */
export function barView(view: SeriesView, i: number): BarView | undefined {
  if (i < 0 || i >= view.length) return undefined;
  const v = view.volume[i]!;
  return {
    time: view.time[i]!,
    open: view.open[i]!,
    high: view.high[i]!,
    low: view.low[i]!,
    close: view.close[i]!,
    volume: Number.isNaN(v) ? null : v,
    provenance: provenanceOf(view.flags[i]!),
  };
}

interface CleanBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Validate + normalise one bar: finite OHLC + time, bucketed time, high/low that enclose open/close (D36). */
function cleanBar(b: BarInput): CleanBar | null {
  const { time, open, high, low, close } = b;
  if (
    !Number.isFinite(time) ||
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close)
  ) {
    return null;
  }
  const v = b.volume;
  return {
    time: bucketOf(time, BASE_TF),
    open,
    high: Math.max(open, high, low, close),
    low: Math.min(open, high, low, close),
    close,
    volume: v !== undefined && Number.isFinite(v) ? v : NaN,
  };
}

/** Clean, sort by time (stable) and dedupe by time (the last one in input order wins). */
function cleanAll(bars: readonly BarInput[]): { bars: CleanBar[]; invalid: number } {
  const ok: CleanBar[] = [];
  let invalid = 0;
  for (const b of bars) {
    const c = cleanBar(b);
    if (c) ok.push(c);
    else invalid++;
  }
  ok.sort((a, b) => a.time - b.time); // Array.prototype.sort is stable (ES2019)
  const out: CleanBar[] = [];
  for (const c of ok) {
    const last = out[out.length - 1];
    if (last && last.time === c.time) out[out.length - 1] = c;
    else out.push(c);
  }
  return { bars: out, invalid };
}

function capacityFor(n: number): number {
  let cap = INITIAL_CAPACITY;
  while (cap < n) cap *= 2;
  return cap;
}

export class BarStore implements SeriesView {
  readonly tf = BASE_TF;

  #cap = INITIAL_CAPACITY;
  #len = 0;
  #time = new Float64Array(INITIAL_CAPACITY);
  #open = new Float64Array(INITIAL_CAPACITY);
  #high = new Float64Array(INITIAL_CAPACITY);
  #low = new Float64Array(INITIAL_CAPACITY);
  #close = new Float64Array(INITIAL_CAPACITY);
  #volume = new Float64Array(INITIAL_CAPACITY);
  #openSeq = new Float64Array(INITIAL_CAPACITY);
  #closeSeq = new Float64Array(INITIAL_CAPACITY);
  #flags = new Uint8Array(INITIAL_CAPACITY);

  #maxBars: number;
  #lateWindow: number;

  // Duplicate detection: a bounded ring + a set of the last SEEN_SEQ_CAPACITY seq values (D30).
  #seenRing = new Float64Array(SEEN_SEQ_CAPACITY);
  #seenHead = 0;
  #seenCount = 0;
  #seenSet = new Set<number>();
  /** Highest seq seen; unsequenced ticks get the next one (arrival order, D38). */
  #maxSeq = 0;

  #counters: Counters = { duplicates: 0, lateFixed: 0, lateDropped: 0, invalid: 0 };

  // Change log for derived caches: the min time changed at each revision (-Infinity = structural).
  #revision = 0;
  #logTime = new Float64Array(CHANGE_LOG_SIZE);
  #dropped = false;

  constructor(options: BarStoreOptions = {}) {
    const max = options.maxBars ?? 50_000;
    this.#maxBars = max >= 1 ? Math.floor(max) : 50_000;
    const k = options.lateWindowBuckets ?? 3;
    this.#lateWindow = k >= 0 ? Math.floor(k) : 3;
  }

  // ---- read access (re-read after every mutation: arrays are replaced when they grow) ----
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
  get openSeq(): Float64Array {
    return this.#openSeq;
  }
  get closeSeq(): Float64Array {
    return this.#closeSeq;
  }
  get flags(): Uint8Array {
    return this.#flags;
  }
  get counters(): Counters {
    return { ...this.#counters };
  }
  get revision(): number {
    return this.#revision;
  }
  get maxBars(): number {
    return this.#maxBars;
  }
  get lateWindowBuckets(): number {
    return this.#lateWindow;
  }
  get seenSeqCount(): number {
    return this.#seenSet.size;
  }

  setLateWindow(k: number): void {
    if (k >= 0) this.#lateWindow = Math.floor(k);
  }

  /** Exact index of the bar at `time` (bucketed), or -1. */
  indexOf(time: number): number {
    const t = bucketOf(time, BASE_TF);
    const i = lowerBound(this.#time, this.#len, t);
    return i < this.#len && this.#time[i] === t ? i : -1;
  }

  barAt(i: number): BarView | undefined {
    return barView(this, i);
  }

  /**
   * Min bar time changed since `rev`: Infinity = nothing changed, -Infinity = rebuild everything
   * (structural change, or `rev` is older than the log).
   */
  changedSince(rev: number): number {
    if (rev >= this.#revision) return Infinity;
    if (rev < 0 || this.#revision - rev > CHANGE_LOG_SIZE) return -Infinity;
    let min = Infinity;
    for (let r = rev + 1; r <= this.#revision; r++) {
      const t = this.#logTime[r % CHANGE_LOG_SIZE]!;
      if (t < min) min = t;
    }
    return min;
  }

  // ---- live ticks (contracts §3) ----

  pushTick(tick: TickInput): TickResult {
    const { time, price } = tick;
    if (!Number.isFinite(time) || !Number.isFinite(price) || (tick.seq !== undefined && !Number.isFinite(tick.seq))) {
      this.#counters.invalid++;
      return 'invalid';
    }
    const vol = tick.volume !== undefined && Number.isFinite(tick.volume) ? tick.volume : NaN;

    let seq: number;
    if (tick.seq !== undefined) {
      seq = tick.seq;
      if (this.#seenSet.has(seq)) {
        this.#counters.duplicates++;
        return 'duplicate';
      }
      this.#rememberSeq(seq);
      if (seq > this.#maxSeq) this.#maxSeq = seq;
    } else {
      seq = ++this.#maxSeq; // arrival order; never recorded, so never a duplicate (D38)
    }

    const b = bucketOf(time, BASE_TF);
    const n = this.#len;

    if (n === 0 || b > this.#time[n - 1]!) {
      let minT = b;
      if (n > 0) {
        this.#flags[n - 1] &= NOT_OPEN;
        minT = this.#time[n - 1]!;
      }
      this.#insertAt(n, b, price, price, price, price, vol, seq, seq, Flag.LIVE | Flag.OPEN);
      this.#commit(minT);
      return 'new-bar';
    }

    const newest = this.#time[n - 1]!;
    if (b === newest) {
      this.#merge(n - 1, price, vol, seq);
      this.#flags[n - 1] |= Flag.LIVE | Flag.OPEN;
      this.#commit(b);
      return 'applied';
    }

    if ((newest - b) / BASE_TF > this.#lateWindow) {
      // Quarantined: counted, never painted (D16). Its seq stays remembered, so a replay is a duplicate.
      this.#counters.lateDropped++;
      return 'late-dropped';
    }

    const i = lowerBound(this.#time, n, b);
    if (this.#time[i] === b) {
      this.#merge(i, price, vol, seq);
      this.#flags[i] |= Flag.LIVE | Flag.LATE_FIXED;
    } else {
      this.#insertAt(i, b, price, price, price, price, vol, seq, seq, Flag.LIVE | Flag.LATE_FIXED);
    }
    this.#counters.lateFixed++;
    this.#commit(b);
    return 'late-fixed';
  }

  // ---- history / REST ----

  /** Idempotent upsert by time. Closed minutes from history are authoritative (rule 5). */
  pushBar(bar: BarInput): void {
    const c = cleanBar(bar);
    if (!c) {
      this.#counters.invalid++;
      return;
    }
    const n = this.#len;
    if (n === 0 || c.time > this.#time[n - 1]!) {
      let minT = c.time;
      if (n > 0) {
        this.#flags[n - 1] &= NOT_OPEN;
        minT = this.#time[n - 1]!;
      }
      this.#insertAt(n, c.time, c.open, c.high, c.low, c.close, c.volume, -Infinity, -Infinity, Flag.HISTORY);
      this.#commit(minT);
      return;
    }
    const i = lowerBound(this.#time, n, c.time);
    if (this.#time[i] !== c.time) {
      // A missing minute in the middle (REST gap fill).
      this.#insertAt(i, c.time, c.open, c.high, c.low, c.close, c.volume, -Infinity, REST_CLOSED, Flag.HISTORY);
      this.#commit(c.time);
      return;
    }
    if (i === n - 1 && this.#closeSeq[i]! > -Infinity) {
      // The open minute already has live ticks: merge. History open, max/min, the live close stays.
      if (c.high > this.#high[i]!) this.#high[i] = c.high;
      if (c.low < this.#low[i]!) this.#low[i] = c.low;
      this.#open[i] = c.open;
      this.#openSeq[i] = -Infinity;
      if (!Number.isNaN(c.volume)) this.#volume[i] = c.volume;
      this.#flags[i] |= Flag.HISTORY;
    } else {
      this.#open[i] = c.open;
      this.#high[i] = c.high;
      this.#low[i] = c.low;
      this.#close[i] = c.close;
      this.#volume[i] = c.volume;
      this.#openSeq[i] = -Infinity;
      this.#closeSeq[i] = i < n - 1 ? REST_CLOSED : -Infinity;
      this.#flags[i] = Flag.HISTORY;
    }
    this.#commit(c.time);
  }

  /** Replace all data (sorted or not; deduped by time). Also resets the seq space and counters (epoch resync). */
  setHistory(bars: readonly BarInput[]): void {
    const { bars: clean, invalid } = cleanAll(bars);
    const keep = clean.length > this.#maxBars ? clean.slice(clean.length - this.#maxBars) : clean;
    this.#allocate(capacityFor(keep.length));
    this.#len = 0;
    this.#writeHistory(keep, keep.length, keep.length - 1);
    this.#len = keep.length;

    this.#seenRing.fill(0);
    this.#seenHead = 0;
    this.#seenCount = 0;
    this.#seenSet.clear();
    this.#maxSeq = 0;
    this.#counters = { duplicates: 0, lateFixed: 0, lateDropped: 0, invalid };
    this.#commit(-Infinity);
  }

  /** One O(N) merge of OLDER bars (scroll-left paging, D31). Overlapping bars are upserted like pushBar. */
  prependHistory(bars: readonly BarInput[]): void {
    const { bars: clean, invalid } = cleanAll(bars);
    this.#counters.invalid += invalid;
    if (clean.length === 0) return;

    const n = this.#len;
    const first = n > 0 ? this.#time[0]! : Infinity;
    let k = 0;
    while (k < clean.length && clean[k]!.time < first) k++;

    if (k > 0) {
      const old = this.#columns();
      const oldFlags = this.#flags;
      this.#allocate(capacityFor(k + n));
      this.#writeHistory(clean, k, n > 0 ? k : k - 1);
      const cols = this.#columns();
      for (let c = 0; c < cols.length; c++) cols[c]!.set(old[c]!.subarray(0, n), k);
      this.#flags.set(oldFlags.subarray(0, n), k);
      this.#len = k + n;
      this.#enforceMax();
    }
    for (let j = k; j < clean.length; j++) this.pushBar(clean[j]!);
    this.#commit(-Infinity);
  }

  // ---- internals ----

  #merge(i: number, price: number, vol: number, seq: number): void {
    if (price > this.#high[i]!) this.#high[i] = price;
    if (price < this.#low[i]!) this.#low[i] = price;
    if (seq < this.#openSeq[i]!) {
      this.#openSeq[i] = seq;
      this.#open[i] = price;
    }
    if (seq > this.#closeSeq[i]!) {
      this.#closeSeq[i] = seq;
      this.#close[i] = price;
    }
    if (!Number.isNaN(vol) && this.#closeSeq[i] !== REST_CLOSED) {
      const cur = this.#volume[i]!; // (the REST volume of a closed minute already holds this trade)
      this.#volume[i] = Number.isNaN(cur) ? vol : cur + vol;
    }
  }

  #rememberSeq(seq: number): void {
    if (this.#seenCount === SEEN_SEQ_CAPACITY) {
      this.#seenSet.delete(this.#seenRing[this.#seenHead]!);
    } else {
      this.#seenCount++;
    }
    this.#seenRing[this.#seenHead] = seq;
    this.#seenHead = (this.#seenHead + 1) % SEEN_SEQ_CAPACITY;
    this.#seenSet.add(seq);
  }

  #columns(): Float64Array[] {
    return [
      this.#time,
      this.#open,
      this.#high,
      this.#low,
      this.#close,
      this.#volume,
      this.#openSeq,
      this.#closeSeq,
    ];
  }

  /** Fresh arrays of `cap` (contents not copied). */
  #allocate(cap: number): void {
    this.#cap = cap;
    this.#time = new Float64Array(cap);
    this.#open = new Float64Array(cap);
    this.#high = new Float64Array(cap);
    this.#low = new Float64Array(cap);
    this.#close = new Float64Array(cap);
    this.#volume = new Float64Array(cap);
    this.#openSeq = new Float64Array(cap);
    this.#closeSeq = new Float64Array(cap);
    this.#flags = new Uint8Array(cap);
  }

  /** Grow by doubling, keeping the data. */
  #ensureCapacity(needed: number): void {
    if (needed <= this.#cap) return;
    const old = this.#columns();
    const oldFlags = this.#flags;
    this.#allocate(capacityFor(needed));
    const cols = this.#columns();
    for (let c = 0; c < cols.length; c++) cols[c]!.set(old[c]!.subarray(0, this.#len));
    this.#flags.set(oldFlags.subarray(0, this.#len));
  }

  /**
   * Write clean[0..to) as history bars at index 0 (capacity must already fit). The first `closed` of them are closed
   * minutes; the newest bar of all may still be forming, so live and late ticks can still move its close (D71).
   */
  #writeHistory(clean: readonly CleanBar[], to: number, closed: number): void {
    for (let i = 0; i < to; i++) {
      const c = clean[i]!;
      this.#time[i] = c.time;
      this.#open[i] = c.open;
      this.#high[i] = c.high;
      this.#low[i] = c.low;
      this.#close[i] = c.close;
      this.#volume[i] = c.volume;
      this.#openSeq[i] = -Infinity;
      this.#closeSeq[i] = i < closed ? REST_CLOSED : -Infinity;
      this.#flags[i] = Flag.HISTORY;
    }
  }

  #insertAt(
    i: number,
    time: number,
    open: number,
    high: number,
    low: number,
    close: number,
    vol: number,
    openSeq: number,
    closeSeq: number,
    flags: number,
  ): void {
    this.#ensureCapacity(this.#len + 1);
    if (i < this.#len) {
      for (const col of this.#columns()) col.copyWithin(i + 1, i, this.#len);
      this.#flags.copyWithin(i + 1, i, this.#len);
    }
    this.#time[i] = time;
    this.#open[i] = open;
    this.#high[i] = high;
    this.#low[i] = low;
    this.#close[i] = close;
    this.#volume[i] = vol;
    this.#openSeq[i] = openSeq;
    this.#closeSeq[i] = closeSeq;
    this.#flags[i] = flags;
    this.#len++;
    this.#enforceMax();
  }

  /** Drop the oldest bars past maxBars. */
  #enforceMax(): void {
    const d = this.#len - this.#maxBars;
    if (d <= 0) return;
    for (const col of this.#columns()) col.copyWithin(0, d, this.#len);
    this.#flags.copyWithin(0, d, this.#len);
    this.#len = this.#maxBars;
    this.#dropped = true;
  }

  #commit(minTime: number): void {
    this.#revision++;
    this.#logTime[this.#revision % CHANGE_LOG_SIZE] = this.#dropped ? -Infinity : minTime;
    this.#dropped = false;
  }
}

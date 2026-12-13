import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BarStore, SEEN_SEQ_CAPACITY, bucketOf, findGaps } from '../src/core/bars.ts';
import { Flag } from '../src/core/types.ts';
import type { BarInput, TickInput } from '../src/core/types.ts';
import { T0, chaos, genTicks, mulberry32, referenceBars, shuffle, snapshot } from './helpers.ts';

const M = 60;
const bar = (time: number, open: number, high: number, low: number, close: number, volume?: number): BarInput =>
  volume === undefined ? { time, open, high, low, close } : { time, open, high, low, close, volume };

function seqSnapshot(s: BarStore) {
  const n = s.length;
  return {
    ...snapshot(s),
    openSeq: Array.from(s.openSeq.subarray(0, n)),
    closeSeq: Array.from(s.closeSeq.subarray(0, n)),
  };
}

function feed(s: BarStore, ticks: readonly TickInput[]): void {
  for (const t of ticks) s.pushTick(t);
}

test('rule 1: a tick goes to bar floor(t/60)*60', () => {
  assert.equal(bucketOf(T0 + 125, M), T0 + 120);
  assert.equal(bucketOf(T0 + 119.9, M), T0 + 60);
  const s = new BarStore();
  assert.equal(s.pushTick({ time: T0 + 125, price: 1, seq: 1 }), 'new-bar');
  assert.equal(s.time[0], T0 + 120);
});

test('one minute: open = lowest seq, close = highest seq, high/low = max/min', () => {
  const s = new BarStore();
  assert.equal(s.pushTick({ time: T0 + 1, price: 10, seq: 1 }), 'new-bar');
  assert.equal(s.pushTick({ time: T0 + 20, price: 14, seq: 2 }), 'applied');
  assert.equal(s.pushTick({ time: T0 + 30, price: 8, seq: 3 }), 'applied');
  assert.equal(s.pushTick({ time: T0 + 59, price: 11, seq: 4 }), 'applied');
  const b = s.barAt(0)!;
  assert.deepEqual([b.open, b.high, b.low, b.close], [10, 14, 8, 11]);
  assert.equal(b.provenance, 'open');
});

for (const [name, minutes, k] of [
  ['within the default late window (span ≤ K+1 minutes, K=3)', 4, 3],
  ['over a long span (K ≥ span)', 90, 1000],
] as const) {
  test(`property: same ticks, any order, any duplicates → identical bars, ${name}`, () => {
    const SETS = 200;
    const SHUFFLES = 50;
    for (let seed = 1; seed <= SETS; seed++) {
      const rnd = mulberry32(seed);
      const ticks = genTicks(rnd, { minutes, ticks: 20 + Math.floor(rnd() * 80), withVolume: seed % 2 === 0 });
      const base = new BarStore({ lateWindowBuckets: k });
      feed(base, ticks);
      const want = seqSnapshot(base);
      // Sanity: the in-order store equals the naive reference model.
      assert.deepEqual(snapshot(base), referenceBars(ticks, M), `reference, seed ${seed}`);
      for (let r = 0; r < SHUFFLES; r++) {
        const s = new BarStore({ lateWindowBuckets: k });
        feed(s, chaos(ticks, rnd));
        assert.deepEqual(seqSnapshot(s), want, `seed ${seed}, shuffle ${r}`);
        assert.equal(s.counters.lateDropped, 0);
      }
    }
  });
}

test('rule 3: a duplicate of a middle seq is a no-op and is counted (D30)', () => {
  const s = new BarStore();
  assert.equal(s.pushTick({ time: T0, price: 10, seq: 101, volume: 1 }), 'new-bar');
  assert.equal(s.pushTick({ time: T0 + 10, price: 12, seq: 103, volume: 1 }), 'applied');
  assert.equal(s.pushTick({ time: T0 + 5, price: 11, seq: 102, volume: 1 }), 'applied');
  const before = seqSnapshot(s);
  assert.equal(s.pushTick({ time: T0 + 5, price: 11, seq: 102, volume: 1 }), 'duplicate');
  assert.deepEqual(seqSnapshot(s), before);
  assert.equal(s.counters.duplicates, 1);
  const b = s.barAt(0)!;
  assert.deepEqual([b.open, b.close, b.volume], [10, 12, 3]);
});

test('rule 3: the seen-seq ring is bounded at 4,096', () => {
  const s = new BarStore();
  for (let i = 1; i <= 5000; i++) s.pushTick({ time: T0 + (i % 60), price: 100 + (i % 7), seq: i });
  assert.equal(s.seenSeqCount, SEEN_SEQ_CAPACITY);
  assert.equal(s.pushTick({ time: T0, price: 100, seq: 5000 }), 'duplicate');
  // seq 1 was evicted: it is applied again, but max/min/seq rules keep the bar unchanged.
  const before = seqSnapshot(s);
  assert.equal(s.pushTick({ time: T0 + 1, price: 101, seq: 1 }), 'applied');
  assert.deepEqual(seqSnapshot(s), before);
});

test('rule 4: a late tick within K fixes its bar (existing or missing minute)', () => {
  const s = new BarStore({ lateWindowBuckets: 3 });
  s.pushTick({ time: T0, price: 10, seq: 1 });
  s.pushTick({ time: T0 + 5 * M, price: 20, seq: 4 });
  // Minute 3 is missing: lag 2 ≤ K → inserted in time order.
  assert.equal(s.pushTick({ time: T0 + 3 * M + 1, price: 15, seq: 2 }), 'late-fixed');
  assert.deepEqual(snapshot(s).time, [T0, T0 + 3 * M, T0 + 5 * M]);
  // Minute 3 exists now: merged.
  assert.equal(s.pushTick({ time: T0 + 3 * M + 9, price: 17, seq: 3 }), 'late-fixed');
  const b = s.barAt(1)!;
  assert.deepEqual([b.open, b.high, b.low, b.close], [15, 17, 15, 17]);
  assert.equal(b.provenance, 'late-fixed');
  assert.ok(s.flags[1]! & Flag.LATE_FIXED);
  assert.equal(s.counters.lateFixed, 2);
});

test('rule 4: a tick older than K buckets is quarantined; its replay is a duplicate', () => {
  const s = new BarStore({ lateWindowBuckets: 3 });
  s.pushTick({ time: T0, price: 10, seq: 1 });
  s.pushTick({ time: T0 + 5 * M, price: 20, seq: 3 });
  const before = seqSnapshot(s);
  assert.equal(s.pushTick({ time: T0 + M, price: 999, seq: 2 }), 'late-dropped'); // lag 4 > 3
  assert.deepEqual(seqSnapshot(s), before);
  assert.equal(s.counters.lateDropped, 1);
  assert.equal(s.pushTick({ time: T0 + M, price: 999, seq: 2 }), 'duplicate');
  assert.equal(s.counters.lateDropped, 1);
  // K can change live (setOptions later).
  s.setLateWindow(10);
  assert.equal(s.pushTick({ time: T0 + M, price: 30, seq: 9 }), 'late-fixed');
});

test('rule 5: live ticks merge into the open history minute (history open kept, live close wins)', () => {
  const s = new BarStore();
  s.setHistory([bar(T0, 90, 92, 89, 91), bar(T0 + M, 100, 105, 95, 101)]);
  assert.equal(s.barAt(1)!.provenance, 'history');
  assert.equal(s.pushTick({ time: T0 + M + 10, price: 110, seq: 1 }), 'applied');
  assert.equal(s.pushTick({ time: T0 + M + 20, price: 90, seq: 2 }), 'applied');
  const b = s.barAt(1)!;
  assert.deepEqual([b.open, b.high, b.low, b.close], [100, 110, 90, 90]);
  assert.equal(b.provenance, 'open');
  assert.equal(s.openSeq[1], -Infinity);
});

test('pushBar: replaces a closed minute (authoritative), and is idempotent', () => {
  const s = new BarStore();
  s.setHistory([bar(T0, 1, 1, 1, 1), bar(T0 + M, 2, 2, 2, 2), bar(T0 + 2 * M, 3, 3, 3, 3)]);
  s.pushTick({ time: T0 + M + 1, price: 50, seq: 1 }); // late-fixed into the closed minute
  s.pushBar(bar(T0 + M, 2, 2.5, 1.5, 2.2, 7));
  const once = seqSnapshot(s);
  assert.deepEqual(s.barAt(1), { time: T0 + M, open: 2, high: 2.5, low: 1.5, close: 2.2, volume: 7, provenance: 'history' });
  s.pushBar(bar(T0 + M, 2, 2.5, 1.5, 2.2, 7));
  assert.deepEqual(seqSnapshot(s), once);
});

test('rule 5: a late tick and the REST bar of its closed minute give the same candle in either order (D71)', () => {
  const live = (): BarStore => {
    const s = new BarStore();
    s.pushTick({ time: T0 + 1, price: 100, seq: 1, volume: 1 });
    s.pushTick({ time: T0 + 50, price: 104, seq: 3, volume: 1 });
    s.pushTick({ time: T0 + M + 1, price: 105, seq: 4, volume: 1 }); // the minute closed
    return s;
  };
  const late = { time: T0 + 30, price: 101, seq: 2, volume: 1 };
  const rest = bar(T0, 100, 106, 99, 104, 3); // REST holds the late trade already
  const a = live();
  a.pushTick(late);
  a.pushBar(rest);
  const b = live();
  b.pushBar(rest);
  assert.equal(b.pushTick(late), 'late-fixed');
  assert.deepEqual(snapshot(b), snapshot(a));
  assert.equal(b.barAt(0)!.close, 104, 'not the late price');

  // The same for a closed minute that came from setHistory or prependHistory.
  const h = new BarStore();
  h.setHistory([bar(T0 + M, 1, 4, 1, 3, 7), bar(T0 + 2 * M, 3, 3, 3, 3)]);
  h.prependHistory([bar(T0, 1, 4, 1, 2, 9)]);
  h.pushTick({ time: T0 + M + 5, price: 2, seq: 1, volume: 1 });
  h.pushTick({ time: T0 + 5, price: 3, seq: 2, volume: 1 });
  assert.deepEqual([h.barAt(1)!.close, h.barAt(1)!.volume], [3, 7]);
  assert.deepEqual([h.barAt(0)!.close, h.barAt(0)!.volume], [2, 9]);
});

test('rule 5: the last history bar may be partial, so a late tick still updates its close (D71)', () => {
  const s = new BarStore();
  s.setHistory([bar(T0, 1, 1, 1, 1), bar(T0 + M, 2, 2, 2, 2)]); // fetched while minute 1 was forming
  s.pushTick({ time: T0 + 2 * M, price: 9, seq: 2 });
  assert.equal(s.pushTick({ time: T0 + M + 40, price: 5, seq: 1 }), 'late-fixed');
  assert.deepEqual([s.barAt(1)!.high, s.barAt(1)!.close], [5, 5]);
});

test('pushBar: on the open minute with live ticks it merges and keeps the live close', () => {
  const s = new BarStore();
  s.pushBar(bar(T0, 1, 1, 1, 1));
  s.pushTick({ time: T0 + M + 1, price: 100, seq: 1 });
  s.pushTick({ time: T0 + M + 2, price: 104, seq: 2 });
  s.pushBar(bar(T0 + M, 99, 103, 98, 102, 5));
  const once = seqSnapshot(s);
  const b = s.barAt(1)!;
  assert.deepEqual([b.open, b.high, b.low, b.close, b.volume], [99, 104, 98, 104, 5]);
  assert.equal(b.provenance, 'open');
  s.pushBar(bar(T0 + M, 99, 103, 98, 102, 5));
  assert.deepEqual(seqSnapshot(s), once);
});

test('pushBar: fills a missing minute in the middle, and normalises high/low', () => {
  const s = new BarStore();
  s.pushBar(bar(T0, 1, 1, 1, 1));
  s.pushBar(bar(T0 + 3 * M, 4, 4, 4, 4));
  s.pushBar(bar(T0 + M, 2, 1, 3, 2.5)); // high < low on input
  assert.deepEqual(snapshot(s).time, [T0, T0 + M, T0 + 3 * M]);
  const b = s.barAt(1)!;
  assert.deepEqual([b.open, b.high, b.low, b.close], [2, 3, 1, 2.5]);
});

test('setHistory: sorts, dedupes by time (last wins), skips invalid bars, resets seq + counters', () => {
  const s = new BarStore();
  s.pushTick({ time: T0, price: 1, seq: 5 });
  s.pushTick({ time: T0, price: 1, seq: 5 });
  assert.equal(s.counters.duplicates, 1);
  s.setHistory([
    bar(T0 + 2 * M, 3, 3, 3, 3),
    bar(T0, 1, 1, 1, 1),
    bar(T0 + M, 2, 2, 2, 2),
    bar(T0, 9, 9, 9, 9),
    bar(T0 + 3 * M, NaN, 1, 1, 1),
  ]);
  assert.deepEqual(snapshot(s).time, [T0, T0 + M, T0 + 2 * M]);
  assert.equal(s.barAt(0)!.open, 9);
  assert.deepEqual(s.counters, { duplicates: 0, lateFixed: 0, lateDropped: 0, invalid: 1 });
  // A new epoch restarts seq at 1..: seq 5 is not a duplicate any more.
  assert.equal(s.pushTick({ time: T0 + 2 * M, price: 3.5, seq: 5 }), 'applied');
});

test('prependHistory: older bars go in front in one merge; overlapping bars are upserted', () => {
  const s = new BarStore();
  s.setHistory([bar(T0 + 10 * M, 10, 10, 10, 10), bar(T0 + 11 * M, 11, 11, 11, 11)]);
  s.pushTick({ time: T0 + 11 * M + 5, price: 12, seq: 1 });
  s.prependHistory([bar(T0 + M, 1, 1, 1, 1), bar(T0, 0, 0, 0, 0), bar(T0 + 10 * M, 10, 10.5, 9.5, 10.2)]);
  assert.deepEqual(snapshot(s).time, [T0, T0 + M, T0 + 10 * M, T0 + 11 * M]);
  assert.equal(s.barAt(2)!.high, 10.5);
  assert.equal(s.barAt(3)!.close, 12);
  assert.equal(s.barAt(3)!.provenance, 'open');
  assert.equal(s.seenSeqCount, 1); // prepend does not reset the seq space
});

test('maxBars drops the oldest (append, setHistory, prepend)', () => {
  const s = new BarStore({ maxBars: 5 });
  for (let i = 0; i < 8; i++) s.pushBar(bar(T0 + i * M, i, i, i, i));
  assert.deepEqual(snapshot(s).time, [3, 4, 5, 6, 7].map((i) => T0 + i * M));
  s.prependHistory([bar(T0 - M, 0, 0, 0, 0)]);
  assert.deepEqual(snapshot(s).time, [3, 4, 5, 6, 7].map((i) => T0 + i * M));
  s.setHistory(Array.from({ length: 10 }, (_, i) => bar(T0 + i * M, i, i, i, i)));
  assert.deepEqual(snapshot(s).time, [5, 6, 7, 8, 9].map((i) => T0 + i * M));
});

test('gaps are found between bars, never stored as fake bars', () => {
  const s = new BarStore();
  s.setHistory([bar(T0, 1, 1, 1, 1), bar(T0 + M, 1, 1, 1, 1), bar(T0 + 4 * M, 1, 1, 1, 1)]);
  assert.equal(s.length, 3);
  assert.deepEqual(findGaps(s), [1]);
  s.pushBar(bar(T0 + 2 * M, 1, 1, 1, 1));
  s.pushBar(bar(T0 + 3 * M, 1, 1, 1, 1));
  assert.deepEqual(findGaps(s), []);
});

test('rule 6: unknown volume is NaN → null; a real tick volume sets, then adds', () => {
  const s = new BarStore();
  s.pushTick({ time: T0, price: 1, seq: 1 });
  assert.equal(s.barAt(0)!.volume, null);
  assert.ok(Number.isNaN(s.volume[0]));
  s.pushTick({ time: T0 + 1, price: 1, seq: 2, volume: 2 });
  s.pushTick({ time: T0 + 2, price: 1, seq: 3, volume: 3 });
  assert.equal(s.barAt(0)!.volume, 5);
  s.pushBar(bar(T0 + M, 1, 1, 1, 1));
  assert.equal(s.barAt(1)!.volume, null);
});

test('unsequenced ticks merge in arrival order and are never duplicates (D38)', () => {
  const s = new BarStore();
  assert.equal(s.pushTick({ time: T0, price: 1 }), 'new-bar');
  assert.equal(s.pushTick({ time: T0 + 1, price: 3 }), 'applied');
  assert.equal(s.pushTick({ time: T0 + 1, price: 3 }), 'applied');
  assert.equal(s.pushTick({ time: T0 + 2, price: 2 }), 'applied');
  const b = s.barAt(0)!;
  assert.deepEqual([b.open, b.high, b.low, b.close], [1, 3, 1, 2]);
  assert.equal(s.counters.duplicates, 0);
});

test('invalid input is rejected and counted (D36)', () => {
  const s = new BarStore();
  assert.equal(s.pushTick({ time: T0, price: NaN, seq: 1 }), 'invalid');
  assert.equal(s.pushTick({ time: Infinity, price: 1, seq: 2 }), 'invalid');
  assert.equal(s.pushTick({ time: T0, price: 1, seq: NaN }), 'invalid');
  s.pushBar(bar(T0, 1, Infinity, 1, 1));
  assert.equal(s.length, 0);
  assert.equal(s.counters.invalid, 4);
});

test('10,000 appends: capacity grows by doubling and lookups stay exact', () => {
  const s = new BarStore();
  const N = 10_000;
  for (let i = 0; i < N; i++) s.pushBar(bar(T0 + i * M, i, i + 1, i - 1, i));
  assert.equal(s.length, N);
  const rnd = mulberry32(7);
  const probes = shuffle(
    Array.from({ length: 200 }, () => Math.floor(rnd() * N)),
    rnd,
  );
  for (const i of probes) {
    assert.equal(s.indexOf(T0 + i * M + 30), i);
    assert.equal(s.barAt(i)!.open, i);
  }
  assert.equal(s.indexOf(T0 - M), -1);
});

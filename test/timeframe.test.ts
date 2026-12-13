import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BarStore, barView, bucketOf, findGaps } from '../src/core/bars.ts';
import { DerivedSeries, TIMEFRAMES, TimeframeCache, aggregate } from '../src/core/timeframe.ts';
import { Flag } from '../src/core/types.ts';
import type { BarInput, Timeframe } from '../src/core/types.ts';
import { T0, genTicks, mulberry32, referenceBars, snapshot } from './helpers.ts';

const M = 60;
const DERIVED: readonly Timeframe[] = [300, 900, 3600];
const bar = (time: number, p: number, volume?: number): BarInput =>
  volume === undefined
    ? { time, open: p, high: p + 1, low: p - 1, close: p + 0.5 }
    : { time, open: p, high: p + 1, low: p - 1, close: p + 0.5, volume };

test('bucket = floor(t / tf) * tf in UTC, for every timeframe', () => {
  const t = T0 + 3725; // 01:02:05 UTC
  assert.deepEqual(
    TIMEFRAMES.map((tf) => bucketOf(t, tf)),
    [T0 + 3720, T0 + 3600, T0 + 3600, T0 + 3600],
  );
});

test('derived 5m/15m/1h equal a direct tick-level aggregation (with gaps)', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const rnd = mulberry32(seed);
    const ticks = genTicks(rnd, {
      minutes: 240,
      ticks: 300 + Math.floor(rnd() * 700),
      withVolume: seed % 2 === 1,
      skipMinutes: [5, 6, 7, 61, 62, 130, 131, 132, 133],
    });
    const store = new BarStore();
    for (const t of ticks) store.pushTick(t);
    const cache = new TimeframeCache(store);
    assert.deepEqual(snapshot(cache.get(60)), referenceBars(ticks, 60), `1m seed ${seed}`);
    for (const tf of DERIVED) {
      assert.deepEqual(snapshot(cache.get(tf)), referenceBars(ticks, tf), `${tf}s seed ${seed}`);
    }
  }
});

test('incremental cache == from-scratch aggregation after every kind of change', () => {
  const rnd = mulberry32(42);
  const store = new BarStore({ lateWindowBuckets: 3 });
  store.setHistory(Array.from({ length: 500 }, (_, i) => bar(T0 + i * M, 100 + (i % 13), i % 3 === 0 ? undefined : i)));
  const cache = new TimeframeCache(store);
  const check = (what: string) => {
    for (const tf of DERIVED) {
      assert.deepEqual(snapshot(cache.get(tf), true), snapshot(aggregate(store, tf), true), `${what} @ ${tf}s`);
    }
  };
  check('initial');

  let seq = 0;
  let now = T0 + 500 * M;
  for (let step = 0; step < 2000; step++) {
    const r = rnd();
    if (r < 0.7) {
      now += Math.floor(rnd() * 20);
      store.pushTick({ time: now, price: 100 + rnd() * 10, seq: ++seq });
      check(`tick ${step}`);
    } else if (r < 0.85) {
      store.pushTick({ time: now - Math.floor(rnd() * 6) * M, price: 90 + rnd() * 30, seq: ++seq, volume: 1 });
      check(`late tick ${step}`);
    } else if (r < 0.95) {
      store.pushBar(bar(bucketOf(now - Math.floor(rnd() * 400) * M, M), 50 + rnd() * 100, 3));
      check(`pushBar ${step}`);
    } else {
      store.pushTick({ time: now, price: 100, seq: seq }); // a duplicate: no change
      check(`duplicate ${step}`);
    }
  }
  const first = store.time[0]!;
  store.prependHistory(Array.from({ length: 300 }, (_, i) => bar(first - (i + 1) * M, 80 + (i % 7))));
  check('prependHistory');
  store.setHistory(Array.from({ length: 200 }, (_, i) => bar(T0 + i * 2 * M, 70 + (i % 5))));
  check('setHistory');
});

test('a tick on the last bar re-scans at most tf/60 base bars', () => {
  const store = new BarStore();
  store.setHistory(Array.from({ length: 5000 }, (_, i) => bar(T0 + i * M, 100)));
  const cache = new TimeframeCache(store);
  for (const tf of DERIVED) cache.get(tf);
  for (const tf of DERIVED) assert.equal(cache.derived(tf)!.lastSyncScanned, 5000, 'first build is full');

  store.pushTick({ time: T0 + 4999 * M + 30, price: 101, seq: 1 });
  for (const tf of DERIVED) {
    cache.get(tf);
    const scanned = cache.derived(tf)!.lastSyncScanned;
    assert.ok(scanned >= 1 && scanned <= tf / 60, `${tf}s scanned ${scanned}`);
  }
  // Nothing changed → nothing scanned.
  for (const tf of DERIVED) {
    cache.get(tf);
    assert.equal(cache.derived(tf)!.lastSyncScanned, 0);
  }
});

test('derived volume: sum of known values; all unknown stays NaN (D32)', () => {
  const store = new BarStore();
  store.setHistory([bar(T0, 1), bar(T0 + M, 1), bar(T0 + 5 * M, 1, 2), bar(T0 + 6 * M, 1), bar(T0 + 7 * M, 1, 3)]);
  const d = new TimeframeCache(store).get(300);
  assert.equal(d.length, 2);
  assert.ok(Number.isNaN(d.volume[0]));
  assert.equal(barView(d, 0)!.volume, null);
  assert.equal(d.volume[1], 5);
});

test('derived provenance: the forming bar is "open"; late fixes show through', () => {
  const store = new BarStore();
  store.setHistory(Array.from({ length: 30 }, (_, i) => bar(T0 + i * M, 100)));
  store.pushTick({ time: T0 + 28 * M, price: 120, seq: 1 }); // late-fixed (lag 1)
  store.pushTick({ time: T0 + 30 * M, price: 101, seq: 2 }); // new forming bar
  const d = new TimeframeCache(store).get(300);
  const last = d.length - 1;
  assert.equal(barView(d, last)!.provenance, 'open');
  for (let i = 0; i < last; i++) assert.equal(d.flags[i]! & Flag.OPEN, 0);
  assert.equal(barView(d, last - 1)!.provenance, 'late-fixed');
  assert.equal(barView(d, last - 1)!.high, 120);
  assert.equal(barView(d, 0)!.provenance, 'history');
});

test('a missing hour is a gap on the 1h series', () => {
  const H = 3600;
  const store = new BarStore();
  store.setHistory([bar(T0, 1), bar(T0 + 30 * M, 1), bar(T0 + 2 * H, 1), bar(T0 + 2 * H + M, 1)]);
  const d = new TimeframeCache(store).get(3600);
  assert.deepEqual(snapshot(d).time, [T0, T0 + 2 * H]);
  assert.deepEqual(findGaps(d), [0]);
  assert.deepEqual(findGaps(store), [0, 1]);
});

test('get(60) is the store itself; a bad timeframe is rejected', () => {
  const store = new BarStore();
  assert.equal(new TimeframeCache(store).get(60), store);
  assert.throws(() => new DerivedSeries(store, 90), RangeError);
});

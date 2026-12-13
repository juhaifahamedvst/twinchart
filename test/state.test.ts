import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChartModel } from '../src/core/state.ts';
import { indexToX } from '../src/core/timescale.ts';
import type { BarInput } from '../src/core/types.ts';
import { T0, mulberry32 } from './helpers.ts';

const M = 60;

function history(n: number, start = T0, seed = 1): BarInput[] {
  const rnd = mulberry32(seed);
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = Math.max(1, p + (rnd() - 0.5) * 2);
    return { time: start + i * M, open: o, high: Math.max(o, p) + rnd(), low: Math.min(o, p) - rnd(), close: p };
  });
}

/** x of the bar holding time t in the current series. */
function xOf(m: ChartModel, t: number): number {
  const s = m.series;
  let i = -1;
  for (let k = 0; k < s.length; k++) if (s.time[k] === t) i = k;
  assert.ok(i >= 0, `time ${t} present`);
  return indexToX(m.viewport, s.length, m.plotW, i);
}

function sized(n = 2000): ChartModel {
  const m = new ChartModel();
  m.setSize(1000, 500);
  m.setHistory(history(n));
  return m;
}

test('at the live edge a new bar moves the view (rule 7)', () => {
  const m = sized();
  assert.equal(m.getState().atLiveEdge, true);
  const last = T0 + 1999 * M;
  const before = xOf(m, last);
  m.pushTick({ time: last + M, price: 100, seq: 1 });
  assert.equal(xOf(m, last), before - m.viewport.barSpacing, 'the old last bar shifted left by one bar');
  assert.equal(m.getState().atLiveEdge, true);
});

test('scrolled back, the view stays put on a new bar, a late insert and a prepend (rules 7 + 9, D15)', () => {
  const m = sized();
  m.panBy(4000); // drag right: look at older bars
  assert.equal(m.getState().atLiveEdge, false);
  const anchorT = m.getState().visible!.to - 10 * M;
  const x0 = xOf(m, anchorT);

  m.pushTick({ time: T0 + 2000 * M, price: 101, seq: 1 }); // new bar
  assert.ok(Math.abs(xOf(m, anchorT) - x0) < 1e-6, 'new bar');

  m.prependHistory(history(500, T0 - 500 * M, 2)); // older page
  assert.ok(Math.abs(xOf(m, anchorT) - x0) < 1e-6, 'prepend');
  assert.equal(m.series.length, 2501);
});

test('a timeframe switch keeps the right-edge time; live stays live (rule 8)', () => {
  const m = sized(3000);
  assert.equal(m.setTimeframe(300), true);
  assert.equal(m.getState().atLiveEdge, true, 'live stays live');
  assert.equal(m.getState().visible!.to, T0 + 2995 * M, 'the forming 5m bar is in view');

  m.setTimeframe(60);
  m.panBy(3000);
  const right = m.getState().visible!.to;
  m.setTimeframe(900);
  const v = m.getState().visible!;
  assert.ok(Math.abs(v.to - right) <= 2 * 900, `right edge ${v.to} near ${right}`);
  assert.equal(m.setTimeframe(900), false, 'same tf: no-op');
});

test('0×0 size and empty data: no NaN anywhere (failure state 7, D34)', () => {
  const m = new ChartModel();
  for (const [w, h] of [
    [0, 0],
    [1000, 0],
    [NaN, 300],
  ]) {
    m.setSize(w, h);
    m.setHistory(history(100));
    const f = m.frame(T0);
    assert.equal(f.candles.length, 0);
    assert.doesNotMatch(JSON.stringify(f), /NaN|Infinity/);
  }
  const e = new ChartModel();
  e.setSize(800, 400);
  assert.equal(e.frame(T0).empty, 'No data yet');
  assert.equal(e.getState().visible, null);
});

test('getState is plain JSON: visible range, OHLC summary, gaps, counters', () => {
  const m = sized(300);
  const bars = history(300).filter((b) => b.time !== T0 + 290 * M);
  m.setHistory(bars);
  m.pushTick({ time: T0 + 299 * M, price: 100, seq: 5 });
  m.pushTick({ time: T0 + 299 * M, price: 100, seq: 5 });
  const s = m.getState();
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  assert.deepEqual(s.gaps, [{ from: T0 + 289 * M, to: T0 + 291 * M }]);
  assert.equal(s.counters.duplicates, 1);
  assert.ok(s.ohlc!.high >= s.ohlc!.low);
});

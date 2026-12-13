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

test('switching the timeframe and back returns to the same candles (rule 8, D76)', () => {
  // From a few bars back to far back, at odd minutes.
  for (const dx of [80, 400, 3000, 3208, 5000]) {
    for (const route of [[3600, 60], [300, 60], [300, 900, 3600, 60], [3600, 300, 60]] as const) {
      const m = sized(5000);
      m.frame(T0);
      m.panBy(dx);
      assert.equal(m.getState().atLiveEdge, false);
      const t = m.getState().visible!.to - 5 * M;
      const x = xOf(m, t);
      let seq = 0;
      for (const tf of route) {
        m.setTimeframe(tf);
        m.frame(T0); // a paint may change the axis width
        m.pushTick({ time: T0 + 4999 * M + 1, price: 100, seq: ++seq }); // live ticks keep coming
      }
      m.prependHistory(history(300, T0 - 300 * M, 2)); // and older pages
      assert.ok(Math.abs(xOf(m, t) - x) < 1e-6, `dx=${dx} via ${route.join(',')}: moved ${(xOf(m, t) - x) / 8} bars`);
    }
  }
});

test('after a pan, a zoom or Live on the other timeframe, the new place counts, not the old one (D76)', () => {
  const back = (act: (m: ChartModel) => void): number => {
    const m = sized(5000);
    m.panBy(3208);
    m.setTimeframe(300);
    act(m);
    m.setTimeframe(60);
    return m.getState().visible!.to;
  };
  const same = back(() => {});
  assert.ok(back((m) => m.panBy(400)) < same - 100 * M, 'a pan on 5m moves the 1m view');
  assert.ok(back((m) => m.goLive()) === T0 + 4999 * M, 'Live stays live');
  assert.ok(back((m) => m.zoomAt(300, 2)) !== same, 'a zoom counts too');
  // Anchored at the crosshair, the last hour can be on screen = the live edge. The view then follows a new hour,
  // so going back to 1m stays live instead of jumping to the old place.
  const m = sized(5000);
  m.panBy(80);
  m.setCrosshair(300, 100);
  m.setTimeframe(3600);
  assert.equal(m.getState().atLiveEdge, true);
  m.pushTick({ time: T0 + 5040 * M, price: 100, seq: 1 }); // the next hour starts
  m.setTimeframe(60);
  assert.equal(m.getState().atLiveEdge, true);
  // The crosshair picks its own candle on the way back.
  const c = sized(5000);
  c.panBy(3208);
  c.setTimeframe(3600);
  c.setCrosshair(700, 100); // the 84 one-hour candles sit on the right part of the plot
  const hour = c.crosshairInfo()!.time;
  c.setTimeframe(60);
  assert.ok(Math.abs(xOf(c, hour) - 700) <= 8, 'the hour under the crosshair stays under it');
});

/** Ways a container disappears: `display:none` at once, or a panel that closes with an animation. */
const HIDES = [[[0, 0]], [[400, 500], [100, 500], [12, 500], [0, 0]], [[1000, 200], [1000, 0]]] as const;

test('a hidden chart keeps its place: new minutes while hidden do not move the view (failure state 7, D15, D82)', () => {
  for (const steps of HIDES) {
    const m = sized();
    m.frame(T0);
    m.panBy(4000);
    const before = m.getState().visible!;
    const x = xOf(m, before.to);
    for (const [w, h] of steps) m.setSize(w, h);
    for (let i = 0; i < 10; i++) m.pushTick({ time: T0 + (2000 + i) * M, price: 100, seq: i + 1 });
    m.prependHistory(history(300, T0 - 300 * M, 2));
    m.setSize(1000, 500);
    assert.deepEqual(m.getState().visible, before, `hidden via ${JSON.stringify(steps)}`);
    assert.ok(Math.abs(xOf(m, before.to) - x) < 1e-6, 'the same pixels');
  }
});

test('a timeframe switch while hidden lands where a visible one does (rule 8, D82)', () => {
  const run = (steps: readonly (readonly [number, number])[]) => {
    const m = sized();
    m.frame(T0);
    m.panBy(4000);
    for (const [w, h] of steps) m.setSize(w, h);
    m.setTimeframe(3600);
    m.setSize(1000, 500);
    return m.getState().visible;
  };
  const shown = run([]);
  assert.ok(shown!.bars > 20, `${shown!.bars} hours in view`);
  for (const steps of HIDES) assert.deepEqual(run(steps), shown, `hidden via ${JSON.stringify(steps)}`);
});

test('a chart created hidden shows the live edge once it gets a size (D82)', () => {
  for (const [w, h] of [[0, 0], [12, 500]] as const) {
    const m = new ChartModel();
    m.setSize(w, h);
    m.setHistory(history(2000));
    m.setSize(1000, 500);
    assert.deepEqual(m.getState().visible, sized().getState().visible);
    assert.equal(m.getState().atLiveEdge, true);
    m.setSize(600, 300); // a normal resize still works
    assert.equal(m.frame(T0).width, 600);
  }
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

test('crosshairChange: a tick on the hovered bar is a change, the same bar again is not (D86)', () => {
  const m = sized();
  const last = T0 + 1999 * M;
  assert.equal(m.crosshairChange(), undefined, 'no crosshair yet: nothing to report');
  m.setCrosshair(xOf(m, last), 100);
  const first = m.crosshairChange();
  assert.equal(first?.time, last);
  assert.equal(m.crosshairChange(), undefined, 'a redraw without new data');
  m.setCrosshair(xOf(m, last) + 1, 120);
  assert.equal(m.crosshairChange(), undefined, 'the mouse moved inside the same bar');
  m.pushTick({ time: last + 5, price: 500, seq: 1 }); // the mouse rests on the forming candle
  assert.equal(m.crosshairChange()?.bar?.close, 500, 'the readout of the app must follow');
  m.setHistory(history(2000, T0, 7)); // another symbol, the same minute under the mouse
  const other = m.crosshairChange();
  assert.equal(other?.time, last);
  assert.notEqual(other?.bar?.close, 500);
  m.clearCrosshair();
  assert.equal(m.crosshairChange(), null);
  assert.equal(m.crosshairChange(), undefined, 'null only once');
});

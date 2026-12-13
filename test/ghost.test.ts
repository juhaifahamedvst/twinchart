// F2 HTF ghost candle: the higher-timeframe candle drawn faintly behind the candles (D11, D63).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChartModel } from '../src/core/state.ts';
import { priceDecimals } from '../src/core/frame.ts';
import { formatPrice, priceToY } from '../src/core/pricescale.ts';
import { aggregate } from '../src/core/timeframe.ts';
import { indexToX } from '../src/core/timescale.ts';
import type { BarInput, ChartOptions } from '../src/core/types.ts';
import { T0, mulberry32 } from './helpers.ts';

const M = 60;
const H = 3600;

/** n one-minute bars from T0 (a whole hour), with an optional spike at bar `spike`. */
function history(n: number, spike = -1): BarInput[] {
  const rnd = mulberry32(7);
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = Math.max(1, p + (rnd() - 0.5) * 2);
    const high = i === spike ? 1000 : Math.max(o, p) + rnd();
    return { time: T0 + i * M, open: o, high, low: Math.min(o, p) - rnd(), close: p };
  });
}

function model(n: number, opts: ChartOptions = {}, spike = -1): ChartModel {
  const m = new ChartModel(opts);
  m.setSize(1000, 500);
  m.setHistory(history(n, spike));
  return m;
}

const X = (m: ChartModel, i: number): number => indexToX(m.viewport, m.series.length, m.plotW, i);

test('ghost bars carry the 1h OHLC of aggregate() and span exactly their hour', () => {
  const m = model(600);
  const done = T0 + 600 * M + H; // every hour is over: no forming ghost
  const f = m.frame(done);
  const range = m.getState().priceRange!;
  const g = aggregate(m.series, H);
  const sp = m.viewport.barSpacing;
  assert.ok(f.ghost.length >= 2, `${f.ghost.length} ghosts`);
  const first = Math.floor((m.getState().visible!.from - T0) / H);
  f.ghost.forEach((gv, j) => {
    const k = first + j;
    const Y = (p: number): number => priceToY(range, f.plotH, p);
    assert.equal(gv.oY, Y(g.open[k]!));
    assert.equal(gv.hY, Y(g.high[k]!));
    assert.equal(gv.lY, Y(g.low[k]!));
    assert.equal(gv.cY, Y(g.close[k]!));
    assert.equal(gv.up, g.close[k]! >= g.open[k]!);
    assert.equal(gv.forming, false);
    const i1 = k * 60;
    const i2 = Math.min(599, k * 60 + 59);
    assert.ok(Math.abs(gv.x1 - (X(m, i1) - sp / 2)) < 1e-9);
    assert.ok(Math.abs(gv.x2 - (X(m, i2) + sp / 2)) < 1e-9);
  });
});

test('the forming ghost reaches to the end of its hour (how much of the hour is left)', () => {
  const m = model(570); // the last hour has 30 of its 60 minutes
  const now = T0 + 570 * M; // 9:30, inside the last hour
  const f = m.frame(now);
  const last = f.ghost.at(-1)!;
  assert.equal(last.forming, true);
  const sp = m.viewport.barSpacing;
  assert.ok(Math.abs(last.x2 - (X(m, 569) + 30 * sp + sp / 2)) < 1e-9, `x2 ${last.x2}`);
  assert.ok(f.ghost.slice(0, -1).every((g) => !g.forming));
  assert.match(f.ghostLegend!.text, /^1h  O [\d.]+  H [\d.]+  L [\d.]+  C [\d.]+  · forming$/);
});

test('the ghost never changes the autoscale (rule 10, D20)', () => {
  const now = T0 + 600 * M + H;
  const on = model(570, {}, 421); // a spike in a ghost hour, but off-screen as a candle
  const off = model(570, { htfGhost: null }, 421);
  const fOn = on.frame(now);
  const fOff = off.frame(now);
  assert.ok(on.getState().visible!.from > T0 + 421 * M, 'the spike candle is off-screen');
  assert.deepEqual(on.getState().priceRange, off.getState().priceRange);
  assert.deepEqual(fOn.candles, fOff.candles);
  assert.equal(fOff.ghost.length, 0);
  assert.ok(fOn.ghost.some((g) => g.hY < 0), 'the spiky ghost wick runs off the top (clipped, not rescaled)');
});

test('ghost only above the current timeframe; null = off; setOptions switches it live', () => {
  const now = T0 + 600 * M + H;
  const m = model(600);
  assert.ok(m.frame(now).ghost.length > 0);
  m.setTimeframe(300);
  assert.ok(m.frame(now).ghost.length > 0, '1h ghost behind 5m candles');
  m.setTimeframe(3600);
  assert.equal(m.frame(now).ghost.length, 0);
  assert.equal(m.frame(now).ghostLegend, null);
  m.setTimeframe(60);
  m.setOptions({ htfGhost: 900 });
  const f = m.frame(now);
  assert.match(f.ghostLegend!.text, /^15m  O .* · closed$/);
  assert.ok(f.ghost.every((g) => Math.abs(g.x2 - g.x1 - 15 * m.viewport.barSpacing) < 1e-9));
  m.setOptions({ htfGhost: null });
  assert.equal(m.frame(now).ghost.length, 0);
  m.setOptions({ htfGhost: 7200 as never }); // not a timeframe → off, never a crash
  assert.equal(m.frame(now).ghost.length, 0);
});

test('the ghost legend follows the crosshair bar', () => {
  const m = model(600);
  const now = T0 + 600 * M + H;
  m.frame(now);
  const i = 540; // the first minute of hour 9
  m.setCrosshair(X(m, i), 100);
  const f = m.frame(now);
  const g = aggregate(m.series, H);
  assert.equal(f.crosshair!.time, T0 + i * M);
  const dec = priceDecimals(m.series.close[599]!);
  assert.ok(f.ghostLegend!.text.includes(`O ${formatPrice(g.open[9]!, dec)}  H ${formatPrice(g.high[9]!, dec)}`), f.ghostLegend!.text);
});

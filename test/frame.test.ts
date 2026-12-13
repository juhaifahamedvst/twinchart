import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChartModel } from '../src/core/state.ts';
import type { RenderModel } from '../src/core/frame.ts';
import type { BarInput } from '../src/core/types.ts';
import { T0, mulberry32 } from './helpers.ts';

const M = 60;

function finiteEverywhere(x: unknown, path = 'model'): void {
  if (typeof x === 'number') assert.ok(Number.isFinite(x), `${path} = ${x}`);
  else if (Array.isArray(x)) x.forEach((v, i) => finiteEverywhere(v, `${path}[${i}]`));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) finiteEverywhere(v, `${path}.${k}`);
}

function bars(n: number, flat: boolean, seed: number): BarInput[] {
  const rnd = mulberry32(seed);
  let p = 90000;
  return Array.from({ length: n }, (_, i) => {
    if (flat) return { time: T0 + i * M, open: 200, high: 200, low: 200, close: 200 };
    const o = p;
    p += (rnd() - 0.5) * 50;
    return { time: T0 + i * M, open: o, high: Math.max(o, p) + rnd() * 10, low: Math.min(o, p) - rnd() * 10, close: p };
  });
}

test('every number in the RenderModel is finite, in random states', () => {
  const rnd = mulberry32(3);
  for (let k = 0; k < 300; k++) {
    const m = new ChartModel({ timeframe: ([60, 300, 900, 3600] as const)[k % 4] });
    m.setSize([0, 1, 300, 1200][k % 4]!, [0, 30, 200, 700][(k >> 2) % 4]!);
    const n = [0, 1, 50, 3000][(k >> 4) % 4]!;
    m.setHistory(bars(n, k % 3 === 0, k));
    for (let g = 0; g < 5; g++) {
      const r = rnd();
      if (r < 0.3) m.zoomAt(rnd() * 1200, rnd() < 0.5 ? 50 : 0.02);
      else if (r < 0.6) m.panBy((rnd() - 0.5) * 20000);
      else m.setCrosshair(rnd() * 1200, rnd() * 700);
      finiteEverywhere(m.frame(T0), `k=${k} g=${g}`);
    }
  }
});

test('only the visible slice becomes render data (hygiene)', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(bars(5000, false, 1));
  const f: RenderModel = m.frame(T0);
  assert.equal(f.candles.length, m.getState().visible!.bars);
  assert.ok(f.candles.length < 200, `${f.candles.length} candles drawn of 5000`);
  for (const c of f.candles) assert.ok(c.x > -m.viewport.barSpacing && c.x < f.plotW + m.viewport.barSpacing);
});

test('a gap marker sits between the two bars around the hole', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(bars(200, false, 2).filter((b) => b.time < T0 + 190 * M || b.time > T0 + 192 * M));
  const f = m.frame(T0);
  assert.equal(f.gaps.length, 1);
  const xs = f.candles.map((c) => c.x);
  const gx = f.gaps[0]!.x;
  const left = Math.max(...xs.filter((x) => x < gx));
  const right = Math.min(...xs.filter((x) => x > gx));
  assert.ok(Math.abs(gx - (left + right) / 2) < 1e-9);
});

test('crosshair snaps to a bar and the legend says n/a for unknown volume (D32)', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(bars(300, false, 4));
  m.setCrosshair(400.3, 100);
  const f = m.frame(T0);
  assert.ok(f.crosshair);
  assert.ok(f.candles.some((c) => c.x === f.crosshair!.x), 'snapped to a candle center');
  assert.match(f.legend!.text, /V n\/a/);
  assert.equal(m.crosshairInfo()!.time, f.crosshair!.time);
});

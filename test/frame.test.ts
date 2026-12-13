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

/** Weekday sessions of 390 one-minute bars, 14:30-21:00 UTC, like a US stock. */
function sessions(days: number): BarInput[] {
  const out: BarInput[] = [];
  for (let d = 0; d < days; d++) {
    const day = T0 + d * 86400;
    const wd = new Date(day * 1000).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    for (let i = 0; i < 390; i++) out.push({ time: day + 52200 + i * M, open: 230, high: 231, low: 229, close: 230.5 });
  }
  return out;
}

const labelGaps = (f: RenderModel): number[] => f.timeLabels.slice(1).map((l, i) => l.x - f.timeLabels[i]!.x);

test('time labels never overlap, also when nights and weekends have no bars (D73)', () => {
  const data = sessions(70);
  for (const w of [390, 1200]) {
    for (const timeframe of [60, 300, 900, 3600] as const) {
      const m = new ChartModel({ timeframe, timeZone: 'UTC' });
      m.setSize(w, 500);
      m.setHistory(data);
      for (let z = 0; z < 8; z++) {
        for (let p = 0; p < 6; p++) {
          const f = m.frame(T0);
          const min = Math.min(Infinity, ...labelGaps(f));
          assert.ok(min >= 56, `w=${w} tf=${timeframe} zoom=${z} pan=${p}: ${min.toFixed(1)} px apart`);
          assert.ok(f.timeLabels.length > 0 || f.candles.length < 60, `w=${w} tf=${timeframe} zoom=${z} pan=${p}: no label`);
          m.panBy(37);
        }
        m.goLive();
        m.zoomAt(w - 64, 0.8);
      }
    }
  }
});

test('time labels do not jump while panning over sessions (D73)', () => {
  for (const [timeframe, zoom] of [[900, 0.25], [3600, 0.41], [3600, 0.64]] as const) {
    const m = new ChartModel({ timeframe, timeZone: 'UTC' });
    m.setSize(1200, 500);
    m.setHistory(sessions(70));
    m.frame(T0); // settles the axis width
    m.zoomAt(1200 - 64, zoom);
    const sp = m.viewport.barSpacing;
    let prev = m.frame(T0).timeLabels;
    for (let p = 0; p < 60; p++) {
      m.panBy(sp); // one bar: every label moves right by `sp` and nothing else changes
      const next = m.frame(T0).timeLabels;
      for (const l of prev) {
        if (l.x < 80 || l.x > 1050) continue; // labels may enter and leave at the edges
        assert.ok(next.some((n) => Math.abs(n.x - l.x - sp) < 0.01), `tf=${timeframe} zoom=${zoom} pan=${p}: "${l.label}" jumped`);
      }
      prev = next;
    }
  }
});

test('a hole next to a label boundary does not put two labels on top of each other (D73)', () => {
  const m = new ChartModel({ timeZone: 'UTC' });
  m.setSize(1200, 500);
  // 15-min labels; 03:00-03:13 is missing, so the 03:00 label sits on 03:14, one bar before the 03:15 label.
  m.setHistory(bars(240, false, 5).filter((b) => b.time < T0 + 180 * M || b.time >= T0 + 194 * M));
  const gaps = labelGaps(m.frame(T0));
  assert.ok(gaps.length > 3 && Math.min(...gaps) >= 56, gaps.join(' '));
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

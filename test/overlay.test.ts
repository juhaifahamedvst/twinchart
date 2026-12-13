// The overlay painter (legend, ghost legend, badge, counters) on a fake 2D context that records what it draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChartModel } from '../src/core/state.ts';
import { layoutPills, pillHeight } from '../src/render/text.ts';
import { T0 } from './helpers.ts';

const M = 60;
const CH = 6.6; // 12 px Consolas, measured in Chrome

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** BTC/USD has no volume ("n/a"), AAPL has one. */
async function paint(width: number, cross: boolean, price = 47740.85, volume?: number) {
  const m = new ChartModel({ timeZone: 'UTC' });
  m.setSize(width, 340);
  const bars = Array.from({ length: 300 }, (_, i) => ({ time: T0 + i * M, open: price, high: price + 9, low: price - 9, close: price + 1, volume }));
  m.setHistory(bars);
  const now = T0 + 300 * M;
  m.setFeed({ state: 'live' }, now);
  if (cross) m.setCrosshair(100, 250);
  const frame = m.frame(now);
  const texts: { s: string; x: number; y: number }[] = [];
  const boxes: Box[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_t, k) => {
      if (k === 'measureText') return (s: string) => ({ width: s.length * CH });
      if (k === 'fillText') return (s: string, x: number, y: number) => void texts.push({ s, x, y });
      if (k === 'fillRect') return (x: number, y: number, w: number, h: number) => void (x < frame.plotW && y < frame.plotH && boxes.push({ x, y, w, h }));
      return () => {};
    },
    set: () => true,
  });
  const path: string = '../src/render/canvas.ts'; // not a literal: this test project has no DOM types
  const { drawOverlay } = await import(path);
  const { DEFAULT_THEME } = await import('../src/render/theme.ts');
  drawOverlay(ctx, frame, DEFAULT_THEME, 1);
  return { frame, all: texts.map((t) => t.s).join('  '), texts, boxes, bottom: Math.max(...boxes.map((b) => b.y + b.h)) };
}

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('on a phone the legend leaves the candles visible: one compact box, and the ghost text only with the crosshair (D79)', async () => {
  for (const [width, price, volume, max] of [[370, 47740.85, undefined, 70], [340, 338.45, 1014179, 90]] as const) {
    const p = await paint(width, false, price, volume);
    for (const v of ['O ', 'H ', 'L ', 'C ', 'V ', '· history', 'live']) assert.ok(p.all.includes(v), `${v} is shown`);
    assert.ok(!p.all.includes('1h  O'), 'no ghost text');
    assert.ok(p.bottom <= max, `${width} px: the text ends at y=${p.bottom}, want <= ${max}`);
    const c = await paint(width, true, price, volume);
    assert.ok(c.all.includes('1h  O'), 'a long-press shows the ghost text');
    for (const q of [p, c]) {
      for (const [i, a] of q.boxes.entries()) {
        assert.ok(a.x >= 0 && a.x + a.w <= q.frame.plotW, `box ${i} inside the plot`);
        for (const b of q.boxes.slice(i + 1)) assert.ok(!overlap(a, b), 'boxes never cover each other');
      }
      for (const t of q.texts) if (t.x < q.frame.plotW && t.y < q.frame.plotH) assert.ok(t.x + t.s.length * CH <= q.frame.plotW, `"${t.s}" fits`);
    }
  }
});

test('on a wide chart nothing changes: both legends on their own row, the badge at the top right (D79)', async () => {
  const p = await paint(1200, false);
  assert.deepEqual(p.boxes.map((b) => [b.y, b.h]), [[4, 20], [28, 20], [4, 20]]);
  assert.ok(p.all.includes('1h  O'));
  assert.equal(p.boxes[2]!.x + p.boxes[2]!.w, p.frame.plotW - 4);
});

test('layoutPills: a badge that does not fit beside a legend goes below it; heights count', () => {
  assert.equal(pillHeight(1), 20);
  assert.equal(pillHeight(3), 52);
  const row = (w: number, lines = 1) => ({ w, h: pillHeight(lines) });
  assert.deepEqual(layoutPills([row(500), row(400)], [row(60), row(80)], 1000), { left: [4, 28], right: [4, 28] });
  assert.deepEqual(layoutPills([row(500), row(400)], [row(560)], 1000), { left: [4, 28], right: [28] }, 'beside the shorter row');
  assert.deepEqual(layoutPills([row(280, 2)], [row(60), row(60)], 300), { left: [4], right: [44, 68] }, 'below a 2-line box');
  assert.deepEqual(layoutPills([], [row(100)], 300), { left: [], right: [4] });
});

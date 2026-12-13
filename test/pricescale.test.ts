import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BarStore } from '../src/core/bars.ts';
import { axisWidth, fitRange, nextRange, niceTicks, priceToY } from '../src/core/pricescale.ts';
import { T0 } from './helpers.ts';

const flat = (n: number, p: number): BarStore => {
  const s = new BarStore();
  s.setHistory(Array.from({ length: n }, (_, i) => ({ time: T0 + i * 60, open: p, high: p, low: p, close: p })));
  return s;
};

test('D34: 0 bars → null range, no math', () => {
  assert.equal(fitRange(new BarStore(), 0, -1), null);
  assert.equal(fitRange(new BarStore(), 0, 10), null);
});

for (const [name, n, p] of [
  ['1 flat bar at 200.0', 1, 200],
  ['50 identical flat bars', 50, 200],
  ['price 0', 3, 0],
] as const) {
  test(`D34: ${name} → finite Y and labels`, () => {
    const r = fitRange(flat(n, p), 0, n - 1)!;
    assert.ok(r.max > r.min, 'a non-zero span');
    if (p === 0) assert.deepEqual(r, { min: -1, max: 1 });
    else assert.ok(Math.abs(r.max - p - p * 0.005) < 1e-9);
    for (const y of [priceToY(r, 400, p), priceToY(r, 400, r.min), priceToY(r, 400, r.max)]) assert.ok(Number.isFinite(y));
    const t = niceTicks(r.min, r.max, 8);
    assert.ok(t.values.length >= 2);
    for (const v of t.values) assert.ok(Number.isFinite(v) && v >= r.min - 1e-9 && v <= r.max + 1e-9);
  });
}

test('niceTicks: increasing, nice steps, sane decimals', () => {
  for (const [lo, hi, dec] of [
    [90000, 91000, 0],
    [1.0512, 1.0598, 3],
    [199.2, 201.7, 1],
  ] as const) {
    const t = niceTicks(lo, hi, 8);
    assert.ok(t.values.length >= 3 && t.values.length <= 12, `${lo}: ${t.values.length}`);
    for (let i = 1; i < t.values.length; i++) assert.ok(t.values[i]! > t.values[i - 1]!);
    assert.equal(t.decimals, dec, `${lo}..${hi}`);
  }
  assert.deepEqual(niceTicks(5, 5, 8).values, []);
  assert.deepEqual(niceTicks(NaN, 5, 8).values, []);
});

test('autoscale expands at once and shrinks lazily (rule 10)', () => {
  const prev = { min: 100, max: 200 };
  assert.deepEqual(nextRange(prev, { min: 90, max: 200 }), { min: 90, max: 200 }); // expand now
  assert.deepEqual(nextRange(prev, { min: 110, max: 190 }), prev); // 80% inside: keep
  assert.deepEqual(nextRange(prev, { min: 140, max: 160 }), { min: 140, max: 160 }); // 20%: shrink
  assert.equal(nextRange(prev, null), null);
});

test('axis width: grows at once, shrinks only after 2 chars (D21)', () => {
  const w1 = axisWidth(0, ['100.50']);
  const w2 = axisWidth(w1, ['1000.50']);
  assert.ok(w2 > w1);
  assert.equal(axisWidth(w2, ['100.50']), w2, 'one char narrower: keep');
  assert.ok(axisWidth(w2, ['9.5']) < w2, 'three chars narrower: shrink');
});

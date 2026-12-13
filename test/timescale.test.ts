import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_SPACING,
  MIN_SPACING,
  clampViewport,
  indexToX,
  panBy,
  pinch,
  visibleRange,
  xToIndex,
  zoomAt,
} from '../src/core/timescale.ts';
import type { Viewport } from '../src/core/timescale.ts';
import { mulberry32 } from './helpers.ts';

const close = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

test('indexToX and xToIndex are inverses', () => {
  const rnd = mulberry32(7);
  for (let k = 0; k < 500; k++) {
    const vp: Viewport = { barSpacing: 2 + rnd() * 48, rightOffset: -100 + rnd() * 200 };
    const n = 1 + Math.floor(rnd() * 5000);
    const w = 100 + rnd() * 2000;
    const i = rnd() * n;
    assert.ok(close(xToIndex(vp, n, w, indexToX(vp, n, w, i)), i));
  }
});

test('zoomAt keeps the bar under the cursor exactly under the cursor', () => {
  const rnd = mulberry32(11);
  let checked = 0;
  for (let k = 0; k < 500; k++) {
    const n = 500 + Math.floor(rnd() * 4000);
    const w = 400 + rnd() * 1200;
    const vp = clampViewport({ barSpacing: 4 + rnd() * 30, rightOffset: -50 + rnd() * 60 }, n, w);
    const x = rnd() * w;
    const factor = 0.7 + rnd() * 0.6;
    const before = xToIndex(vp, n, w, x);
    const next = zoomAt(vp, n, w, x, factor);
    const unclamped = vp.barSpacing * factor;
    if (unclamped < MIN_SPACING || unclamped > MAX_SPACING) continue;
    if (next.rightOffset !== clampViewport(next, n, w).rightOffset) continue;
    assert.ok(close(xToIndex(next, n, w, x), before, 1e-9), `k=${k}`);
    checked++;
  }
  assert.ok(checked > 300, `checked ${checked}`);
});

test('pinch out then back in returns the same spacing (symmetric, D19)', () => {
  const n = 3000;
  const w = 800;
  const vp: Viewport = { barSpacing: 8, rightOffset: -20 };
  const out = pinch(vp, n, w, 400, 100, 160);
  assert.ok(close(out.barSpacing, 8 * 1.6));
  const back = pinch(out, n, w, 400, 160, 100);
  assert.ok(close(back.barSpacing, 8));
  assert.ok(close(back.rightOffset, vp.rightOffset, 1e-9));
});

test('panBy moves the content with the finger by dx / barSpacing bars', () => {
  const vp: Viewport = { barSpacing: 10, rightOffset: -100 };
  const p = panBy(vp, 5000, 1000, 50);
  assert.equal(p.rightOffset, -105); // drag right: older bars come into view
  assert.equal(indexToX(p, 5000, 1000, 4000) - indexToX(vp, 5000, 1000, 4000), 50);
});

test('clamps: spacing within [2, 50], bars always on screen', () => {
  const n = 1000;
  const w = 800;
  assert.equal(zoomAt({ barSpacing: 8, rightOffset: 5 }, n, w, 400, 1000).barSpacing, MAX_SPACING);
  assert.equal(zoomAt({ barSpacing: 8, rightOffset: 5 }, n, w, 400, 0.0001).barSpacing, MIN_SPACING);
  const farLeft = panBy({ barSpacing: 8, rightOffset: 5 }, n, w, 1e9);
  assert.ok(visibleRange(farLeft, n, w)!.to >= 1);
  const farRight = panBy({ barSpacing: 8, rightOffset: 5 }, n, w, -1e9);
  assert.ok(visibleRange(farRight, n, w)!.from <= n - 2);
  const bad = clampViewport({ barSpacing: NaN, rightOffset: Infinity }, n, w);
  assert.ok(Number.isFinite(bad.barSpacing) && Number.isFinite(bad.rightOffset));
});

test('visibleRange covers exactly the bars on screen', () => {
  const vp: Viewport = { barSpacing: 10, rightOffset: 0 };
  const r = visibleRange(vp, 1000, 800)!;
  assert.equal(r.to, 999);
  assert.ok(indexToX(vp, 1000, 800, r.from) <= 5 && indexToX(vp, 1000, 800, r.from + 1) > 0);
  assert.equal(visibleRange(vp, 0, 800), null);
  assert.equal(visibleRange(vp, 10, 0), null);
});

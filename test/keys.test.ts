// Keyboard map (D66): pure, so it runs here; the web layer only forwards the action to the same model calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChartModel } from '../src/core/state.ts';
import type { BarInput } from '../src/core/types.ts';
import { KEY_ZOOM, keyAction, type KeyLike } from '../src/platform/keys.ts';
import { T0 } from './helpers.ts';

function k(key: string, mods: Partial<KeyLike> = {}, plotW = 800) {
  return keyAction({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods }, plotW);
}

test('keys: arrows pan 10% of the plot (Shift: 50%)', () => {
  assert.deepEqual(k('ArrowLeft'), { type: 'pan', dx: 80 });
  assert.deepEqual(k('ArrowRight'), { type: 'pan', dx: -80 });
  assert.deepEqual(k('ArrowLeft', { shiftKey: true }), { type: 'pan', dx: 400 });
  assert.deepEqual(k('ArrowRight', {}, 0), { type: 'pan', dx: -0.1 }, 'a 0-wide plot still gives a finite step');
});

test('keys: up / + / = zoom in, down / - / _ zoom out, by the same step both ways', () => {
  for (const key of ['ArrowUp', '+', '=']) assert.deepEqual(k(key), { type: 'zoom', factor: KEY_ZOOM });
  for (const key of ['ArrowDown', '-', '_']) assert.deepEqual(k(key), { type: 'zoom', factor: 1 / KEY_ZOOM });
});

test('keys: F fits, End goes live, Escape hides the crosshair', () => {
  assert.deepEqual(k('f'), { type: 'fit' });
  assert.deepEqual(k('F', { shiftKey: true }), { type: 'fit' });
  assert.deepEqual(k('End'), { type: 'live' });
  assert.deepEqual(k('Escape'), { type: 'leave' });
});

test('keys: other keys and browser shortcuts (Ctrl/Cmd/Alt) are left alone', () => {
  for (const key of ['a', 'Tab', 'Enter', ' ', 'Home', 'PageUp']) assert.equal(k(key), null, key);
  assert.equal(k('f', { ctrlKey: true }), null, 'Ctrl+F is find');
  assert.equal(k('-', { ctrlKey: true }), null, 'Ctrl+- is page zoom');
  assert.equal(k('=', { metaKey: true }), null, 'Cmd+= is page zoom');
  assert.equal(k('ArrowLeft', { altKey: true }), null, 'Alt+Left is browser back');
});

test('keys on a real model: Left shows older bars, End comes back to live', () => {
  const bars: BarInput[] = Array.from({ length: 2000 }, (_, i) => ({
    time: T0 + i * 60, open: 100, high: 101, low: 99, close: 100 + (i % 3),
  }));
  const m = new ChartModel();
  m.setSize(1000, 500);
  m.setHistory(bars);
  const before = m.getState().visible!.from;

  const left = k('ArrowLeft', {}, m.plotW);
  assert.ok(left && left.type === 'pan');
  m.panBy(left.dx);
  const s = m.getState();
  assert.ok(s.visible!.from < before, 'older bars came into view');
  assert.equal(s.atLiveEdge, false);

  assert.deepEqual(k('End'), { type: 'live' });
  m.goLive();
  assert.equal(m.getState().atLiveEdge, true);
});

// F1 Honest candles: the status badge, the counters pill and the open-candle data (D10, D60–D62).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { badgeFor, countersText } from '../src/core/frame.ts';
import { ChartModel } from '../src/core/state.ts';
import type { BarInput, FeedStatus } from '../src/core/types.ts';
import { T0 } from './helpers.ts';

const M = 60;
const NOW = T0 + 10_000;

function history(n: number): BarInput[] {
  return Array.from({ length: n }, (_, i) => ({ time: T0 + i * M, open: 100, high: 101, low: 99, close: 100.5 }));
}

test('badge: none until a feed status is set (a static chart never says "connecting" forever)', () => {
  assert.equal(badgeFor(null, 0, null, NOW), null);
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(history(50));
  assert.equal(m.frame(NOW).badge, null);
  m.setFeed({ state: 'connecting' }, NOW);
  assert.deepEqual(m.frame(NOW).badge, { text: 'connecting…', tone: 'warn' });
});

test('badge: live, fresh vs quiet (D27: a quiet market is not a dead socket)', () => {
  const live: FeedStatus = { state: 'live' };
  assert.deepEqual(badgeFor(live, NOW - 100, NOW - 2, NOW), { text: 'live', tone: 'ok' });
  assert.deepEqual(badgeFor(live, NOW - 100, NOW - 12, NOW), { text: 'live · last tick 12 s ago', tone: 'ok' });
  assert.deepEqual(badgeFor(live, NOW - 300, NOW - 90, NOW), {
    text: 'connected · no trades for 1 min (market may be closed)',
    tone: 'warn',
  });
  // No tick yet: fine right after connecting, a warning after a minute.
  assert.deepEqual(badgeFor(live, NOW - 10, null, NOW), { text: 'live · waiting for the first tick', tone: 'ok' });
  assert.equal(badgeFor(live, NOW - 400, null, NOW)!.text, 'connected · no trades for 6 min (market may be closed)');
});

test('badge: the newest of the adapter lastTickAt and the chart arrival time wins', () => {
  // The adapter only reports lastTickAt on state changes, so it goes stale; the chart's own arrival time is fresher.
  assert.equal(badgeFor({ state: 'live', lastTickAt: NOW - 500 }, NOW - 600, NOW - 1, NOW)!.text, 'live');
  assert.equal(badgeFor({ state: 'live', lastTickAt: NOW - 1 }, NOW - 600, NOW - 500, NOW)!.text, 'live');
});

test('badge: reconnecting and offline count down the retry', () => {
  assert.deepEqual(badgeFor({ state: 'reconnecting', lastTickAt: NOW - 12 }, NOW, null, NOW), {
    text: 'reconnecting · last tick 12 s ago',
    tone: 'warn',
  });
  assert.equal(
    badgeFor({ state: 'reconnecting', retryInS: 4 }, NOW - 1, NOW - 30, NOW)!.text,
    'reconnecting · last tick 30 s ago · retry in 3 s',
  );
  assert.deepEqual(badgeFor({ state: 'offline', retryInS: 10 }, NOW - 4, null, NOW), {
    text: 'offline · retrying in 6 s',
    tone: 'bad',
  });
  assert.equal(badgeFor({ state: 'offline', retryInS: 10 }, NOW - 40, null, NOW)!.text, 'offline');
  assert.equal(badgeFor({ state: 'reconnecting' }, NOW, NOW - 7200, NOW)!.text, 'reconnecting · last tick 2 h ago');
});

test('badge: never NaN, whatever a JS caller sends', () => {
  const junk = [
    { state: 'live', lastTickAt: NaN },
    { state: 'reconnecting', lastTickAt: 'x', retryInS: Infinity },
    { state: 'offline', retryInS: NaN },
    { state: 'live', lastTickAt: NOW + 50 }, // a clock ahead of ours
  ] as unknown as FeedStatus[];
  for (const s of junk) {
    const b = badgeFor(s, NOW, null, NOW);
    assert.ok(b && !/NaN|Infinity|undefined|-\d/.test(b.text), JSON.stringify(b));
  }
  assert.equal(badgeFor({ state: 'weird' } as unknown as FeedStatus, NOW, null, NOW), null);
});

test('counters pill: only the non-zero counters; null when all are 0', () => {
  assert.equal(countersText({ duplicates: 0, lateFixed: 0, lateDropped: 0, invalid: 0 }), null);
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(history(50));
  assert.equal(m.frame(NOW).counters, null);
  const last = T0 + 49 * M;
  assert.equal(m.pushTick({ time: last + M, price: 101, seq: 1 }), 'new-bar');
  assert.equal(m.pushTick({ time: last + M, price: 101, seq: 1 }), 'duplicate');
  assert.equal(m.pushTick({ time: last - 10 * M, price: 500 }), 'late-dropped');
  assert.equal(m.frame(NOW).counters, 'dup 1 · quarantined 1');
  assert.equal(m.pushTick({ time: last - M, price: 100.2, seq: 2 }), 'late-fixed');
  assert.equal(m.pushTick({ time: NaN, price: 1 }), 'invalid');
  assert.equal(m.frame(NOW).counters, 'dup 1 · late-fixed 1 · quarantined 1 · invalid 1');
});

test('open-candle data: the forming bar is "open" until the next minute starts', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(history(50));
  const last = T0 + 49 * M;
  assert.equal(m.frame(NOW).candles.at(-1)!.provenance, 'history');
  m.pushTick({ time: last + M + 5, price: 101, seq: 1 });
  let f = m.frame(NOW);
  assert.equal(f.candles.at(-1)!.provenance, 'open');
  assert.match(f.legend!.text, /· forming$/);
  m.pushTick({ time: last + 2 * M + 1, price: 101.5, seq: 2 });
  f = m.frame(NOW);
  assert.equal(f.candles.at(-2)!.provenance, 'live');
  assert.equal(f.candles.at(-1)!.provenance, 'open');
  assert.equal(f.candles.filter((c) => c.provenance === 'open').length, 1);
});

test('the badge is there even with no data yet (failure state 1: feed down at load)', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setFeed({ state: 'offline', retryInS: 5 }, NOW);
  const f = m.frame(NOW);
  assert.equal(f.empty, 'No data yet');
  assert.deepEqual(f.badge, { text: 'offline · retrying in 5 s', tone: 'bad' });
});

test('setHistory forgets the last tick (a symbol switch must not borrow the old symbol\'s ticks)', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(history(50));
  m.setFeed({ state: 'live' }, NOW - 300);
  m.noteArrival(NOW - 1);
  assert.equal(m.frame(NOW).badge!.text, 'live');
  m.setHistory(history(40)); // e.g. BTC/USD → AAPL
  m.setFeed({ state: 'live' }, NOW - 10); // the server's status after the new welcome
  assert.equal(m.frame(NOW).badge!.text, 'live · waiting for the first tick');
  assert.equal(m.frame(NOW + 70).badge!.text, 'connected · no trades for 1 min (market may be closed)');
});

test('the chart arrival time feeds the badge (noteArrival)', () => {
  const m = new ChartModel();
  m.setSize(800, 400);
  m.setHistory(history(50));
  m.setFeed({ state: 'live' }, NOW - 300);
  m.noteArrival(NOW - 20);
  assert.equal(m.frame(NOW).badge!.text, 'live · last tick 20 s ago');
});

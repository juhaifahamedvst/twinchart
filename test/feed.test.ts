import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createFeed, type SocketLike } from '../src/feed/ws.ts';
import type { BarInput, FeedStatus, TickInput } from '../src/core/types.ts';

class FakeSocket extends EventTarget implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url; // no parameter property: Node strips types only (erasableSyntaxOnly)
    FakeSocket.all.push(this);
  }
  send(d: string): void {
    this.sent.push(JSON.parse(d) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  msg(m: object): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) }));
  }
  drop(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function harness() {
  FakeSocket.all = [];
  let id = 0;
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const reqs: { url: string; reply: (body: unknown, status?: number) => Promise<void> }[] = [];
  const log: (string | number)[][] = [];
  const sink = {
    setHistory: (b: BarInput[]) => void log.push(['history', b.length]),
    pushTick: (t: TickInput) => {
      log.push(['tick', t.seq ?? -1]);
      return 'applied' as const;
    },
    setFeedStatus: (s: FeedStatus) => void log.push(['status', s.state]),
  };
  const feed = createFeed(sink, {
    server: 'http://test.local',
    symbol: 'BTC/USD',
    deps: {
      WebSocket: FakeSocket,
      fetch: (url) =>
        new Promise((res) => {
          reqs.push({
            url,
            reply: async (body, status = 200) => {
              res({ ok: status < 400, status, json: async () => body });
              await flush();
            },
          });
        }),
      scheduler: {
        setTimeout: (fn, ms) => {
          timers.set(++id, { at: now + ms, fn });
          return id;
        },
        clearTimeout: (i) => void timers.delete(i),
        requestFrame: () => 0,
        cancelFrame: () => {},
      },
      now: () => now,
      random: () => 0, // backoff = the lower bound
    },
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const [i, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now && timers.has(i)) {
        timers.delete(i);
        t.fn();
      }
    }
  };
  const ws = (): FakeSocket => FakeSocket.all[FakeSocket.all.length - 1]!;
  const tick = (seq: number, symbol = 'BTC/USD') => ({ type: 'tick', symbol, t: 60 + seq, price: 100 + seq, seq });
  const bar = { time: 0, open: 1, high: 2, low: 0.5, close: 1.5 };
  return { feed, log, reqs, advance, ws, tick, bar, timers };
}

test('feed: ticks that arrive while history loads are applied after setHistory, in order', async () => {
  const h = harness();
  assert.equal(h.ws().url, 'ws://test.local/ws');
  assert.match(h.reqs[0]!.url, /\/api\/history\?symbol=BTC%2FUSD&interval=1min&outputsize=5000$/);
  h.ws().open();
  assert.deepEqual(h.ws().sent[0], { type: 'hello', symbol: 'BTC/USD', lastSeq: null, epoch: null });
  h.ws().msg({ type: 'welcome', epoch: 'e1', replayed: 0, symbol: 'BTC/USD' });
  h.ws().msg(h.tick(1));
  h.ws().msg(h.tick(2));
  h.ws().msg(h.tick(9, 'ETH/USD')); // another symbol: ignored
  assert.equal(h.log.filter((x) => x[0] === 'tick').length, 0, 'buffered while history loads');
  await h.reqs[0]!.reply({ bars: [h.bar] });
  h.ws().msg(h.tick(3));
  assert.deepEqual(
    h.log.filter((x) => x[0] !== 'status'),
    [['history', 1], ['tick', 1], ['tick', 2], ['tick', 3]],
  );
  h.feed.destroy();
});

test('feed: a dropped socket reconnects with lastSeq + epoch; the watchdog catches a silent one', async () => {
  const h = harness();
  h.ws().open();
  h.ws().msg({ type: 'welcome', epoch: 'e1', replayed: 0, symbol: 'BTC/USD' });
  await h.reqs[0]!.reply({ bars: [h.bar] });
  h.ws().msg(h.tick(1));
  h.ws().msg(h.tick(2));
  h.ws().drop();
  assert.deepEqual(h.log.at(-1), ['status', 'reconnecting']);
  assert.equal(h.feed.stats().state, 'reconnecting');
  h.advance(500); // attempt 1: 1 s × 0.5 (random = 0)
  assert.equal(FakeSocket.all.length, 2);
  h.ws().open();
  assert.deepEqual(h.ws().sent[0], { type: 'hello', symbol: 'BTC/USD', lastSeq: 2, epoch: 'e1' });
  h.ws().msg({ type: 'welcome', epoch: 'e1', replayed: 1, symbol: 'BTC/USD' });
  h.ws().msg(h.tick(3));
  h.ws().msg({ type: 'status', upstream: 'live' });
  assert.deepEqual(h.log.at(-2), ['tick', 3]);
  assert.deepEqual(h.log.at(-1), ['status', 'live']);
  assert.equal(h.feed.stats().lastReplayed, 1);

  h.advance(35_000); // nothing from the server for 35 s → treat the socket as dead
  assert.equal(h.feed.stats().state, 'reconnecting');
  h.advance(500);
  assert.equal(FakeSocket.all.length, 3);
  h.feed.destroy();
});

test('feed: resync refetches history (buffering again); a new epoch resets lastSeq', async () => {
  const h = harness();
  h.ws().open();
  h.ws().msg({ type: 'welcome', epoch: 'e1', replayed: 0, symbol: 'BTC/USD' });
  await h.reqs[0]!.reply({ bars: [h.bar] });
  h.ws().msg(h.tick(7));
  h.ws().drop();
  h.advance(500);
  h.ws().open();
  h.ws().msg({ type: 'welcome', epoch: 'e2', replayed: 0, symbol: 'BTC/USD' }); // server restarted
  h.ws().msg({ type: 'resync' });
  assert.equal(h.reqs.length, 2);
  assert.equal(h.feed.stats().lastSeq, null);
  h.ws().msg(h.tick(1));
  await h.reqs[1]!.reply({ bars: [h.bar, h.bar] });
  assert.deepEqual(h.log.filter((x) => x[0] !== 'status').slice(-2), [['history', 2], ['tick', 1]]);
  assert.equal(h.feed.stats().lastSeq, 1);
  assert.equal(h.feed.stats().resyncs, 1);
  h.feed.destroy();
});

test('feed: a failed history load retries with the server retryInS', async () => {
  const h = harness();
  await h.reqs[0]!.reply({ error: 'history rate limit', retryInS: 3 }, 429);
  assert.equal(h.reqs.length, 1);
  h.advance(3000);
  assert.equal(h.reqs.length, 2);
  await h.reqs[1]!.reply({ bars: [h.bar] });
  assert.deepEqual(h.log.find((x) => x[0] === 'history'), ['history', 1]);
  h.feed.destroy();
});

test('feed: setSymbol sends a fresh hello; destroy frees every listener and timer', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [h.bar] });
  h.ws().msg(h.tick(5));
  h.feed.setSymbol('ETH/USD');
  assert.deepEqual(h.ws().sent.at(-1), { type: 'hello', symbol: 'ETH/USD', lastSeq: null, epoch: null });
  assert.match(h.reqs[1]!.url, /symbol=ETH%2FUSD/);
  h.feed.destroy();
  h.feed.destroy();
  const s = h.feed.stats();
  assert.equal(s.listeners, 0);
  assert.equal(s.timers, 0);
  assert.equal(h.ws().readyState, 3, 'socket closed');
  const before = h.log.length;
  await h.reqs[1]!.reply({ bars: [h.bar] });
  h.ws().msg(h.tick(6, 'ETH/USD'));
  assert.equal(h.log.length, before, 'nothing reaches the chart after destroy');
});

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
  const reqs: { url: string; signal?: AbortSignal; reply: (body: unknown, status?: number) => Promise<void> }[] = [];
  const log: (string | number)[][] = [];
  const sink = {
    setHistory: (b: BarInput[]) => void log.push(['history', b.length]),
    prependHistory: (b: BarInput[]) => void log.push(['prepend', b.length, b[0]?.time ?? -1]),
    pushBar: (b: BarInput) => void log.push(['bar', b.time]),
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
      fetch: (url, init) =>
        new Promise((res) => {
          reqs.push({
            url,
            signal: init?.signal,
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

// ---- G: seam backfill + scroll-left paging (D55, D56) ----
const T = 1_765_620_000; // 2025-12-13T10:00:00Z
const at = (t: number, seq: number) => ({ type: 'tick', symbol: 'BTC/USD', t, price: 100, seq });

test('feed: a new live minute after history triggers a small REST backfill (2 per load) → pushBar', async () => {
  const h = harness();
  h.ws().open();
  h.ws().msg({ type: 'welcome', epoch: 'e1', replayed: 0, symbol: 'BTC/USD' });
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] }); // history ends at 600
  h.ws().msg(at(725, 1)); // bucket 720 > 600: the seam (660 missing) → backfill in 30 s
  h.advance(29_999);
  assert.equal(h.reqs.length, 1, 'not at once: REST closes a minute ~25-30 s late');
  h.advance(1);
  assert.equal(h.reqs.length, 2);
  assert.match(h.reqs[1]!.url, /symbol=BTC%2FUSD&interval=1min&outputsize=10$/);
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: 660 }, { ...h.bar, time: 720 }] });
  assert.deepEqual(h.log.filter((x) => x[0] === 'bar'), [['bar', 660], ['bar', 720]]);
  h.ws().msg(at(730, 2)); // same minute: nothing
  h.ws().msg(at(790, 3)); // 720 closed: backfill #2
  h.advance(30_000);
  assert.equal(h.reqs.length, 3);
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: 720 }] });
  h.ws().msg(at(850, 4)); // a third rollover: no more automatic backfills
  h.advance(30_000);
  assert.equal(h.reqs.length, 3);
  assert.equal(h.feed.stats().backfills, 2);
  h.feed.backfill(); // the public one still works (Chaos "Gap")
  assert.equal(h.reqs.length, 4);
  h.feed.destroy();
});

test('feed: after the 2 seam backfills, a live minute that skips minutes (no ticks) backfills again (D70)', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] });
  h.ws().msg(at(725, 1)); // 720: seam backfill #1
  h.advance(30_000);
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: 660 }] });
  h.ws().msg(at(790, 2)); // 780: backfill #2
  h.advance(30_000);
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: 720 }] });
  h.ws().msg(at(850, 3)); // 840 follows 780 directly: no minute skipped, no call (BTC/ETH cost nothing)
  h.advance(30_000);
  assert.equal(h.reqs.length, 3);
  h.ws().msg(at(1030, 4)); // 1020: 900 and 960 had no ticks (a quiet symbol like SOL/USD) → hatched gaps
  h.advance(29_999);
  assert.equal(h.reqs.length, 3, 'waits for REST to close the minute');
  h.advance(1);
  assert.equal(h.reqs.length, 4);
  assert.match(h.reqs[3]!.url, /outputsize=10$/);
  await h.reqs[3]!.reply({ bars: [{ ...h.bar, time: 900 }, { ...h.bar, time: 960 }, { ...h.bar, time: 1020 }] });
  assert.deepEqual(h.log.filter((x) => x[0] === 'bar').slice(-3), [['bar', 900], ['bar', 960], ['bar', 1020]]);
  assert.equal(h.feed.stats().backfills, 3);
  h.feed.destroy();
});

test('feed: a backfill asks for enough rows to fill the whole hole, also on a retry, up to 50 (D74)', async () => {
  const rows = (url: string): number => Number(/outputsize=(\d+)$/.exec(url)![1]);
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] });
  h.ws().msg(at(1565, 1)); // 1560: 15 minutes (660..1500) have no bars; 10 rows would leave 6 of them hatched
  h.advance(30_000);
  assert.equal(rows(h.reqs[1]!.url), 18, '600..1560 is 17 bars, +1 for a minute that closes meanwhile');
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: 1440 }] }); // REST lags: 1500 is still missing
  h.ws().msg({ type: 'ping', t: 0 });
  h.advance(15_000);
  assert.equal(rows(h.reqs[2]!.url), 18, 'the retry keeps the size');
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: 1500 }] });
  h.ws().msg(at(1565 + 7200, 2)); // two hours of silence: capped (the server keeps pages of <= 50 rows fresh, D59)
  h.advance(30_000);
  assert.equal(rows(h.reqs[3]!.url), 50);
  h.feed.destroy();
});

test('feed: never connected = offline; lost after a welcome = reconnecting (PRD failure states 1 and 2, D75)', () => {
  const h = harness();
  h.ws().drop(); // the server can't be reached at load
  assert.deepEqual(h.log.at(-1), ['status', 'offline']);
  assert.equal(h.feed.stats().state, 'offline');
  h.advance(500);
  h.ws().drop(); // still not there
  assert.deepEqual(h.log.at(-1), ['status', 'offline']);
  h.advance(1000);
  assert.equal(FakeSocket.all.length, 3, 'it keeps retrying');
  h.ws().open();
  h.ws().msg({ type: 'welcome', epoch: 'e1', replayed: 0, symbol: 'BTC/USD' });
  h.ws().msg({ type: 'status', upstream: 'live' });
  assert.deepEqual(h.log.at(-1), ['status', 'live']);
  h.ws().drop();
  assert.deepEqual(h.log.at(-1), ['status', 'reconnecting']);
  h.feed.destroy();
});

test('feed: a backfill retries every 15 s until REST has the minute that closed', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] });
  h.ws().msg(at(725, 1)); // 660 must be filled
  h.advance(30_000);
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: 600 }] }); // REST still lags: newest is 600
  h.ws().msg({ type: 'ping', t: 0 }); // keep the socket alive past the 35 s watchdog
  h.advance(15_000);
  assert.equal(h.reqs.length, 3, 'retried');
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: 600 }, { ...h.bar, time: 660 }] });
  h.advance(15_000);
  assert.equal(h.reqs.length, 3, 'complete: no more retries');
  assert.deepEqual(h.log.filter((x) => x[0] === 'bar').at(-1), ['bar', 660]);
  h.feed.destroy();
});

test('feed: loadOlder pages back with end_date = the oldest bar, prepends only older bars, stops when exhausted', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: T }, { ...h.bar, time: T + 60 }] });
  assert.equal(h.feed.stats().oldest, T);
  h.feed.loadOlder();
  h.feed.loadOlder(); // one page in flight at a time
  assert.equal(h.reqs.length, 2);
  assert.match(h.reqs[1]!.url, /outputsize=5000&end_date=2025-12-13T10%3A00%3A00Z$/);
  // The overlap bar (T) is not prepended again; a skipped minute would be a fake gap, an overlap is harmless.
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: T - 120 }, { ...h.bar, time: T - 60 }, { ...h.bar, time: T }] });
  assert.deepEqual(h.log.at(-1), ['prepend', 2, T - 120]);
  assert.equal(h.feed.stats().oldest, T - 120);
  assert.equal(h.feed.stats().pages, 1);
  h.feed.loadOlder();
  assert.match(h.reqs[2]!.url, /end_date=2025-12-13T09%3A58%3A00Z$/);
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: T - 120 }] }); // nothing older: the start of the data
  assert.equal(h.feed.stats().exhausted, true);
  h.feed.loadOlder();
  assert.equal(h.reqs.length, 3, 'exhausted: no more requests');
  h.feed.destroy();
});

test('feed: a failed page waits retryInS; a page that returns after a symbol switch is ignored', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: T }] });
  h.feed.loadOlder();
  await h.reqs[1]!.reply({ error: 'history rate limit', retryInS: 4 }, 429);
  h.feed.loadOlder();
  assert.equal(h.reqs.length, 2, 'cool-down: panning must not spam the server');
  h.advance(4000);
  h.feed.loadOlder();
  assert.equal(h.reqs.length, 3);
  h.feed.setSymbol('ETH/USD');
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: T - 60 }] }); // a BTC page arriving late
  assert.equal(h.log.filter((x) => x[0] === 'prepend').length, 0);
  h.feed.destroy();
});

test('feed: fast symbol switching: only the newest history is shown, whatever order the replies come in', async () => {
  const h = harness();
  h.ws().open();
  for (const s of ['ETH/USD', 'SOL/USD', 'AAPL', 'BTC/USD']) h.feed.setSymbol(s);
  assert.equal(h.reqs.length, 5);
  await h.reqs[4]!.reply({ bars: [h.bar, h.bar, h.bar] }); // the newest answer first (3 bars) …
  for (const i of [2, 0, 3, 1]) await h.reqs[i]!.reply({ bars: [h.bar] }); // … then the 4 old ones, out of order
  assert.deepEqual(h.log.filter((x) => x[0] === 'history'), [['history', 3]]);
  h.feed.destroy();
});

test('feed: destroy aborts in-flight backfill and paging requests', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: T }] });
  h.feed.backfill();
  h.feed.loadOlder();
  assert.equal(h.reqs.length, 3);
  h.feed.destroy();
  assert.ok(h.reqs.slice(1).every((r) => r.signal?.aborted), 'both aborted');
  assert.equal(h.feed.stats().timers, 0);
  assert.equal(h.feed.stats().listeners, 0);
});

test('feed: several holes replayed after a reconnect are filled by one backfill that reaches the oldest one (D84)', async () => {
  const rows = (url: string): number => Number(/outputsize=(\d+)$/.exec(url)![1]);
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] });
  // A phone was locked: the server replays a quiet symbol's ticks at once. Holes before 780, 1200, 1920 and 2340.
  [780, 1200, 1920, 2340].forEach((t, i) => h.ws().msg(at(t + 5, i + 1)));
  h.advance(30_000);
  assert.equal(h.reqs.length, 2, 'one call for all the holes');
  assert.equal(rows(h.reqs[1]!.url), 31, '600..2340 is 30 bars, +1 for a minute that closes meanwhile');
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: 2220 }] }); // REST lags: the newest closed minute (2280) is missing
  h.ws().msg({ type: 'ping', t: 0 });
  h.advance(15_000);
  assert.equal(h.reqs.length, 3, 'it retries for the newest minute, not the first hole');
  await h.reqs[2]!.reply({ bars: [{ ...h.bar, time: 2280 }] });
  h.ws().msg(at(2340 + 600, 5)); // a later hole starts fresh
  h.advance(30_000);
  assert.equal(rows(h.reqs[3]!.url), 12);
  h.feed.destroy();
});

test('feed: a hole that waits for its backfill is forgotten when the history is replaced (D84)', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] });
  h.ws().msg(at(1205, 1)); // a hole waits 30 s …
  h.feed.setSymbol('ETH/USD');
  await h.reqs[1]!.reply({ bars: [{ ...h.bar, time: 6000 }] });
  h.advance(10_000);
  h.ws().msg({ ...at(6065, 1), symbol: 'ETH/USD' }); // … and ETH gets its own
  h.advance(20_000);
  assert.equal(h.reqs.length, 2, 'the BTC timer does nothing');
  h.advance(10_000);
  assert.equal(h.reqs.length, 3, 'the ETH backfill still runs');
  assert.match(h.reqs[2]!.url, /symbol=ETH%2FUSD&interval=1min&outputsize=10$/);
  h.feed.destroy();
});

test('feed: when the history of a new symbol fails, the old symbol never stays on screen (D85)', async () => {
  const h = harness();
  const histories = () => h.log.filter((x) => x[0] === 'history').map((x) => x[1]);
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [h.bar, h.bar] });
  h.feed.setSymbol('AAPL');
  assert.deepEqual(histories(), [2], 'no flash on a normal switch');
  await h.reqs[1]!.reply({ error: 'upstream' }, 502);
  assert.deepEqual(histories(), [2, 0], 'BTC candles must not stay under the name AAPL');
  h.advance(2000);
  await h.reqs[2]!.reply({ error: 'upstream' }, 502);
  assert.deepEqual(histories(), [2, 0], 'cleared once');
  h.advance(4000);
  await h.reqs[3]!.reply({ bars: [h.bar, h.bar, h.bar] });
  assert.deepEqual(histories(), [2, 0, 3]);
  h.feed.destroy();
});

test('feed: a resync whose history fails keeps the candles of the same symbol (PRD failure state 6, D85)', async () => {
  const h = harness();
  h.ws().open();
  await h.reqs[0]!.reply({ bars: [h.bar, h.bar] });
  h.ws().msg({ type: 'resync' });
  await h.reqs[1]!.reply({ error: 'history rate limit', retryInS: 3 }, 429);
  assert.deepEqual(h.log.filter((x) => x[0] === 'history'), [['history', 2]]);
  h.feed.destroy();
});

test('feed: a backfill waits long enough for a REST source that is a full minute late (D88)', async () => {
  // REST publishes the minute 720 at clock 840, 60 s after it ended.
  const run = async (first: number, second: number, byHand: boolean): Promise<boolean> => {
    const h = harness();
    let clock = 600;
    let answered = 1;
    const to = async (t: number): Promise<void> => {
      for (; clock < t; clock++) {
        h.advance(1000);
        if (clock % 10 === 0) h.ws().msg({ type: 'ping', t: 0 });
        const times = clock + 1 >= 840 ? [660, 720] : [660];
        while (answered < h.reqs.length) await h.reqs[answered++]!.reply({ bars: times.map((time) => ({ ...h.bar, time })) });
      }
    };
    h.ws().open();
    await h.reqs[0]!.reply({ bars: [{ ...h.bar, time: 600 }] });
    await to(first);
    h.ws().msg(at(first, 1));
    await to(second);
    h.ws().msg(at(second, 2));
    if (byHand) h.feed.backfill();
    await to(900);
    h.feed.destroy();
    return h.log.some((x) => x[0] === 'bar' && x[1] === 720);
  };
  assert.equal(await run(751, 780, false), true, 'the page opened late in the minute: both minutes share one backfill (D84)');
  assert.equal(await run(721, 782, true), true, 'the Gap button: backfill() 2 s after the minute ended');
});

# Contracts: API, types, merge rules, server messages

Times are **UTC epoch seconds** (integers) everywhere in the core. Prices are numbers. Timeframes are seconds:
`60 | 300 | 900 | 3600`.

## 1. Public API (`src/index.ts`)

```ts
export function createChart(container: HTMLElement, options?: ChartOptions): Chart;

export interface ChartOptions {
  timeframe?: Timeframe;            // default 60
  timeZone?: string;                // IANA, for axis labels only (bucketing stays UTC); default: browser zone
  theme?: Partial<Theme>;
  lateWindowBuckets?: number;       // K, default 3: how far back a late tick may still fix a bar
  maxBars?: number;                 // cap on stored base bars, default 50_000 (oldest dropped)
  htfGhost?: Timeframe | null;      // F2: higher-timeframe ghost, default 3600 when tf=60, null = off
}

export interface Chart {
  setHistory(bars: BarInput[]): void;     // replaces all data (sorted or not; deduped by time)
  pushTick(tick: TickInput): TickResult;  // live update, merged commutatively (§3)
  pushBar(bar: BarInput): void;           // idempotent upsert by time (REST backfill, closed bars)
  setTimeframe(tf: Timeframe): void;      // instant, derived from base bars; keeps the time window in view
  setFeedStatus(s: FeedStatus): void;     // F1 badge: the adapter tells the chart the connection state
  resize(width?: number, height?: number): void; // explicit size, or re-measure the container
  on<E extends keyof ChartEvents>(e: E, cb: ChartEvents[E]): () => void; // returns unsubscribe
  getState(): ChartSnapshot;              // headless JSON: visible range, visible OHLC summary, gaps, health
  debugStats(): { listeners: number; timers: number; rafs: number; observers: number; bars: number };
  destroy(): void;                        // idempotent; afterwards every method is a safe no-op
}

export type Timeframe = 60 | 300 | 900 | 3600;
export interface BarInput  { time: number; open: number; high: number; low: number; close: number; volume?: number }
export interface TickInput { time: number; price: number; volume?: number; seq?: number }
export type TickResult = 'applied' | 'duplicate' | 'late-fixed' | 'late-dropped' | 'new-bar';
export interface FeedStatus { state: 'live' | 'connecting' | 'reconnecting' | 'offline'; lastTickAt?: number; retryInS?: number }
export interface ChartEvents {
  crosshair: (p: { time: number; bar?: BarView } | null) => void;
  rangeChange: (r: { from: number; to: number }) => void;
  timeframe: (tf: Timeframe, switchMs: number) => void;   // switchMs measured by the platform layer
}
```

`BarView` = `{ time, open, high, low, close, volume, provenance: 'history' | 'live' | 'late-fixed' | 'open' }`.

## 2. Core data structures (`src/core/`; explicit, so they port to Dart)

- **BarStore** (base timeframe 60 s): parallel columns, sorted by `time`, no holes in the arrays:
  - `time: Float64Array`, `open/high/low/close/volume: Float64Array`;
  - `openSeq/closeSeq: Float64Array` (`-Infinity` = from history);
  - `flags: Uint8Array` (bit 0 open, bit 1 live-touched, bit 2 late-fixed, bit 3 history).
  - Capacity grows by doubling; `maxBars` drops the oldest.
  - Lookup by time is a binary search; the append at the end is O(1).
- **Gaps** are not stored as fake bars: `gapsIn(from, to)` = places where `time[i+1] - time[i] > tf`. On a logical-index
  axis a gap sits *between* two indices and is drawn as a hatched marker (F1).
- **Derived timeframes:** `aggregate(store, tf)` → the same column layout. It is cached per tf and updated incrementally
  (a tick touches only the last derived bar). Bucket = `Math.floor(time / tf) * tf` (UTC).
- **ChartState:** `{ tf, barSpacing, rightOffset, visibleFrom, visibleTo, crosshair, priceRange, feed, counters:
  {duplicates, lateFixed, lateDropped} }` + dirty flags `DATA | VIEW | OVERLAY`.
- **RenderModel** (`frame.ts` output, plain data, the Flutter seam): `{ width, height, candles: {x, wTop, wBottom, oY,
  cY, w, up, provenance}[], gaps: {x}[], ghost: {x1, x2, oY, hY, lY, cY, up}[], grid: {y, label}[], timeLabels: {x,
  label}[], lastPrice: {y, label} | null, crosshair: {...} | null, badge: {...} | null }`.

## 3. Merge rules (the heart; every rule has a test)

1. **Bucket:** a tick goes to bar `floor(t/60)*60`.
2. **Commutative OHLC:** `high = max`, `low = min`; `open` = the price of the tick with the **lowest** `seq` in the
   bucket; `close` = the price with the **highest** `seq`. So the same set of ticks gives the same bar in any arrival
   order.
3. **Duplicates:** the same `seq` again → `'duplicate'`, no change. Without `seq`, a tick can't be told apart from a
   real repeated trade, so it is applied. That's why the feed adapter always sends `seq`, and REST data goes through
   `pushBar` (idempotent by time).
4. **Late ticks:** a tick for an older bucket within `lateWindowBuckets` of the newest bar → it merges into that bar,
   flagged `late-fixed`. Older than that → `'late-dropped'` = **quarantined**: counted and shown in the F1 counters,
   never painted (late prints make fake "god candle" wicks, D16). The REST backfill corrects history.
5. **History vs live:** history bars have `openSeq = closeSeq = -Infinity`. Closed minutes from history are
   authoritative: `pushBar` replaces them. For the open minute, live ticks merge into the history bar (the live close
   wins because any real `seq` > `-Infinity`).
6. **Volume:** the sum of tick volumes when present; otherwise 0 (the Twelve Data crypto WS gives no per-tick volume, so
   don't fake it).
7. **Viewport on new data:** if the user is at the live edge, the view follows; if they scrolled back, the view stays
   put ("jump to live" button appears).
8. **Timeframe switch:** keep the time at the view's right edge (or the crosshair time if it is shown) and map it to
   the new index space. 0 network calls. The forming higher-timeframe bar already holds its ticks (D17).
9. **Prepend:** merging bars older than the first stored bar keeps the same candles on screen (the view is anchored by
   time, not by index) (D15).
10. **Autoscale:** the price range = the min low / max high of the **visible candles only** (+ padding). The HTF ghost
    and overlays never change it (D20). It expands at once and shrinks lazily (no jumps); no animation (D18).

## 3b. Gesture math (pure core functions, D23)

`panBy(state, dxPx)`, `zoomAt(state, anchorXPx, factor)` (anchor stays under the cursor), `pinch(state, centerXPx,
prevDistPx, distPx)` (factor = `distPx / prevDistPx`, so in and out are symmetric), `crosshairAt(state, xPx, yPx)` (snaps
to a bar), `fit(state)`, `goLive(state)`. They return a new viewport; the web layer only maps events to these calls. On
touch, the OHLC readout goes to the top legend, never under the finger (D22).

## 4. Server (`server/app.py`, FastAPI): the key stays here

- `GET /health` → `{ status: 'live'|'connecting'|'lost', epoch, symbols: { [symbol]: { lastSeq, lastTickAge } },
  clients }`
- `GET /api/symbols` → `["BTC/USD","ETH/USD","SOL/USD","EUR/USD","AAPL"]` (env `SYMBOLS`; prod Pro key, D27).
- `GET /api/history?symbol=BTC/USD&interval=1min&outputsize=5000[&end_date=<UTC ISO>]` → `{ bars: BarInput[] }`, time
  ascending. `end_date` pages backwards for scroll-left (D28). It calls Twelve Data `time_series` with the header
  `Authorization: apikey <key>`. Cache: the latest page 60 s; closed older pages 1 h. Own guard: ≤ 60 upstream calls
  per minute (far below the Pro limit of 610), otherwise 429 + `retryInS`.
- `WS /ws` (browser ↔ server):
  - client → server: `{ "type": "hello", "symbol": "BTC/USD", "lastSeq": 123 | null, "epoch": "…" | null }`
  - server → client: `{ "type": "welcome", "epoch": "…", "replayed": n }` then for each tick
    `{ "type": "tick", "symbol": "BTC/USD", "t": 1765620000, "price": 90123.4, "seq": 124 }`
  - if `epoch` differs or `lastSeq` is older than the ring buffer: `{ "type": "resync" }` → the client re-fetches
    history and merges (idempotent).
  - `{ "type": "status", "upstream": "live"|"reconnecting" }` when the upstream changes.
- Upstream: one Twelve Data WS (`wss://ws.twelvedata.com/v1/quotes/price`), subscribe to all `SYMBOLS`, wait for
  `subscribe-status` (record `success`/`fails` per symbol), heartbeat every 10 s, reconnect with backoff + jitter.
  Each `price` event gets `seq += 1` **per symbol**. Ring buffer: the last 2,000 ticks per symbol. `epoch` = the server
  start id. A browser gets only the symbol it asked for in `hello` (switching symbol = a new `hello`).
- Keys (D26): prod uses the host Pro key from Secret Manager; local real-feed tests use our own Basic key
  (`labs/.env`, BTC/USD only); the local default is `FEED=synthetic`.
- Test/dev: `FEED=synthetic` (a random walk at ~1 tick/s, no key needed) is the default locally; `FEED=twelvedata` in
  prod.
- Chaos endpoints (demo only, synthetic or prod): `POST /api/chaos/{drop|duplicate|late|gap}` injects the fault into
  the stream so judges can see the edge cases on demand.

## 5. Bundles

`dist/twinchart.esm.js`, `dist/twinchart.iife.js` (global `TwinChart`), `dist/index.d.ts`. The demo and examples load
only from `dist/`.

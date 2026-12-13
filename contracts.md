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
  htfGhost?: Timeframe | null;      // F2: higher-timeframe ghost, default 3600, drawn only when above the current tf; null = off
}

export interface Chart {
  setHistory(bars: BarInput[]): void;     // replaces all data (sorted or not; deduped by time); resets the seq space + counters (epoch resync, D38) + the badge's last-tick time
  prependHistory(bars: BarInput[]): void; // O(N) batch merge of OLDER bars (scroll-left paging); view stays anchored by time (D15, D31)
  pushTick(tick: TickInput): TickResult;  // live update, merged commutatively (§3)
  pushBar(bar: BarInput): void;           // idempotent upsert by time (REST backfill, closed bars)
  setTimeframe(tf: Timeframe): void;      // instant, derived from base bars; keeps the time window in view
  setOptions(patch: Partial<ChartOptions>): void; // live toggles: htfGhost, theme, timeZone, lateWindowBuckets (D31)
  setFeedStatus(s: FeedStatus): void;     // F1 badge: the adapter tells the chart the connection state (no badge until the first call, D60)
  resize(width?: number, height?: number): void; // explicit size (in any container), or re-measure its content box (D77)
  on<E extends keyof ChartEvents>(e: E, cb: ChartEvents[E]): () => void; // returns unsubscribe
  getState(): ChartSnapshot;              // headless JSON: visible range, visible OHLC summary, gaps, health
  debugStats(): { listeners: number; timers: number; rafs: number; observers: number; bars: number };
  destroy(): void;                        // idempotent; afterwards every method is a safe no-op
}

export type Timeframe = 60 | 300 | 900 | 3600;
export interface BarInput  { time: number; open: number; high: number; low: number; close: number; volume?: number }
export interface TickInput { time: number; price: number; volume?: number; seq?: number }
export type TickResult = 'applied' | 'duplicate' | 'late-fixed' | 'late-dropped' | 'new-bar' | 'invalid'; // 'invalid': D36
export interface FeedStatus { state: 'live' | 'connecting' | 'reconnecting' | 'offline'; lastTickAt?: number; retryInS?: number }
export interface ChartEvents {
  crosshair: (p: { time: number; bar?: BarView } | null) => void; // another bar, or new values in the hovered bar (D86)
  rangeChange: (r: { from: number; to: number }) => void;
  timeframe: (tf: Timeframe, switchMs: number) => void;   // switchMs measured by the platform layer
}
```

`BarView` = `{ time, open, high, low, close, volume: number | null, provenance: 'history' | 'live' | 'late-fixed' |
'open' }` (`volume` is `null` when the feed gives none; the legend shows "n/a", D32).

## 2. Core data structures (`src/core/`; explicit, so they port to Dart)

- **BarStore** (base timeframe 60 s): parallel columns, sorted by `time`, no holes in the arrays:
  - `time: Float64Array`, `open/high/low/close/volume: Float64Array` (`volume` = `NaN` when unknown, never a fake 0,
    D32);
  - `openSeq/closeSeq: Float64Array` (`-Infinity` = from history; `closeSeq = +Infinity` = a closed minute written by
    REST, "after every tick", D71);
  - `seenSeq`: a bounded ring + set of the last **4,096** applied `seq` values (portable: an array + a hash set), so a
    duplicate of a *middle* `seq` (e.g. 102 between 101 and 103) is detected (D30);
  - `flags: Uint8Array` (bit 0 open, bit 1 live-touched, bit 2 late-fixed, bit 3 history).
  - Capacity grows by doubling; `maxBars` drops the oldest.
  - Lookup by time is a binary search; the append at the end is O(1).
- **Gaps** are not stored as fake bars: `gapsIn(from, to)` = places where `time[i+1] - time[i] > tf`. On a logical-index
  axis a gap sits *between* two indices and is drawn as a hatched marker (F1).
- **Derived timeframes:** `aggregate(store, tf)` → the same column layout. It is cached per tf and updated incrementally
  (a tick touches only the last derived bar). Bucket = `Math.floor(time / tf) * tf` (UTC).
- **ChartState:** `{ tf, barSpacing, rightOffset, visibleFrom, visibleTo, crosshair, priceRange, feed, counters:
  {duplicates, lateFixed, lateDropped, invalid} }` + dirty flags `DATA | VIEW | OVERLAY`.
- **Change log** (D39): the store keeps a `revision` and the min changed time per revision; a derived series
  re-aggregates from the earliest changed bucket. Structural changes (setHistory, prepend, maxBars drop) = full rebuild.
- **RenderModel** (`frame.ts` output, plain data, the Flutter seam): `{ width, height, candles: {x, wTop, wBottom, oY,
  cY, w, up, provenance}[], gaps: {x}[], ghost: {x1, x2, oY, hY, lY, cY, up, forming}[], grid: {y, label}[],
  timeLabels: {x, label}[], lastPrice: {y, label} | null, crosshair: {...} | null, legend, ghostLegend,
  badge: {text, tone: 'ok'|'warn'|'bad'} | null, counters: string | null }`.
- **F1 badge** (`badgeFor`, pure, D60–D61). Last tick = the newest of `FeedStatus.lastTickAt` and the chart's own arrival
  time (the platform passes `Date.now()`; the core never reads a clock):
  `live` → `live` (< 5 s) · `live · last tick N s ago` (≤ 60 s) · `connected · no trades for N min (market may be
  closed)` (> 60 s, warn); `connecting…` (warn); `reconnecting · last tick N s ago · retry in N s` (warn);
  `offline · retrying in N s` (bad). The retry counts down from when the status was set. A 1 s overlay redraw runs
  only after the first `setFeedStatus` (D64).
- **F1 counters pill:** the non-zero counters, e.g. `dup 1 · late-fixed 2 · quarantined 1 · invalid 1`.
- **F1 marks (D62):** the `open` candle gets a dashed box; `late-fixed` candles a small dot (`Theme.warn`).
- **F2 ghost (D63):** one ghost per higher-tf bar overlapping the view; `x1..x2` = the candles of its bucket on the
  index axis; the forming one (the last bucket, not over by the clock) reaches to where its last bar will be. Never
  part of the autoscale (rule 10). On a narrow chart (the main legend wraps) the painter shows `ghostLegend` only with
  the crosshair, so the candles stay visible (D79). `ghostLegend` = the ghost bar holding the legend bar (`1h  O … · forming|closed`).

## 3. Merge rules (the heart; every rule has a test)

1. **Bucket:** a tick goes to bar `floor(t/60)*60`.
2. **Commutative OHLC:** `high = max`, `low = min`; `open` = the price of the tick with the **lowest** `seq` in the
   bucket; `close` = the price with the **highest** `seq`. So the same set of ticks gives the same bar in any arrival
   order, as long as they land inside the late window (rule 4; scope in D37).
3. **Duplicates:** `seenSeq.has(seq)` → `'duplicate'`, no change, `counters.duplicates++`; otherwise record the
   `seq` (evicting the oldest past 4,096) and merge. (OHLC alone would survive a middle duplicate, because max/min is
   idempotent, but the counter and volume would not.) Without `seq`, a tick can't be told apart from a
   real repeated trade, so it is applied, in arrival order (it gets seq = highest seen + 1, never stored; D38). That's
   why the feed adapter always sends `seq`, and REST data goes through `pushBar` (idempotent by time).
4. **Late ticks:** a tick for an older bucket within `lateWindowBuckets` of the newest bar → it merges into that bar,
   flagged `late-fixed`. Older than that → `'late-dropped'` = **quarantined**: counted and shown in the F1 counters,
   never painted (late prints make fake "god candle" wicks, D16). The REST backfill corrects history.
5. **History vs live:** history bars have `openSeq = closeSeq = -Infinity`. Closed minutes from history are
   authoritative: `pushBar` replaces them. For the open minute, live ticks merge into the history bar (the live close
   wins because any real `seq` > `-Infinity`). A `pushBar` for the newest minute that already has live ticks merges
   too (history open, max/min, the live close stays) instead of replacing it. A late tick for a minute that REST
   already closed never changes its close or volume (REST holds that trade), so late → REST and REST → late give the
   same candle (D71). Only the newest history bar may be partial, so ticks can still move its close.
6. **Volume:** stored as `NaN` when unknown (the Twelve Data crypto WS gives no per-tick volume). A tick with a real
   `volume`: if the bar's volume is `NaN`, set it; otherwise add. Derived timeframes sum the non-NaN values (all NaN →
   NaN). `BarView.volume` = `null` for NaN; the legend shows "n/a", never 0 (D32).
7. **Viewport on new data:** if the user is at the live edge, the view follows; if they scrolled back, the view stays
   put ("jump to live" button appears).
   A hidden chart (no height, or no wider than the price axis) keeps its last real size, so rules 7–9 hold while hidden (D82).
8. **Timeframe switch:** keep the time at the view's right edge (or the crosshair time if it is shown) and map it to
   the new index space. 0 network calls. The forming higher-timeframe bar already holds its ticks (D17). Switching
   back (1m → 1h → 1m) returns to the same minute, unless the user panned, zoomed or pressed Fit/Live in between (D76).
9. **Prepend:** merging bars older than the first stored bar keeps the same candles on screen (the view is anchored by
   time, not by index) (D15).
10. **Autoscale:** the price range = the min low / max high of the **visible candles only** (+ padding). The HTF ghost
    and overlays never change it (D20). It expands at once and shrinks lazily (no jumps); no animation (D18).
    **Empty/flat guard (D34):** 0 visible bars → `priceRange = null`, an empty-state message, no math (no NaN).
    `max === min` (one bar, or a closed market with identical prices) → pad ±0.5% of the price (`pad = |p| * 0.005`),
    or use [-1, 1] if the price is 0. Every Y coordinate and axis label must be finite.
11. **Invalid input (D36):** a non-finite tick time, price or `seq` → `'invalid'` (counted, no change); a bar without
    finite OHLC is skipped and counted; `high/low` are normalised to enclose open/close.

## 3b. Gesture math (pure core functions, D23)

`panBy(state, dxPx)`, `zoomAt(state, anchorXPx, factor)` (anchor stays under the cursor), `pinch(state, centerXPx,
prevDistPx, distPx)` (factor = `distPx / prevDistPx`, so in and out are symmetric), `crosshairAt(state, xPx, yPx)` (snaps
to a bar), `fit(state)`, `goLive(state)`. They return a new viewport; the web layer only maps events to these calls. On
touch, the OHLC readout goes to the top legend, never under the finger (D22).

**Keyboard (platform, D66):** `keyAction(e, plotW)` in `src/platform/keys.ts` (pure) → the same calls: ←/→ `panBy(±10%
of the plot)` (Shift 50%), ↑ `+` `=` `zoomAt(plotW, 1.25)`, ↓ `-` `_` `zoomAt(plotW, 0.8)`, `F` `fit`, `End` `goLive`,
`Esc` hides the crosshair. One `keydown` listener on the chart's own focusable wrapper (`tabIndex 0`,
`role="application"`, an `aria-label` listing the keys), never on `window`; Ctrl/Cmd/Alt combos are ignored;
`preventDefault` only for handled keys. `pointerdown` focuses the chart.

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
  - server → client: `{ "type": "welcome", "epoch": "…", "replayed": n, "symbol": "BTC/USD" }` then for each tick
    `{ "type": "tick", "symbol": "BTC/USD", "t": 1765620000, "price": 90123.4, "seq": 124 }`
  - if `epoch` differs, or `lastSeq` is older than the ring buffer or newer than the server's seq:
    `{ "type": "resync" }` → the client re-fetches history (idempotent). Order: welcome → resync? → replayed ticks →
    status → live ticks (replay and subscribe happen in one event-loop turn: no gap, no duplicate).
  - `{ "type": "status", "upstream": "live"|"reconnecting" }` after every welcome and when the upstream changes.
  - `{ "type": "ping", "t": … }` after 15 s without other messages (the client's watchdog is 35 s) (D52).
  - `{ "type": "error", "error": "unknown symbol" }` for a bad `hello`. A client queue past 3,000 messages is
    dropped and gets `resync` (a slow tab never slows the others).
- History errors: 400 `{error}` (bad symbol/interval/`end_date`), 429 `{error, retryInS}` (guard), 502 `{error}`
  (Twelve Data failed and nothing is cached); a cached page is served with `stale: true` when upstream fails.
- The server reads `TWELVE_DATA_API_KEY` and **strips** whitespace/newlines (defence in depth: a trailing newline breaks
  the auth header, as on Fri 11 Dec) (D35).
- Upstream: one Twelve Data WS (`wss://ws.twelvedata.com/v1/quotes/price`), subscribe to all `SYMBOLS`, wait for
  `subscribe-status` (record `success`/`fails` per symbol), heartbeat every 10 s, reconnect with backoff + jitter.
  Each `price` event gets `seq += 1` **per symbol**. Ring buffer: the last 2,000 ticks per symbol. `epoch` = the server
  start id. A browser gets only the symbol it asked for in `hello` (switching symbol = a new `hello`).
- Keys (D26): prod uses the host Pro key from Secret Manager; local real-feed tests use our own Basic key
  (`labs/.env`, BTC/USD only); the local default is `FEED=synthetic`.
- Test/dev: `FEED=synthetic` (a random walk at ~1 tick/s, no key needed) is the default locally; `FEED=twelvedata` in
  prod.
- **Chaos is client-side only (D33, D57).** There are NO server chaos endpoints: a fault on the shared upstream would
  break the feed for every judge at once. The demo's Chaos panel is a sink wrapper between the browser's own `src/feed`
  adapter and the chart:
  - **Drop socket** = close *this browser's* socket → a real reconnect with `hello{lastSeq}` → server replay;
  - **Duplicate** = re-push the last tick with the same `seq` → `duplicate`;
  - **Reorder 5** = hold the next 5 real ticks, deliver them in reverse → same candle;
  - **Late** = hold the next real tick 70 s → `late-fixed` (inside K = 3);
  - **Too late** = a tick 5 minutes back, no `seq` → `late-dropped` (quarantined, never painted);
  - **Gap → backfill** = lose every tick of the next whole minute (by tick time) → a hatched gap → `feed.backfill()` fills it.
- Small latest pages (`outputsize ≤ 50`, the backfill) are cached 10 s (D59).

## 5. Bundles

`dist/twinchart.esm.js`, `dist/twinchart.iife.js` (global `TwinChart`), `dist/index.d.ts`. The demo and examples load
only from `dist/`. `package.json` `exports`: `twinchart` → the chart, `twinchart/feed` → the feed adapter (types +
ESM). `examples/` (script tag, ESM, iframe, TS) is served by the server at `/examples/` (D65); `examples/ts/main.ts`
is type-checked against `dist/*.d.ts` by `npm run typecheck:examples`.

Optional feed adapter (D51), a separate bundle so the chart API stays as in §1: `dist/twinchart-feed.esm.js`,
`dist/twinchart-feed.iife.js` (global `TwinChartFeed`), `dist/feed/index.d.ts`:
`createFeed(chart, { server, symbol, outputsize?, onEvent? })` → `{ setSymbol, drop, backfill, loadOlder, stats,
destroy }`. The sink it drives is `{ setHistory, prependHistory, pushBar, pushTick, setFeedStatus }` (a Chart fits).
- `backfill()`: GET the last 10 bars (an automatic one after a longer hole asks for the whole hole, at most 50 bars, so
  a hole over ~48 min keeps its older part hatched until a reload, D74) → `pushBar` each, retrying every 15 s (6 tries, D88) until the page holds the last
  closed minute (REST lags ~25–30 s); also automatic, 30 s after a new live minute: twice per history load (closes
  the seam at the live edge, D55), then whenever the new live minute skipped minutes with no ticks (a quiet symbol
  or an upstream outage; back-to-back minutes cost no call, D70). Holes that appear while one waits its 30 s (a replay
  after a reconnect) share that one call: it reaches back to the oldest and waits for the newest closed minute (D84).
- A failed history load: the same symbol keeps its candles; after a symbol switch the chart is emptied once, so the old
  symbol's candles never stay under the new name (D85). Both retry.
- Status: `offline` (+ `retryInS`) while the server has never answered, `reconnecting` once it has (D75).
- `loadOlder()`: GET 5,000 bars with `end_date` = the oldest loaded bar → `prependHistory` of the older ones; one page
  in flight, cool-down after errors, stops when nothing older exists (`stats().exhausted`, D56).

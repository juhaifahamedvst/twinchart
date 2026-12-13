![TwinChart: one portable chart core, many renderers](docs/images/banner.png)

# TwinChart

**One portable chart core, many renderers.** A lean, dependency-free live candlestick chart for the Twelve Data
hackathon (13 Dec 2026): a pure-TypeScript core (data, merge rules, time/price math) that runs in Node and the
browser, a Canvas 2D renderer, and a thin web layer.

**[▶ Open the live demo](https://twinchart-817307216482.me-central1.run.app)** · 0 runtime dependencies · 12.9 KB
minified + gzip · 132 tests (116 TypeScript, 16 Python) · every number is [measured](#measured)

![TwinChart with live BTC/USD candles, the 1-hour ghost candle behind them, the OHLC legend and the live badge](docs/images/demo.png)

| A missing minute is shown, never hidden | The same chart on a phone |
|---|---|
| <img src="docs/images/gap.png" alt="A striped band marks a minute without data; the pill counts a duplicate and a quarantined tick" width="620"> | <img src="docs/images/phone.png" alt="The demo on a 390 px wide phone screen" width="230"> |

Both are screenshots of the live demo on 13 Dec 2026. On the left, the Chaos panel removed one minute and sent a duplicate
and a too-late tick.

- **Live demo:** https://twinchart-817307216482.me-central1.run.app (live BTC/USD, ETH/USD, SOL/USD, EUR/USD, AAPL)
- **Examples:** https://twinchart-817307216482.me-central1.run.app/examples/ (script tag, ES module, iframe; TS in
  [`examples/ts/main.ts`](examples/ts/main.ts))
- Why each choice was made: [`DECISIONS.md`](DECISIONS.md) · Benchmark and user research: [`RESEARCH.md`](RESEARCH.md) ·
  API and rules: [`contracts.md`](contracts.md) · Flutter port map: [`PORTING.md`](PORTING.md)

## Two things beyond a plain candle chart

- **F1 Honest candles:** you can see whether the chart is true right now. A status badge (`live`, `live · last tick
  12 s ago`, `connected · no trades for 3 min (market may be closed)`, `reconnecting · last tick 9 s ago · retry in
  4 s`); missing minutes drawn as hatched gaps, never hidden; the forming candle in a dashed box; a dot under a
  candle that a late tick fixed; a counters pill (`dup 1 · quarantined 1`) for duplicates and too-late ticks that were
  not painted; the legend says where each bar came from (`history`, `live ticks`, `fixed by a late tick`, `forming`).
- **F2 HTF ghost:** the 1-hour (or 15-min) candle drawn faintly behind the 1-min candles, plus its own legend row.
  The forming hour's box reaches to where the hour ends, so you see where you are inside the bigger candle and how
  much of it is left, without switching timeframe. It never changes the price scale. `setOptions({ htfGhost: 900 })`,
  or `null` to turn it off.

Try the Chaos buttons in the demo (Drop socket, Duplicate, Reorder, Late, Too late, Gap): each fault is client-side
only and the candles end up the same as with no fault.

## Use it in 5 minutes

The chart fills its container, so give the container a size. Times are **UTC epoch seconds**; timeframes are
`60 | 300 | 900 | 3600`.

**Script tag** (global `TwinChart`):

```html
<div id="chart" style="height: 400px"></div>
<script src="dist/twinchart.iife.js"></script>
<script>
  const chart = TwinChart.createChart(document.getElementById('chart'));
  chart.setHistory(bars);                           // [{ time, open, high, low, close, volume? }], any order
  chart.pushTick({ time: 1765620000, price: 90123.4, seq: 1 }); // → 'applied' | 'new-bar' | 'duplicate' | …
  // later: chart.destroy();                        // frees every listener, timer, observer and canvas
</script>
```

**Live data from a TwinChart server** (the optional feed adapter, global `TwinChartFeed`): history over REST, then
live ticks over one WebSocket, with reconnect + replay, backfill and scroll-left paging built in.

```html
<script src="dist/twinchart-feed.iife.js"></script>
<script>
  const feed = TwinChartFeed.createFeed(chart, { server: location.origin, symbol: 'BTC/USD' });
  // later: feed.destroy(); chart.destroy();
</script>
```

**ES module:**

```js
import { createChart } from './dist/twinchart.esm.js';
const chart = createChart(el, { timeframe: 60, htfGhost: 3600 });
```

**TypeScript** (declarations in `dist/index.d.ts`; `package.json` maps `twinchart` and `twinchart/feed` to them):

```ts
import { createChart, type Chart, type TickResult } from 'twinchart';
import { createFeed } from 'twinchart/feed';
```

It is not on npm: run `npm ci && npm run build`, then copy `dist/` or `npm install <path to this repo>`.
[`examples/ts/main.ts`](examples/ts/main.ts) is type-checked against the built declarations by
`npm run typecheck:examples` (one `@ts-expect-error` line proves the types are real, not `any`).

**Inside an iframe:** works as is, e.g. `<iframe src="…/examples/script-tag.html?symbol=ETH/USD">`
([`examples/iframe.html`](examples/iframe.html) has a resize button). The chart listens only on its own elements,
never on `window`, and follows its container's size with a `ResizeObserver`.

## API

| Call | What it does |
|---|---|
| `createChart(el, options?)` | Creates a chart inside `el`. Options: `timeframe`, `timeZone` (IANA, labels only), `theme`, `lateWindowBuckets` (K, default 3), `maxBars` (default 50,000), `htfGhost` (default 3600, `null` = off) |
| `setHistory(bars)` | Replaces all data (sorted or not, deduped by time) |
| `prependHistory(bars)` | Adds older bars; the candles on screen stay where they are |
| `pushTick({ time, price, volume?, seq? })` | Live update; returns `'applied' \| 'new-bar' \| 'duplicate' \| 'late-fixed' \| 'late-dropped' \| 'invalid'` |
| `pushBar(bar)` | Idempotent upsert by time (REST backfill, closed bars) |
| `setTimeframe(tf)` | Instant: derived from the 1-min bars in memory, keeps your place |
| `setOptions(patch)` | Live changes: `htfGhost`, `theme`, `timeZone`, `lateWindowBuckets`, `timeframe` |
| `setFeedStatus({ state, lastTickAt?, retryInS? })` | Drives the F1 badge (no badge until the first call) |
| `resize(w?, h?)` | Fixed size, or re-measure the container |
| `on('crosshair' \| 'rangeChange' \| 'timeframe', cb)` | Events; returns an unsubscribe function |
| `getState()` | Plain JSON: visible range, OHLC summary, gaps, counters, feed |
| `debugStats()` | Live `listeners`, `timers`, `rafs`, `observers`, `bars`; all 0 after `destroy()` |
| `destroy()` | Frees everything; idempotent; afterwards every call is a safe no-op |

Feed adapter: `createFeed(chart, { server, symbol, outputsize?, onEvent? })` → `{ setSymbol, drop, backfill,
loadOlder, stats, destroy }`. Full types and rules: [`contracts.md`](contracts.md).

**Gestures:** mouse drag pans, the wheel zooms at the cursor (Shift+wheel or a horizontal wheel pans), hover shows the
crosshair. Touch: one finger pans, pinch zooms, a 400 ms long-press shows the crosshair (the OHLC readout stays in the
top legend, never under the finger; on a phone the long-press also shows the 1h ghost's numbers). **Fit** and
**Live ›** buttons sit in the corner, bigger on a touch screen.
**Keyboard** (after a click on the chart, or Tab to it): ← → pan (Shift: faster), ↑ ↓ or + − zoom, F fits, End
jumps to live, Esc hides the crosshair. Keys work only while the chart has focus, so the page and other charts keep
theirs, and Ctrl/Cmd/Alt shortcuts stay the browser's.

## Edge cases are rules, and every rule has a test

| Situation | What the chart does | Test |
|---|---|---|
| Same ticks in any order, with duplicates | Identical candles (open = lowest `seq`, close = highest, high/low = max/min) | `test/bars.test.ts` property test: 200 tick sets × 50 shuffles, run twice |
| A duplicate `seq` (even an old one from the middle) | No change, counted (`dup 1`) | `bars.test.ts` rule 3 |
| A late tick ≤ 3 minutes old | Fixes its candle (amber dot, `late-fixed`) | `bars.test.ts` rule 4 |
| A late tick for a minute that REST already closed | The REST close and volume stay: late → REST and REST → late give the same candle (D71) | `bars.test.ts` rule 5 |
| A late tick older than that | Quarantined: counted, never painted (no fake "god candle" wicks) | `bars.test.ts` rule 4 |
| A minute with no ticks | A hatched gap, never a fake bar; the REST backfill fills it when it can (also later in the session, when a live minute skips minutes, D70) | `bars.test.ts`, `frame.test.ts`, `feed.test.ts` backfill + "skips minutes" |
| The socket drops | Reconnect with `lastSeq` + `epoch` → the server replays exactly the missed ticks; else REST resync | `feed.test.ts`, `server/test_app.py` |
| The server can't be reached at load | `offline · retrying in N s`, not "reconnecting" (D75) | `feed.test.ts`, `honest.test.ts` |
| A narrow chart (a phone) | The legend and the badge wrap, so no value is cut off, in one compact box that leaves the candles visible (D72, D79) | `text.test.ts`, `overlay.test.ts` |
| A finger instead of a mouse | Fit and Live are thumb-sized and away from the newest candles (D80) | `web.test.ts` |
| Nights and weekends without bars (stocks) | Time labels never overlap (D73) | `frame.test.ts` |
| NaN / Infinity / junk input | `'invalid'`, counted, nothing changes | `bars.test.ts` D36 |
| 0 bars, a flat price, a 0×0 container | No NaN anywhere | `state.test.ts`, `pricescale.test.ts`, `frame.test.ts` |
| 5m / 15m / 1h | Exactly the aggregation of the 1-min bars; incremental == from scratch | `test/timeframe.test.ts` |
| Timeframe switch, new bars while scrolled back, older pages | The view keeps its place; 1m → 1h → 1m returns to the same minute (D76) | `state.test.ts` rules 7–9 |
| A hidden chart (`display:none`, a side panel that closes) | Keeps its place: new minutes and a timeframe switch while hidden don't move it (D82) | `state.test.ts` |
| Fast symbol switching, replies in any order | Only the newest symbol's history is shown | `feed.test.ts` |
| The history of a new symbol fails | The chart empties, so the old symbol's candles never stay under the new name; the retry fills it (D85) | `feed.test.ts` |
| A phone wakes up: a replay with several holes | One backfill reaches back to the oldest hole, up to ~48 minutes (D84) | `feed.test.ts` |
| The mouse rests on the forming candle | The `crosshair` event follows every tick (D86) | `state.test.ts` |
| Another monitor or a browser zoom, same CSS size | The canvas takes the new pixel ratio at the next redraw (D87) | `web.test.ts` |
| A container with padding, only a `min-height`, or no size + `resize(w, h)` | The whole chart shows, axes included (D77) | `test/web.test.ts` |
| `src/core` touches the DOM or a clock | The test fails | `test/purity.test.ts` |
| Keys: Ctrl+F, Ctrl+−, Alt+← | Left to the browser | `test/keys.test.ts` |

## Architecture

![Twelve Data, then the server, the feed adapter, the pure TypeScript core and the Canvas 2D renderer; the web layer feeds the core; Flutter is a future renderer](docs/images/architecture.png)

In detail, with the folder names:

```mermaid
flowchart TB
  TD["Twelve Data: REST + WebSocket"] --> SV["server/ (FastAPI): API key, seq, replay ring, cache"]
  SV --> FE["src/feed (optional): reconnect, replay, backfill"]
  OWN["or your own data"] --> BS
  FE --> BS
  subgraph CORE["src/core: pure TypeScript, no DOM, runs in node --test"]
    BS["BarStore: merge rules"] --> TC["TimeframeCache: 5m, 15m, 1h"]
    TC --> CM["ChartModel: view, scales, crosshair"]
    CM --> RM["RenderModel: plain data"]
  end
  WEB["src/platform: mouse, touch, keys"] --> CM
  RM --> CV["src/render: Canvas 2D"]
  RM -.-> FL["Flutter painter (not built)"]
```

The `RenderModel` is the seam: a Flutter `CustomPainter` can draw the same plain data. See [`PORTING.md`](PORTING.md).

## Measured

Every number here was measured; how is in the last column.

| What | Number | How |
|---|---|---|
| Runtime dependencies | 0 | `npm ls --omit=dev` is empty |
| Chart bundle (IIFE) | 69.5 KB raw · 18.6 KB gzip · 12.9 KB minified + gzip | `wc -c`, `gzip -9`, `esbuild --minify` (13 Dec 17:30) |
| Feed adapter (IIFE) | 15.9 KB raw · 4.5 KB gzip · 3.0 KB minified + gzip | same |
| Tests | 116 node + 16 pytest, all pass | `npm test`, `uv run --directory server pytest -q` |
| First load on prod | 5,000 one-minute bars in 1,617 ms cold (server cache empty, so it includes the Twelve Data REST call) · 214 ms warm (server cache) | the feed's `history` event (fetch + parse + `setHistory`), Chrome, 13 Dec 15:25 (ETH/USD cold, BTC/USD warm) |
| Timeframe switch, 20,000–25,000 bars | 1m→5m 3.2 ms · →1h 1.3 ms · →1m 1.6 ms · →15m 2.0 ms · →1m 0.8 ms | the `timeframe` event: `performance.now()` around the switch + a synchronous paint; prod, Chrome, 13 Dec 15:26, older pages loaded by panning left with the keyboard |
| Create/destroy | 100× → every `debugStats()` count 0 | the demo's "100× create/destroy" button |
| Twelve Data REST lag | a closed minute appears 25–40 s later (once between 33 and 49 s) | BTC/USD and ETH/USD polled every ~5 s for 3 minutes on prod, 13 Dec 17:57; the 33–49 s from two Gap runs. Why the backfill waits 30 s and then tries for 75 s (D55, D88) |

## Run locally

```sh
npm ci
npm test                 # node --test (core, feed adapter, purity)
npm run typecheck        # 3 configs (the core has no DOM types at all)
npm run build            # dist/: twinchart.{esm,iife}.js, twinchart-feed.{esm,iife}.js, .d.ts
npm run typecheck:examples

# Chart only, in-page synthetic feed:
npm run dev              # http://127.0.0.1:8077/demo/

# Chart + server (synthetic feed, no API key needed); also serves /examples/:
uv run --directory server pytest -q
uv run --directory server uvicorn app:app --port 8078   # http://127.0.0.1:8078/
```

Real feed locally: `FEED=twelvedata` and `TWELVE_DATA_API_KEY` in a git-ignored `.env`
(`uv run --directory server --env-file ../.env uvicorn app:app --port 8078`).

## Layout

| Path | What |
|---|---|
| `src/core/` | Pure TS: bar store + merge rules, derived timeframes, scales, chart model, render model. No DOM (a test and a DOM-free tsconfig enforce it) |
| `src/render/` | Canvas 2D painter of the render model |
| `src/platform/` | DOM: pointer/wheel/keyboard/resize/RAF, all in one `Disposer`; the key map (`keys.ts`) is pure |
| `src/feed/` | Optional WebSocket adapter (separate bundle `TwinChartFeed`); the chart never sees sockets |
| `server/` | FastAPI: one upstream Twelve Data WebSocket → `seq` + `epoch` + replay ring → browsers; REST history cache. The API key stays here |
| `examples/` | Script tag, ES module, iframe, TypeScript |
| `demo/` | The full demo: symbols, timeframes, ghost, Chaos panel, 100× create/destroy |
| `RESEARCH.md` | The benchmark: what other chart libraries do, and what users complain about |

## Data hygiene: what we protect, and what can't be protected client-side

**What we do:**
- The Twelve Data API key lives only on the server (Secret Manager in prod, a git- and docker-ignored `.env`
  locally). It goes to Twelve Data in a header, never in a URL; it is never logged or sent to a browser. The browser
  talks only to our server.
- Raw series sit in private class fields (`#bars`), never on `window`, in `data-*` attributes or in DOM text. Only the
  visible slice is turned into render data and drawn.
- One upstream WebSocket is shared by all browsers, and the history proxy has a credit guard (≤ 60 upstream calls a
  minute) and caches, so a busy page can't burn the key's credits.

**What this does not stop.** Anything sent to a browser can be read by the person using it:
- DevTools shows every `/api/history` JSON page and every WebSocket tick frame.
- Any script on the page (or a browser extension) can wrap `WebSocket` or `fetch` and copy the data, or read the
  canvas pixels. Private fields stop accidental leaks and casual scraping (`window.chart.bars`), not a determined user.
- Our `/api/history` and `/ws` are public in this demo: anyone with the URL can use them, within the rate guard.

So client-side "protection" is not security. Real protection is on the server: per-user sign-in and short-lived
tokens, an entitlement check before streaming a symbol, per-user rate limits, and licensing terms (or delayed data)
for what may be shown. Those are out of scope for this demo.

## Data & licensing

Market data comes from [Twelve Data](https://twelvedata.com) (REST `time_series` and the WebSocket price stream)
through the key the hackathon hosts gave us, used only to run this demo. The data is theirs, not ours to
redistribute. On Sunday only crypto trades; stocks and FX show `connected · no trades … (market may be closed)`.
The chart shows facts (prices, times, counts); nothing here is financial advice.

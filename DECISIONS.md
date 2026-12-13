# DECISIONS: what we chose, what we rejected, and why

Format: **D# · Decision**: chose · rejected · why · evidence. Add a line for every real choice, **including the ones
that failed**. Labels: [V] verified (link/measurement) · [A] assumption, still to check.

| # | Decision | Chose | Rejected | Why | Evidence |
|---|---|---|---|---|---|
| D1 | Rendering tech | **Canvas 2D**, two stacked canvases (main + overlay) | SVG; WebGL | SVG makes one DOM node per candle: slow at thousands of bars, and it puts the data in the DOM (hygiene). WebGL is overkill for ~1,000 visible candles and adds a shader layer that doesn't port to Flutter. Flutter's `Canvas`/`CustomPainter` maps almost 1:1 to Canvas 2D | The task: "Canvas is a good fit"; uPlot (Canvas 2D) is known for speed [V uPlot README] |
| D2 | Layering | `core/` (pure TS) → `frame.ts` render model → `render/canvas.ts`; `platform/web.ts` owns the DOM | One "chart class" that mixes math and drawing | The core runs in Node tests, and a Flutter port reuses the logic and swaps only the painter + gesture layer. The render model is the seam | The task: "core logic isn't tangled up in DOM hacks" |
| D3 | Candle correctness | **Commutative merge**: high/low = max/min, open/close by lowest/highest `seq` | "Apply in arrival order" | Arrival order breaks under reconnect replay and out-of-order delivery. A commutative merge gives the identical candle for the same ticks in any order with any duplicates, and that is property-testable | Twelve Data feed timestamps have minute precision [V brain, labs], so `seq` (assigned by our server) is the only reliable order inside a minute |
| D4 | Duplicate detection | `seq` from our server; REST data via idempotent `pushBar` | De-dup by (time, price) | The same price twice can be two real trades; only a sequence number tells a duplicate from a repeat | Merge rule 3 in `contracts.md` |
| D5 | x-axis model | **Logical index** (barSpacing, rightOffset) + **explicit gap markers** | A pure time axis with empty space | Index axes keep candles evenly spaced at every zoom (the TradingView/LWC convention). The cost is that gaps become invisible, so we draw them (F1) instead of hiding them | LWC detects gaps only if you insert explicit whitespace entries [V lightweight-charts PR #2075] |
| D6 | Higher timeframes | **Derived from the 1-min base in memory**, cached + updated incrementally | Fetch each timeframe from the API | 0 network calls per switch, so it is instant, and 1m/5m/15m/1h always agree. Fetching per timeframe costs credits (8/min on Basic) and can disagree with the live candles | Users report timeframe-switch lag "10 seconds to a minute" around the open [AR, opened by the owner 10 Dec] |
| D7 | Keep your place on a timeframe switch | Default ON (time-anchored) | Jump to the latest bar | Losing your place is a known friction. **Honest note:** TradingView added this as an opt-in setting in Nov 2024, so we don't claim it as new; we make it the default | TradingView blog "Lock chart position when switching intervals"; support 43000740649 [V] |
| D8 | Server between Twelve Data and the browser | A thin FastAPI fan-out with `seq` + `epoch` + a replay ring buffer + a history cache | The browser connecting to Twelve Data directly | (1) The API key would be in the browser: anyone can read it. (2) The Basic plan allows ONE WebSocket connection, so many viewers need a fan-out. (3) `seq` enables exact replay on reconnect | Basic plan: 1 WS connection, 8 credits/min [V brain `basic-plan-playbook.md`] |
| D9 | Build + tests | TypeScript strict, **esbuild** (ESM + IIFE), `tsc` for `.d.ts`, **`node --test`**; 0 runtime deps | Vite, Webpack, Rollup + plugins, Jest | The task: "Skip bloated build chains". esbuild is one binary and builds in ms; `node --test` is built into Node | Node 26 runs `.ts` with type stripping [A: confirm in the scaffold] |
| D10 | Beyond-TradingView feature 1 | **F1 Honest candles**: hatched gaps, open-candle marker, stale/reconnecting badge with "last tick N s ago", dup/late counters, provenance on hover | Hiding gaps; a generic "connected" dot | Traders can't tell a frozen chart from a quiet market, or see where data is missing. It also makes our edge-case handling visible to the judges | "every time there is any action in the market, Tradingview charts just stop working" [V TradingView idea "Time to leave Tradingview"]; gaps only via explicit whitespace in LWC [V] |
| D11 | Beyond-TradingView feature 2 | **F2 HTF ghost candle**: the forming + recent 1h (or 15m) candle drawn faintly behind the 1-min candles | Multi-chart layouts; a second pane | "Where am I inside the bigger candle" without switching away. Built on the same aggregation core (D6). In TradingView it needs a community Pine script | Many community scripts, e.g. "HTF Candle Overlay [LTW]" tradingview.com/script/qFnvccaB [V] = demand that the product doesn't serve natively |
| D12 | Zoom-out limit | Clamp min bar spacing (~2 px) and let the user pick the timeframe | Highcharts-style automatic data grouping | Auto grouping changes candle meaning under the user's eyes [A]; a clamp keeps the visible bar count small (only the visible slice is drawn) | Highcharts Stock `dataGrouping` merges points by `groupPixelWidth` [V highcharts.com/docs/stock/data-grouping] |
| D13 | Left out on purpose | — | Drawing tools · an indicator library · navigator minimap · log scale · panes · framework wrappers | Drawing tools are TradingView's moat and a huge scope. Twelve Data already sells indicators via its API (we expose an overlay hook). A minimap costs mobile height (pinch + "jump to live" cover it). Log scale and panes aren't needed intraday | "We want deliberate product choices" (the task) |
| D14 | Time zones | Bucketing in UTC; axis labels in the user's zone via `Intl.DateTimeFormat` (DST-safe per timestamp) | Shift timestamps by a fixed offset | Fixed offsets break across DST. Note: 1h buckets in UTC vs local differ for :30/:45 zones (e.g. India); documented, not hidden | LWC leaves time zones to the user and warns about DST [V LWC docs "Working with time zones"] |

## Added after the owner's social-media research (13 Dec, 12:50; 5 files, ~150 pains)

Labels: [V] Claude opened/verified · [AR-tool] from the owner's research tool (Reddit is blocked for Claude, so not
re-opened) · [U] link not found when Claude checked.

| # | Decision | Chose | Rejected | Why | Evidence |
|---|---|---|---|---|---|
| D15 | New bars vs the user's view | The view **never moves** when a bar arrives unless the user is pinned to the live edge; prepending older bars keeps the same candles on screen (anchor by time) | Shift the range on every new bar | Users lose their place mid-drag | LWC #1521 "Adding points or bars while scrolling leads to timescale jumps", fixed only in 5.3.0 [V]; SO 75132897 prepend hitch [AR-tool] |
| D16 | Very late ticks | Older than K buckets → **quarantined**: counted and shown in the F1 counters, not painted | Apply every late tick | Late prints paint fake "god candle" wicks and false signals | r/TradingView 18z6y94 "8AM huge candle wicks due to late prints" [AR-tool] |
| D17 | Forming bar on a timeframe switch | Derived timeframes already contain the forming bar's ticks, so a 1m → 5m switch shows the move so far | Re-fetch the higher timeframe | The re-fetched bar can disagree with the live one | r/trading212 "for the love of god…" [AR-tool] |
| D18 | Motion | **No animations, no wheel inertia**: zoom and autoscale snap instantly | Smooth zoom / eased autoscale | Traders zoom many times a minute; animation makes them wait and track motion | r/TradingView 1yg4mvi "toggle to turn off the smooth zoom" (Dec 2026) [AR-tool]; X posts [AR-tool] |
| D19 | Zoom anchor + pinch | Wheel zoom anchored at the cursor; pinch factor = finger distance ratio (symmetric in/out); one finger always pans | Zoom from the right edge; different speeds for in and out | "zoom, drag, zoom, drag" loops; asymmetric pinch | r/thinkorswim zoom threads [AR-tool]; LWC #1300 [U] |
| D20 | Autoscale | Fits the **candles only** (the HTF ghost and overlays never flatten the candles) + one-tap **Fit** and **Live** buttons (big, thumb-friendly) | Include every series; a hidden reset gesture | An MA or spike flattens candles; users get "stuck" after a bad axis drag | SO 76125330 [AR-tool]; r/Daytrading UI thread [AR-tool]; TradingView mobile auto-fit thread [AR-tool] |
| D21 | Axis width | Stable, with hysteresis (grows at once, shrinks only after a clear margin) | Width = the current widest label | A new digit (99.9 → 100.00) shoves the whole plot; resize jitter | SO 76892626, LWC #1724 [AR-tool] |
| D22 | Touch readout | On touch, the OHLC readout sits in the top legend, **never under the finger** | A tooltip at the touch point | The finger hides the candle being inspected | r/Coinbase scrubber complaint (Dec 2026) [AR-tool] |
| D23 | Where gesture math lives | `panBy`, `zoomAt`, `pinch` are **pure core functions**; the web layer only turns events into calls | Gesture math inside DOM handlers | A Flutter GestureDetector can call the same functions; the interaction rules ARE the library | r/FlutterDev "charts that don't suck" [AR-tool] |
| D24 | Zoomed-out candles (F3, stretch) | If time allows: below ~1.5 px per bar, draw a per-pixel-column min-low/max-high envelope, so wicks never disappear | LTTB/stride downsampling; a hard zoom-out cap | Downsampling deletes the peak a trader needs; caps hide history | uPlot author on HN 21207132 [AR-tool]; r/TradingView zoom-out cap (Nov 2026) [AR-tool] |
| D25 | Considered and rejected | — | **Gesture measure** (TradingView already has Shift+drag measure, and on touch it fights pan) · **Volume profile/delta** (the Twelve Data crypto WS has no bid/ask volume, so it would look precise and be fake) · **WebGL + LTTB** (idle CPU, a ~16-context cap per page, drops peaks [AR-tool]) · **Accessibility as a headline** (a deliberate omission; keyboard ←/→ only if it is free) | Focus: build fewer things reliably | The task: "Build them reliably, not broadly" |

## Added after checking the host key's plan (13 Dec, 13:13)

Facts [V]: `GET /api_usage` (1 credit) → `plan_category: "pro"`, `plan_limit: 610` credits/min. Pricing page
(twelvedata.com/pricing.md): Pro = 610 credits/min, "No daily API limits", 500 WS credits ("1 WS credit per successfully
subscribed symbol"), WS connection count not stated [U], individual plans "licensed for personal or internal use".
WS probe (0 credits): BTC/USD, ETH/USD, SOL/USD, EUR/USD, AAPL, XAU/USD all subscribe.

| # | Decision | Chose | Rejected | Why | Evidence |
|---|---|---|---|---|---|
| D26 | Which key where | **Prod = the host Pro key** (Secret Manager). **Local real-feed tests = our own Basic key** (`labs/.env`). Local default = `FEED=synthetic`. One upstream WS per server | One key everywhere | Different accounts can't knock each other's WebSocket off; the Pro connection count is unknown | `/api_usage` + pricing page [V] |
| D27 | Symbols | Upstream subscribes **BTC/USD, ETH/USD, SOL/USD, EUR/USD, AAPL** (5 of 500 WS credits); a symbol switcher in the demo | BTC/USD only | The task says "~1 event per second **per symbol**". Crypto is live on Sunday; EUR/USD + AAPL keep the URL alive for judges on weekdays. F1 says "connected · no trades for N min (market may be closed)", which is different from "reconnecting" | WS probe [V] |
| D28 | History budget | 5,000 × 1-min bars per symbol at load (~3.5 days); **scroll-left loads older pages** (`end_date`), prepended with the candles kept in place (D15); per-page server cache; a guard far below 610/min | Fetching each timeframe from the API; no cache | 610/min removes the credit squeeze, but a week of judges' traffic must never burn it. Timeframes stay derived from 1-min (D6) | `/api_usage` [V] |
| D29 | Licence honesty | README "Data & licensing": the demo uses the host-provided key for this hackathon; individual plans are personal/internal use, so a public app for end users needs a business plan; the key never leaves the server | Silence | Data hygiene includes being honest about what the data licence allows | Pricing page [V] |

## Fixed before coding: an outside contract review (13 Dec, 13:25)

An outside review (`TwinChart_4_Contract_Fixes.md`, from the owner) found 4 contract bugs. Each was checked against
`contracts.md` before applying; all 4 were real.

| # | Decision | Chose | Rejected | Why | Evidence |
|---|---|---|---|---|---|
| D30 | Duplicate detection | A bounded `seenSeq` ring + set (last 4,096 `seq`s) | Comparing only with `openSeq`/`closeSeq` | A duplicate of a middle `seq` (102 between 101 and 103) slipped through. OHLC survived (max/min is idempotent), but the F1 duplicate counter and volume did not | contracts §2/§3 rule 3 before the fix |
| D31 | Batch prepend + live options | `prependHistory(bars)` (one O(N) merge, view anchored by time) and `setOptions(patch)` (htfGhost, theme, timeZone, K) | A `pushBar` loop (O(N²) typed-array shifts); destroy + recreate to toggle F2 | Scroll-left paging (D28) and the F2 toggle need both, without stutter | contracts §1 before the fix |
| D32 | Missing volume | `NaN` in the typed array, `null` in `BarView`, "n/a" in the legend | Storing 0 | 0 is a real traded volume; showing it for "unknown" is a fake number (our own honesty rule) | contracts §3 rule 6 said "otherwise 0" |
| D33 | Where chaos runs | **Client-side only**, in the browser's feed adapter (drop = close *this* socket → real reconnect + replay; duplicate; late; local gap → backfill) | Server `POST /api/chaos/*` | On the shared prod server, one click would break the feed for every judge at once | contracts §4 before the fix |

Also taken: `canvas.width = canvas.height = 0` in `destroy()` (frees backing memory across 100× create/destroy) and
`setPointerCapture` on drag start (edge-safe drags).

| D34 | Empty/flat price range | 0 bars → `priceRange = null` + an empty state; `max === min` → ±0.5% padding ([-1, 1] at price 0); tested with 0, 1 and 50 flat bars | Plain `(p-min)/(max-min)` | Divide by zero → NaN/Infinity Y breaks rendering; likely on Sunday (AAPL and EUR/USD are closed) | Outside note `TwinChart_Sunday_Build_Reminders.md`, checked: contracts rule 10 had no guard |
| D35 | Key upload | Secret Manager version written with no trailing newline (`WriteAllBytes` of the trimmed key), never printed; the server also strips the key; the old version kept for rollback | `echo`/`Set-Content` (adds CRLF) | A trailing newline breaks the `Authorization` header | The same bug was caught in the Fri dry-run [V `2026-12-11-prod-dry-run.md` l.67] |

## Tried and changed (fill in during the build)
- …

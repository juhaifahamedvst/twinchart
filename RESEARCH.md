# RESEARCH: what existing tools do, where users hit friction, what we take

Checked on Sun 13 Dec 2026 (web search + docs; links below). [V] = seen in a source · [A] = our assumption · [AR] =
archived Reddit post the owner opened on 10 Dec.

## Benchmark

| Tool | What it does well | Friction / limits (with source) | We take | We leave |
|---|---|---|---|---|
| **TradingView (app)** | The reference UX: smooth pan/zoom, crosshair, many timeframes, drawing tools | Timeframe-switch lag "10 seconds to a minute" reported around the open [AR]; users complain charts "just stop working" when the market moves [V TradingView idea]; HTF candles on a lower timeframe need community scripts [V]; "keep chart position when changing interval" exists since Nov 2024 as an option [V] | Crosshair + OHLC legend, last-price line, keep-your-place default | Drawing tools, the indicator zoo |
| **Lightweight Charts** | Small, fast Canvas library; TradingView look | No time-zone support (convert timestamps yourself; DST pitfalls) [V docs]; gaps known only via explicit whitespace entries [V PR #2075] | Logical-index axis, barSpacing/rightOffset model | Silent gap collapsing (we draw gaps) |
| **Highcharts Stock** | Navigator, range selector, automatic `dataGrouping` for big data [V docs] | Commercial licence [A]; auto grouping changes candle width as you zoom [A] | Range presets idea (stretch) | Auto grouping, the navigator (mobile height) |
| **amCharts 5 Stock** | Period selector, comparison mode (percent axis), scrollbar with a preview, toolbar [V docs/demos] | Free with branding; a commercial licence removes it [V amcharts.com/stock-chart] | — (comparison is out of scope) | Toolbar weight |
| **Apache ECharts** | Large-data candlesticks via `large` mode, progressive rendering, `dataZoom` [V docs mirror, release notes 4.1: 200K candles] | Lag with 100K+ points + dataZoom without sampling, reported by users [V juejin.cn thread]; a big general-purpose bundle [A] | Render only the visible slice | General-purpose config surface |
| **uPlot** | Tiny (~45 KB min) and very fast Canvas 2D; OHLC supported [V npm] | **No built-in panning**; touch zoom is a demo you wire up yourself [V README] | Columnar arrays, Canvas 2D speed focus | DIY touch: we ship pan + pinch built in |
| **D3** | Total control: scales, axes, transitions | A toolkit, not a chart: you build everything; SVG-first [A] | The idea of pure scale functions (time↔x, price↔y) | SVG rendering |

## What users actually need (our pick, in priority order)
1. **Correct candles under a messy feed** (reconnects, duplicates, out-of-order, gaps): the judges test exactly this,
   and wrong candles destroy trust.
2. **Instant, consistent timeframe switching** that keeps your place: a measured friction [AR] [V].
3. **Smooth pan/zoom on touch and mouse**: missing or DIY in some libraries [V uPlot].
4. **Know when the chart is not live** (F1): user complaints [V].
5. **Bigger-candle context** without leaving the timeframe (F2): demand shown by many community scripts [V].
6. **Clean embedding + clean removal**: the judges test it; it is what app teams need.

## Owner's social-media research (13 Dec, 5 files, ~150 pains; summary)

Collected by the owner's research tool from Reddit, GitHub issues, Hacker News, Stack Overflow and X. Claude
spot-checked: LWC #1521 is real [V] (fixed only in LWC 5.3.0); LWC #592 and KLineChart #883 were not found [U]. Reddit
quotes are [AR-tool] (Reddit is blocked for Claude). Use them as "users report", never as proof of a cause.

| # | Pain users report | Where | How TwinChart answers (decision) |
|---|---|---|---|
| 1 | Timeframe switch takes 10 s to a minute | r/TradingView 1xudwc8 [AR, the owner opened it 10 Dec] | Derived timeframes, 0 network calls (D6) |
| 2 | Charts silently freeze; is the market flat or the feed broken? | r/Webull i9348x, r/Coinbase 1qvxbdj [AR-tool] | F1 badge "reconnecting · last tick N s ago" (D10) |
| 3 | Phantom 10-minute gaps that aren't real; "the trader should see a clear warning" | r/TradingView 1u4l0xa [AR-tool] | F1 hatched gaps + provenance (D5, D10) |
| 4 | Out-of-order/duplicate ticks crash or blank the chart | LWC 5.3.0 typings [V]: `update(bar)` takes only the newest bar or a later one; `update(bar, true)` can change an older one, but slower, and it replaces the whole bar, so merging ticks is the app's job; SO tag answers [AR-tool] | Commutative merge, never throws (D3, D4) |
| 5 | The view jumps when bars arrive while you scroll | LWC #1521 [V] | D15 |
| 6 | Late prints paint "god candle" wicks | r/TradingView 18z6y94 [AR-tool] | Quarantine (D16) |
| 7 | Smooth-zoom wobble wastes 1–2 s per action | r/TradingView 1yg4mvi (Dec 2026) [AR-tool] | No animation (D18) |
| 8 | Zoom anchor unpredictable; pinch speed differs in/out | r/thinkorswim [AR-tool]; LWC #1300 [U] | D19 |
| 9 | Autoscale includes an MA/spike; recovery is hidden | SO 76125330, r/Daytrading [AR-tool] | D20 |
| 10 | Axis width changes shove the plot; resize shake | SO 76892626, LWC #1724 [AR-tool] | D21 |
| 11 | Touch readout under the thumb | r/Coinbase 1ydtjca (Dec 2026) [AR-tool] | D22 |
| 12 | Flutter chart packages can't do a TradingView-like chart; "interaction + data rules are the library" | r/FlutterDev 1ixf07w, 1c1n9ft [AR-tool] | Pure core incl. gesture math (D2, D23) |

**What the research says to ignore** (distribution complaints, not engine problems): drawing caps, ads, delayed forex,
Pine lock-in, broker lag. And volume-profile delta without real bid/ask volume (D25).

## Sources
- TradingView: Lock chart position when switching intervals: https://www.tradingview.com/blog/en/lock-chart-position-switch-intervals-48558
- TradingView support 43000740649: https://in.tradingview.com/support/solutions/43000740649
- HTF Candle Overlay [LTW]: https://www.tradingview.com/script/qFnvccaB/ · more: https://in.tradingview.com/scripts/highertimeframecandles/
- "Time to leave Tradingview" (user idea): https://in.tradingview.com/chart/BTCUSD/ChGaKaA6-Time-to-leave-Tradingview
- LWC time zones: https://tradingview.github.io/lightweight-charts/docs/time-zones
- LWC gaps PR #2075: https://github.com/tradingview/lightweight-charts/pull/2075
- uPlot (npm/README): https://npmjs.com/package/uplot
- Highcharts Stock data grouping: https://www.highcharts.com/docs/stock/data-grouping · Understanding Highcharts Stock: https://www.highcharts.com/docs/stock/understanding-highcharts-stock
- amCharts 5 Stock Chart: https://amcharts.com/stock-chart/ · comparing prices demo: https://www.amcharts.com/demos/stock-chart-comparing-prices/
- ECharts large datasets (docs mirror): https://www.mintlify.com/apache/echarts/guides/performance · release notes: https://echarts.apache.org/v4/en/changelog.html · user report: https://juejin.cn/post/7024029951015780389
- Reddit (opened by the owner 10 Dec; quoted only as "users report"):
  https://www.reddit.com/r/TradingView/comments/1xudwc8/lag_from_switching_time_frames ·
  https://www.reddit.com/r/TradingView/comments/1ot9tfl/sluggish_lag_in_dubai

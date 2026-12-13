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

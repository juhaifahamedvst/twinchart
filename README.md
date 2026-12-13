# TwinChart

**One portable chart core, many renderers.** A lean, dependency-free live candlestick chart for the Twelve Data
hackathon (13 Dec 2026): a pure-TypeScript core (data, merge rules, time/price math) that runs in Node and the
browser, a Canvas 2D renderer, and a thin web layer. 0 runtime dependencies.

- **Live demo:** https://twinchart-817307216482.me-central1.run.app (live BTC/USD, ETH/USD, SOL/USD, EUR/USD, AAPL)
- Why each choice was made: [`DECISIONS.md`](DECISIONS.md) · API and rules: [`contracts.md`](contracts.md)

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

## Run locally

```sh
npm ci
npm test                 # node --test (core, feed adapter, purity)
npm run build            # dist/: twinchart.{esm,iife}.js, twinchart-feed.{esm,iife}.js, .d.ts

# Chart only, in-page synthetic feed:
npm run dev              # http://127.0.0.1:8077/demo/

# Chart + server (synthetic feed, no API key needed):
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
| `src/platform/` | DOM: pointer/wheel/resize/RAF, all in one `Disposer` |
| `src/feed/` | Optional WebSocket adapter (separate bundle `TwinChartFeed`); the chart never sees sockets |
| `server/` | FastAPI: one upstream Twelve Data WebSocket → `seq` + `epoch` + replay ring → browsers; REST history cache. The API key stays here |

## Data hygiene (honest)

The API key lives only on the server (Secret Manager in prod) and goes to Twelve Data in a header, never in a URL.
Raw series sit in private class fields, not on `window` or in the DOM, and only the visible slice is drawn. But
anything sent to a browser can be read by its user: client-side "protection" is not security.

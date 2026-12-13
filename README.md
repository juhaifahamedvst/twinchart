# TwinChart

**One portable chart core, many renderers.** A lean, dependency-free live candlestick chart for the Twelve Data
hackathon (13 Dec 2026): a pure-TypeScript core (data, merge rules, time/price math) that runs in Node and the
browser, a Canvas 2D renderer, and a thin web layer. 0 runtime dependencies.

- **Live demo:** https://twinchart-817307216482.me-central1.run.app (live BTC/USD, ETH/USD, SOL/USD, EUR/USD, AAPL)
- Why each choice was made: [`DECISIONS.md`](DECISIONS.md) · API and rules: [`contracts.md`](contracts.md)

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

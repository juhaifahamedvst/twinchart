# TwinChart: build rules for Claude Code (Twelve Data hackathon, Sun 13 Dec 2026)

**TwinChart = one portable chart core, many renderers.** A lean charting library built from scratch: a pure-TypeScript
core (state, data, time/price math) that runs anywhere (browser, Node, ported to Flutter later), plus a Canvas 2D
renderer and a thin web platform layer for today.

Read first, every session: `PRD.md` (what "done" means) · `contracts.md` (API, types, merge rules, server messages) ·
`DECISIONS.md` (why; add to it) · `STATE.md` (where we are) · `RESEARCH.md` (the benchmark).

## The clock (Dubai, GMT+4)
- **K** to 13:30 core bars + timeframe + tests · **L 15:00** live URL · **G 16:30** golden path in prod ·
  **T 17:30** F1 + F2 · **Z 18:15** freeze · **19:12** public GitHub repo + prod running · 19:12–20:12 the owner records
  a 2-minute video explaining the code.
- Cut order if late: keyboard → iframe example → local-time labels → F2 → the 1h timeframe.
- **Never cut:** commutative bars + tests, reconnect/replay, gaps, pan/zoom/pinch/crosshair, timeframe switch,
  clean `destroy()`, layer separation, prod deploy, README, DECISIONS.md.

## Hard rules from the task (judges check these)
1. **No third-party charting code.** No Chart.js, Lightweight Charts, uPlot, ECharts, D3, Highcharts, amCharts. We write
   the scales, layout and rendering ourselves. **0 runtime dependencies** in `src/`.
2. **No frontend framework, no bloated build chain.** TypeScript strict + esbuild (ESM + IIFE bundles) + `tsc` for
   `.d.ts`. Tests: `node --test` (Node 26 runs `.ts` by stripping types; if that fights us, fall back to vitest and
   write it in DECISIONS.md).
3. **Layers stay separate:**
   - `src/core/` is **pure**: no `window`, `document`, `HTMLElement`, `requestAnimationFrame`, `performance`,
     `setTimeout`. Time comes in as numbers. It must run in `node --test`.
   - `src/render/` draws a **render model** (plain data from `core/frame.ts`) onto Canvas 2D. No business logic.
   - `src/platform/web.ts` owns DOM: pointer/wheel/keyboard/ResizeObserver/RAF/timers, all registered in one
     `Disposer`.
   - `src/feed/` (optional WS adapter) is outside the core; the chart never knows about sockets.
4. **API** (`contracts.md`): `createChart(el, opts)` → `setHistory`, `prependHistory`, `pushTick`, `pushBar`,
   `setTimeframe`, `setOptions`, `setFeedStatus`, `resize`, `on`, `getState`, `debugStats`, `destroy`. Nothing else is
   public. Works from a `<script>` tag (IIFE global
   `TwinChart`), ESM import, and TS (`.d.ts`).
5. **`destroy()` frees everything**: every listener, RAF, timer, observer, canvas (set `canvas.width = canvas.height =
   0` before removing it, to free the backing memory). `debugStats()` returns the live counts; after destroy they are
   all 0. Test it (100× create/destroy in the demo). Drags call `setPointerCapture` on `pointerdown` (release on
   `pointerup`/`pointercancel`), so a fast drag past the edge never loses its release.
5b. **Chaos is client-side only** (contracts §4, D33): never fault the shared upstream WebSocket on the server.
6. **Data hygiene:** raw series live in private class fields (`#bars`), never on `window`, never in `dataset`/DOM text.
   Render only the visible slice. Be honest in the README: anything sent to a browser can be read; the API key stays on
   the server; client-side "protection" is not security.
7. **Edge cases are rules, not luck** (`contracts.md` §Merge rules): ticks merge commutatively (same ticks, any order,
   any duplicates → identical candle); gaps are explicit; reconnect replays by `seq`, else REST backfill. Every rule
   has a test.

## Universal rules (from the owner's brain; do not break)
- **API key:** only in `.env` (local, git- and docker-ignored) and Secret Manager (prod, secret `twelvedata-key`).
  Never print, log, commit or put it in a URL; REST uses the `Authorization: apikey <key>` header. Load locally with
  `uv run --env-file .env …`. The browser never sees it.
- **Twelve Data Basic plan:** ONE upstream WebSocket connection; 8 credits/min, 800/day. Stop every local real-feed
  server before a prod deploy. Sunday: only crypto trades live (BTC/USD streams on our key [V]); feed timestamps have
  minute precision [V]. Prefer the synthetic feed locally.
- **Ports:** port 8000 is the owner's Django: never touch it. Run local servers on 8077–8079.
- **Deploy (proven Fri/Sat):** from this folder: `gcloud meta list-files-for-upload` (no `.env`!) →
  `gcloud run deploy twinchart --source . --region me-central1 --allow-unauthenticated --timeout 3600 --min-instances 1
  --max-instances 1 --session-affinity --no-cpu-throttling --set-secrets "TWELVE_DATA_API_KEY=twelvedata-key:latest"
  --quiet` (+ env vars as needed). Check `/health`.
- **Tests before features.** Run `npm test` before every commit and deploy. Small diffs; no unrelated refactors.
- **Verify, don't recall:** for any API (Canvas, Pointer Events, Twelve Data, Cloud Run), check the docs or run it.
  Never invent a number; every number in README/DECISIONS is measured (say how).
- **Facts, never financial advice** in any UI text.
- **Context hygiene:** auto-compact is OFF. At each checkpoint (K, L, G, T, Z) update `STATE.md`, commit, then the owner
  types `/clear` and says "read STATE.md". Short prompts; no subagents.
- **DECISIONS.md is a deliverable:** every real choice gets a line: chose / rejected / why / evidence. Add the ones that
  fail too ("tried X, it broke because Y").
- **Effort:** `/effort high` for building; `xhigh` only for a bug that survives 2 tries (RSVP: reproduce → shrink →
  verify one change → prevent with a test).

## Working with the owner
Simple English, short sentences. Decide; ask only if blocking. Show what changed and how it was verified. End with the
next action.

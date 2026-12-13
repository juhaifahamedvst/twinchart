# PRD: TwinChart (one portable chart core, many renderers)

**Users** (evidence in `RESEARCH.md`):
1. **App teams** embedding live charts (Twelve Data's API customers): drop it in, feed it, trust it, remove it cleanly,
   port the logic to Flutter later.
2. **Traders** using those apps: know whether the chart is true right now, and see the bigger-candle context without
   clutter.

**One line:** a lean, dependency-free charting library whose candles stay correct under any feed chaos, with a core that
runs outside the browser.

## Acceptance criteria (1:1 with the judging bullets)

| # | Judging bullet | Done when (demo-able + tested) |
|---|---|---|
| AC1 | **Live feed, scales, edge cases** | History (≥ 3 days of BTC/USD 1-min) renders at once, then live ticks update the last candle with no flicker. Kill the WS → amber badge → resume → replayed ticks → candles identical to a no-fault run. Duplicates are no-ops; out-of-order ticks fix their own bucket; missing intervals show as hatched gaps. Scales and candles stay consistent across zoom, pan, resize and 1m/5m/15m/1h switches (property tests + manual check). |
| AC2 | **API, integration, cleanup** | A judge wires it in < 5 min from the README: `<script>` IIFE, ESM and TS examples all work; it also works inside an iframe. Touch: drag pans, pinch zooms, long-press shows the crosshair. `destroy()` → `debugStats()` all 0; 100× create/destroy in the demo leaves 0. |
| AC3 | **Architecture and portability** | `src/core/` has zero DOM references (a grep test enforces it) and runs in `node --test`. The renderer consumes a plain render model. `PORTING.md` maps each core type to Dart. 0 runtime dependencies. |
| AC4 | **Product judgment, UX, wow** | Focused, reliable basics (pan/zoom/pinch, crosshair + OHLC legend, timeframe switch keeping your place, jump-to-live, last-price line, local-time labels) + **F1 Honest candles** (gaps, open-candle marker, stale badge, dup/late counters, provenance on hover) + **F2 HTF ghost candle**. Each has a "why" in DECISIONS.md. |
| AC5 | **Decision-making** | `DECISIONS.md`: every major choice with what we rejected and why, including what failed. `RESEARCH.md`: 7 tools benchmarked with links. |
| AC6 | **Data hygiene** | No raw series on `window` or in the DOM (private fields); only the visible slice is drawn; the key is server-side only; the README has an honest "what can't be protected client-side" section. |

## UX rules (from the research; each is a decision in DECISIONS.md D15–D23)
1. The view never moves when a bar arrives, unless the user is at the live edge; prepending history keeps candles in place.
2. No animations and no wheel inertia: everything snaps instantly.
3. Wheel zoom is anchored at the cursor; pinch is symmetric; one finger always pans.
4. Autoscale fits the candles only; big **Fit** and **Live** buttons.
5. Axis width is stable (hysteresis); resizing doesn't shake the axes.
6. On touch, the OHLC readout sits in the top legend, never under the finger.
7. A timeframe switch keeps the same instant in view and keeps the forming bar.
8. Late prints older than K buckets are quarantined (counted, not painted).

## Failure states (each has a visible UI state, never a frozen chart)
1. Feed down at load → history still renders, badge "offline · retrying in N s".
2. WS drops mid-session → badge "reconnecting · last tick N s ago" → replay from `lastSeq` or REST backfill.
3. Server restarted (new `epoch`) → resync via REST; no duplicate candles.
4. A minute with no ticks while connected → hatched "no data" gap, filled if REST later has the bar.
5. A late tick older than K buckets → dropped and counted (visible counter), REST backfill corrects history.
6. History request fails / credit guard → cached data + a clear message; retry with backoff.
7. Container resized to 0×0 or hidden → no errors; it re-renders on show.

## Out of scope (deliberate; reasons in DECISIONS.md)
Drawing tools · an indicator library · WebGL · SVG rendering · auto data grouping · navigator minimap · log scale ·
multiple panes · any framework wrapper.

# STATE (update at every checkpoint, then commit, then /clear)

- **Now:** 18:03 · **CODE FROZEN.** Sweeps 2–5, the phone check and the final suite (D71–D88) are live as revision
  `twinchart-00014-62m`, verified in prod · prod URL: https://twinchart-817307216482.me-central1.run.app
- **Deadlines (from the hosts, passed on by the owner):** GitHub commit before **19:30** · form + video before **20:30**.
- **Decoded by:** the coach window (Hackathon-Prep), 12:15–12:45. `/hackday` was NOT used (its template assumes
  Lightweight Charts + MCP, which the task bans/doesn't ask for).
- **Files:** CLAUDE.md · PRD.md · contracts.md · DECISIONS.md (D1–D88) · PORTING.md · `examples/` · RESEARCH.md · STATE.md · code in `src/`, `test/`, `server/`

- **13:30:** outside review applied (D30–D33): `seenSeq` ring, `prependHistory` + `setOptions`, volume NaN/null,
  client-side-only chaos, canvas zeroing + pointer capture. **Start K now.**

## Done at K (13:52) [V]
- **Scaffold:** `package.json` (0 runtime deps; devDeps esbuild 0.28.2, typescript 7.0.2, @types/node), scripts
  `test` · `typecheck` (3 configs) · `build` (ESM + IIFE + d.ts) · `dev` (esbuild serve on 127.0.0.1:8077, smoke-tested
  200). `tsconfig.core.json` = no DOM lib in the core (D40). Source imports use `.ts` extensions (Node needs them).
- **Core:** `src/core/types.ts`, `src/core/bars.ts` (BarStore: merge rules 1–6 + 11, seenSeq ring, pushBar,
  setHistory, prependHistory, maxBars, findGaps, change log), `src/core/timeframe.ts` (aggregate, DerivedSeries,
  TimeframeCache). `src/index.ts` exports only types + `version` until createChart exists.
- **Tests:** 30 pass in 2.3 s (`npm test`); typecheck 0 errors; build OK. Mutation check: 3 planted bugs each caught.
- **Decisions:** D36–D41 + "Tried and changed". contracts.md: `'invalid'`, `invalid` counter, rule 11, change log.

## Done at step 3 (14:07) [V]
- **Core:** `timescale.ts` (index axis + pure gestures + `{time,x}` anchor), `pricescale.ts` (autoscale, D34 guard,
  nice ticks, axis width), `state.ts` (`ChartModel`, headless), `frame.ts` (RenderModel, visible slice only).
- **Render/platform:** `render/canvas.ts` + `theme.ts` (2 canvases), `platform/disposer.ts`, `platform/web.ts`
  (pointer capture, pinch, wheel, ResizeObserver, one RAF, Fit/Live buttons), `src/chart.ts` (`createChart`, full
  contract API). `demo/index.html` = synthetic in-page feed + tf buttons + 100× stress (`npm run dev` →
  http://127.0.0.1:8077/demo/).
- **Tests:** 53 pass (`npm test`); typecheck 0 errors; build OK (IIFE 53.5 KB). Chrome check: candles + live ticks,
  pan/zoom/tf switch, 100× create/destroy → all 0. D42–D48 in DECISIONS.md.
- **Moved to G:** touch long-press crosshair · scroll-left paging trigger (demo calls `prependHistory` on
  `rangeChange`) · Chaos panel. **At T:** F1 badge/open marker/counters UI, F2 ghost (`ghost: []`, `badge: null` in the
  frame today).

## Done at L (14:24) [V]
- **Server** `server/app.py` (+ `pyproject.toml`, `uv.lock`, 14 pytest): one upstream TD WS (header `X-TD-APIKEY`),
  `seq` per symbol, `epoch`, 2,000-tick ring, replay/resync, `ping` 15 s, history cache + 60/min guard, synthetic
  feed (`FEED=synthetic` local default). Serves `/demo` + `/dist`; `/` → `/demo/`.
- **Feed adapter** `src/feed/` (separate bundle `TwinChartFeed`, 10 KB): buffers ticks during history loads,
  reconnect with `lastSeq` + `epoch`, 35 s watchdog, resync, `setSymbol`, `drop()` (chaos). 5 node tests.
- **Demo**: server mode when `/api/symbols` answers (symbol buttons + "Drop socket" + feed line in the footer), else the
  in-page synthetic feed (`npm run dev` still works).
- **Docker**: node:26-slim build → python:3.14-slim + uv; local `docker build` + run OK (291 MB).
- **Secret** `twelvedata-key` v2 = host Pro key (32 bytes, no newline), v1 (Basic) kept enabled. Rollback:
  `gcloud secrets versions disable 2 --secret twelvedata-key`.
- **Prod:** https://twinchart-817307216482.me-central1.run.app (revision twinchart-00001-hgk, deployed 14:23). `/health` live, all 5 symbols `subscribed`, `fails=[]`; BTC/ETH/EUR ticking. Chrome: 5,000 bars in 993 ms, live ticks, Drop socket → reconnect 1, 1m→5m 2.0 ms. Logs show no key.
- Tests: 58 node + 14 pytest; typecheck 0. D49–D54 in DECISIONS.md.

## Done at G (14:42) [V]
- **Feed adapter:** `backfill()` (auto: 30 s after a new live minute, retry every 15 s ×4 until REST has the closed
  minute, twice per history load → closes the seam; REST lags ~25–30 s [V prod]) and
  `loadOlder()` (`end_date` = oldest bar, overlap filtered, one in flight, cool-down, `exhausted`). `FeedSink` now has
  `pushBar` + `prependHistory`. 4 new tests.
- **Server:** latest pages with `outputsize ≤ 50` cached 10 s (D59); synthetic keeps 20,000 bars (4 pages). 1 new pytest.
- **Demo:** Chaos panel = a sink wrapper (Drop, Duplicate, Reorder 5, Late, Too late, Gap → backfill), held ticks
  cleared on symbol switch; paging on `rangeChange`; footer shows backfills / oldest / pages.
- **Web:** touch long-press crosshair (400 ms, 8 px slop; 2nd finger = pinch; `contextmenu` prevented).
- **Tests:** 63 node + 15 pytest; typecheck 0; build OK (IIFE 55.0 KB, feed ~15 KB). Commits `a89fcf7`, `9e5d85c`,
  `9ca30f4`.
- **Prod** revision `twinchart-00004-zkv` (14:48; 00002 at 14:38 had the 5 s backfill + wall-clock Gap, both fixed), `/health` live, 5 symbols subscribed. Chrome on prod: 5,000 bars in
  1,367 ms; after 2 backfills **0 gaps at the live edge**; 3 real pages (+4,999 each, Twelve Data `end_date` is
  inclusive) to 20,000 bars, join exact (older page ends at the old oldest bar, 0 holes); Drop → reconnect 1, replayed
  1; Duplicate → `duplicate`; tf 1m→5m 5.0 ms, →1h 1.5 ms, →1m 0.8 ms with 20,000 bars.
- Local (synthetic): Too late → `late-dropped`; Reorder 5 → 5× `applied`; Gap → hatched gap → backfill → 0 gaps;
  long-press (synthetic touch events) → crosshair, no pan; quick move → pan; 100× create/destroy → all 0.
- **Prod chaos [V 10:49–10:53 UTC]:** Gap → hatched gap at 10:51:02 → 2 backfill retries while REST lagged → closed
  at 10:51:33 (0 gaps); Late alone → `late-fixed`. Seam on load: 2 auto backfills + 1 retry, 0 gaps.
- **Still unexplained (minor):** one extra `late-fixed 1` in the first local chaos run (4 chaos actions overlapping;
  not reproduced since).

## Done at T (15:10) [V]
- **F1:** pure `badgeFor()` in `frame.ts` (live / `live · last tick N s ago` / `connected · no trades for N min (market
  may be closed)` after 60 s / `connecting…` / `reconnecting · last tick N s ago · retry in N s` / `offline · retrying
  in N s`); no badge until the first `setFeedStatus`; last tick = newest of `lastTickAt` and the chart's own arrival
  time (glue passes `Date.now()`); `setHistory` forgets it (symbol switch). Counters pill (`dup 1 · quarantined 1`).
  Dashed box on the forming candle, amber dot under late-fixed candles, provenance words in the legend. 1 s overlay
  clock (`WebHost.startClock`) only after a feed status, in the Disposer.
- **F2:** ghost bars from the `TimeframeCache` (only when above the current tf), span = their own candles on the index
  axis, forming bucket reaches to its end (dashed), ghost legend row (`1h O H L C · forming|closed`), never in the
  autoscale. Demo button cycles Ghost 1h → 15m → off.
- **Tests:** 78 node (15 new: `test/honest.test.ts`, `test/ghost.test.ts`) + 15 pytest; typecheck 0; build OK
  (IIFE 64.8 KB). D60–D64 + one "Tried and changed" line. contracts.md + README updated.
- **Local (synthetic, Chrome):** Duplicate + Too late → pill `dup 1 · quarantined 1`; server stopped → `reconnecting ·
  last tick 9 s ago · retry in 4 s`; restarted → resync → `live`; Late → `late-fixed` + amber dot + pill; 5m shows 1h
  ghosts (switch 1.6 ms), 1h shows none; 100× create/destroy → all 0; a chart with a feed status → `timers: 1` →
  destroy → all 0.
- **Prod:** revisions `twinchart-00005-9lt` then `twinchart-00006-w7k` (15:08, the symbol-switch fix). `/health`
  live, 5 symbols subscribed. Chrome: BTC/USD ghosts + `● live` + ghost legend; AAPL (Sunday) → `live · waiting for
  the first tick`.
- Commits `dbb516a`, `1105e5f`.

## Done at Z (15:28) [V]
- **Examples** (`examples/`, served at `/examples/`, D65): `script-tag.html` (IIFE + feed adapter, `?symbol=`),
  `esm.html` (own data, crosshair event, tf, destroy), `iframe.html` (+ resize button), `ts/main.ts` type-checked
  against `dist/*.d.ts` (`npm run typecheck:examples`; removing its `@ts-expect-error` → 1 error). `package.json`
  exports `twinchart/feed`. Server mounts `/examples`; Dockerfile copies it; 1 new pytest.
- **README:** 5-minute usage (script tag, feed, ESM, TS, iframe), API table, gestures + keyboard, edge cases → tests,
  architecture, Measured table (each number with how), "what can't be protected", Data & licensing.
- **PORTING.md** (AC3, D67): type map, file map, platform map, tests-first order; Dart names marked [U].
- **Keyboard** (D66): pure `src/platform/keys.ts` + one `keydown` on the focused chart wrapper (never `window`);
  ←/→ pan, ↑/↓/+/− zoom at the right edge, F fit, End live, Esc; Ctrl/Cmd/Alt left to the browser.
  `test/keys.test.ts` (5); mutation caught.
- **Tests:** 83 node + 16 pytest; typecheck 0; examples typecheck 0; build OK (IIFE 66.6 KB raw / 12.3 KB min+gzip).
- **Prod:** revision `twinchart-00007-wzq` (15:23). `/health` live; `/examples/*` 200. Chrome on prod: iframe example
  live, click + ← pans inside the frame (parent scroll 0); demo: 3–4 pages loaded by keyboard panning (24,999 bars),
  tf switch 0.8–3.2 ms; history 5,000 bars 1,617 ms cold (ETH/USD) / 214 ms warm (BTC/USD).
- Local (synthetic): all 3 examples, destroy → all 0, canvases removed; demo keys; 100× create/destroy → all 0.
- Commits `3ee3d6c`, `3a1c9f8`, `a41c697`, `6995c0e` + this checkpoint.

## Published early (15:29) [V] (D69)
- The GitHub repo https://github.com/juhaifahamedvst/twinchart was already PUBLIC with 1 commit. Count-only key scan
  (both keys vs full history + tracked files): **0 / 0 / 0 / 0**, stash 0; positive control found the variable
  name 13×. Author email kept (owner's call). Pushed `662ab44..0d84c0b`; GitHub `main` = local `main`.
- Before the push: 83 node + 16 pytest pass. Prod `/health` live, 5 symbols subscribed; `/demo/` and the 3
  `/examples/` pages 200.

## Freeze-window loop (until 18:15) — after `/clear` + "read STATE.md", run this
**Rule:** only bug fixes, each with a test; no features. Bug = reproduce → shrink → failing test → fix → mutation
check → `npm test` → commit → `git push origin main` (public) → deploy → verify in prod → log it below.
1. **Local:** `npm test` (116) · `npm run typecheck` · `npm run typecheck:examples` · `npm run build` ·
   `uv run pytest -q` in `server/` (16). All must be green.
2. **Prod:** `/health` live + 5 symbols subscribed · `/demo/` + `/examples/*` 200.
3. **Chrome on prod demo** (the footer refreshes every 500 ms: wait ~0.7 s before reading it): drag, wheel, keys
   ←/−/End (click the chart first) · tf 1m→5m→15m→1h→1m · Ghost button · Chaos: Drop, Duplicate, Too late,
   Reorder 5, Gap (~2 min), Late (70 s) · all 5 symbols · 100× create/destroy → all 0 · each example `destroy()` →
   all 0 · console errors 0 · SOL/USD left open ~5 min → no hatched gap stays at the live edge.
4. Deploy = CLAUDE.md command (+ `--update-env-vars FEED=twelvedata`); first: no local server on 8077–8079 and
   `gcloud meta list-files-for-upload` has no `.env`.

**Sweep 1 (15:30–15:59) [V]:** read all of `src/`, `server/app.py`, demo, examples.
- **Bug fixed (D70, commit `9003450`, revision `twinchart-00008-zx9`):** gaps later in the session never filled
  (the feed adapter backfilled only twice per history load). Reproduced on prod before the fix: SOL/USD gap at 11:47
  UTC, REST had the bar by 11:50, chart still hatched, backfills stuck at 2. After the fix [V 11:57 UTC]: SOL tick
  after a quiet minute → backfill at 11:57:03 → `gaps in view 0`. BTC: no call for back-to-back minutes (request log
  11:52:52, 11:53:32 + retry 11:53:47, then none until the Gap chaos). Test "skips minutes" + 2 mutations caught.
- **Checked, not a bug:** drag released outside the iframe (Chrome real mouse: hovering after release does not pan,
  pointer capture works) · volume text (prod has no fractional volumes) · console errors 0.
- **Prod sweep after deploy [V 11:52–11:59 UTC]:** tf switch 1.1–1.8 ms; keys work; Drop → reconnect 1, replayed 1;
  Duplicate → `duplicate`; Too late → `late-dropped`; Reorder 5 → 5× `applied`; Gap → hatched → 3 REST retries →
  filled 11:55:49; Late → `late-fixed`; 5 symbols 5,000 bars in 0.9–1.5 s; ETH seam gap closed at 35 s; 100×
  create/destroy → all 0; script-tag + ESM examples destroy → all 0, canvases 2 → 0.
- 84 node + 16 pytest; typecheck 0; examples typecheck 0; build OK (IIFE 66.6 KB, feed IIFE 15.5 KB).

**Sweep 2 (16:15–16:31) [V]:** re-read `src/`, server, demo, tests; 5 bugs, each test-first + mutations; deployed as
`twinchart-00009-xcc` at 16:27 (rollback: `twinchart-00008-zx9`). 94 node + 16 pytest; typecheck 0.
- **D71** late tick after REST closed its minute changed the close. Prod [V 12:28 UTC]: REST wrote the 12:27 BTC bar at
  12:28:48, the held tick (47,664.42) landed at 12:28:56 → `late-fixed`, the candle kept the REST close 47,666.08 =
  `/api/history`.
- **D72** legend + badge wrap on a narrow chart. Prod: the demo in a 390 px iframe shows O H L C V + provenance.
- **D73** time labels never overlap. Prod: AAPL 1h at 2.1 px per bar, labels 5 Nov … 10 Dec apart.
- **D74** backfill asks for the whole hole (10–50 rows). Prod: 14 bars cut off the history in the browser → hole
  12:19 → 12:34 UTC → one call with 17 rows → 0 gaps [V 12:35:13 UTC].
- **D75** `offline · retrying in N s` until the first welcome. Local Chrome, a dead port → shown.
- Regression on prod: tf switches, Duplicate, Too late, Drop, Reorder 5, 100× create/destroy → all 0; console errors 0.

**Sweep 3 (16:30–16:41) [V]:** 3 bugs, deployed as `twinchart-00010-t97` at 16:37 (rollback: `twinchart-00009-xcc`).
99 node + 16 pytest; typecheck 0; build OK (IIFE 67.9 KB, feed IIFE 15.3 KB); prod bundles = local build (`cmp`).
- **D76** 1m → 1h → 1m came back up to 59 minutes off. Prod demo: scrolled back, 1m → 1h → 1m → the same pixels.
- **D77** a padded container cut off the axes; `resize(w, h)` in an unsized container showed nothing. Prod: padding,
  unsized + `resize(500, 150)`, only `min-height` → wrapper = canvas in all 3, destroy → all 0.
- **D78** the demo scrolled sideways on a phone. Prod: demo + 4 example pages at 390 px → `scrollWidth` 390.
- Regression on prod: 4 tf switches 0.9–1.6 ms; 5 symbols, 5,000 bars in 183–1,132 ms; Duplicate, Too late, Drop,
  Reorder 5; Gap → hatched → retry → filled 12:40:34 UTC; 100× create/destroy → all 0; console errors 0.
- **Seen, not fixed (not wrong):** SOL/USD prices show 5 decimals (`57.26000`), because FX prices need them; past
  50,000 bars (`maxBars`, 10 pages) the demo stops paging without saying so.

**Phone check (16:42–16:55) [V]:** asked for by the owner. Real phone emulation (headless Chrome, DevTools protocol, real
touch) at 390×664, 390×844, 360×640, 844×390. 3 fixes, deployed as `twinchart-00011-67h` at 16:51 (rollback:
`twinchart-00010-t97`). 104 node + 16 pytest; typecheck 0; prod bundles = local build.
- **Worked already:** drag, pinch (39 → 16 → 39 bars), long-press, Live, no accidental page zoom or scroll.
- **D79** the wrapped legend (D72) hid the candles → one compact box; the 1h ghost's text only with the long-press.
- **D80** Fit / Live 48×40 and 54×40 px on touch, bottom left; the mouse layout is unchanged.
- **D81** demo CSS under 480 px: chart 317 → 428 px of 664, 265 → 394 px of 640; all 17 buttons visible; empty favicon.
- Prod after the deploy: all gestures + a tap on Fit and Live, 0 page errors. Desktop: 4 tf switches 1.0–2.2 ms, 5
  symbols, Duplicate, Too late, Drop, Reorder 5, Late → `late-fixed`, 100× create/destroy → all 0, 0 console errors.
- **Real phone:** Android Chrome OK (owner, ~17:05: drag, pinch, long-press, Fit). **Not checked:** iOS Safari, rotation
  on a real phone.

**Sweep 4 (17:07–17:17) [V]:** an outside checklist (manager window); bugs + docs only. Deployed as `twinchart-00012-wxx`
at 17:15 (rollback: `twinchart-00011-67h`). 109 node + 16 pytest; typecheck 0; prod bundles = local build (`cmp`).
- **D82** a hidden chart lost its place. The fix in the checklist (ignore 0×0) was not enough: a panel closing with an
  animation passes 12 px first, and the bug came back. Same script on prod before and after, `display:none` and
  400 → 100 → 12 → 0 px: rev 11 `1360..1453 → 1370..1463` and 1m → 1h = 3 bars; rev 12 the same range and 25 bars.
- **D83** iPhone: prefixed `user-select` + `touch-callout`. **Not tested on iOS.**
- New test: fast symbol switching, replies out of order → only the newest history (removing the check now fails a test).
- Docs: RESEARCH.md linked in the README; the Lightweight Charts `update()` fact corrected; DECISIONS heading cleaned.
- Regression on prod: 4 symbol switches in 485 ms → only BTC/USD; tf switches 0.6–1.3 ms; Duplicate, Too late, Drop →
  reconnect 1; 100× create/destroy → all 0; console errors 0; the load seam closed
  after 1 backfill (0 gaps at 13:16:38 UTC).

**Sweep 5 (17:20–17:40) [V]:** re-read `src/`, server, demo; 4 bugs, each test-first, 9 mutations caught. Deployed as
`twinchart-00013-46f` at 17:33 (rollback: `twinchart-00012-wxx`). 115 node + 16 pytest; typecheck 0; prod bundles = local
build (`cmp`).
- **D84** several holes in one replay (a phone that was locked, SOL/USD): only the last 10 minutes were filled. Prod, real
  REST data, the last 30 bars cut off and 4 ticks replayed through a fake socket: 4 gaps → one call of 32 rows → 0 gaps.
- **D85** a failed symbol switch kept the old symbol's candles. Prod, the AAPL request forced to 502 in the browser:
  0 bars + "history failed", then 5,000 bars after the retry.
- **D86** the `crosshair` event now follows ticks on the hovered candle. Prod, ESM example, mouse still: the close changes.
- **D87** a new pixel ratio at the same CSS size. Prod, ratio overridden to 2.5: canvas 1921 → 4288 px.
- Regression on prod: 4 tf switches 0.8–1.5 ms; 5 symbols, 5,000 bars in 850–1,387 ms (BTC warm 141 ms); real mouse drag,
  wheel, End, −; Duplicate, Too late, Drop → reconnect 1, Reorder 5; the load seam closed (0 gaps at 13:35:44 UTC); 100×
  create/destroy → all 0. Gap → hatched 13:37:02 → 3 retries → filled 13:37:49 UTC; Late → `late-fixed`.
- Console: 0 errors from our code. One exception at 17:36 ("message channel closed before a response was received") is
  Chrome's extension messaging; our code has no such call (searched `src`, `demo`, `examples`, `dist`).
- **Seen, not fixed (heals itself):** after a reconnect the last live minute keeps its live close until the next live tick
  triggers a backfill.

**Final suite (17:41–18:03) [V]:** asked for by the owner. One weak spot fixed (D88), deployed as `twinchart-00014-62m` at 17:58
(rollback: `twinchart-00013-46f`).
- **Local:** 116 node + 16 pytest; typecheck 0; examples typecheck 0; build OK. **Fresh clone** of the public repo (before D88):
  `npm ci`, 115 node + 16 pytest, build = the same bundles.
- **Core stress run:** 15,000 random operations on the headless chart → no NaN, times in order, 5m/15m/1h = from scratch.
- **Local app:** demo, 3 examples; server killed and restarted → `reconnecting` → 1 resync → live, 0 gaps.
- **Prod, rev 13:** 5 symbols, 4 tf switches, ghost, real drag, wheel and keys, paging to 15,000 bars, all 6 Chaos actions,
  examples destroy → all 0, 390 px pages, 0 ERROR logs, 0 replies of 5xx; private files → 404.
- **Prod, rev 14:** bundles = local build; 5 symbols, tf 1.0–2.2 ms, Duplicate, Too late, Drop, Gap → filled 14:01:33 UTC,
  100× create/destroy → all 0, 2 examples destroy → all 0.
- **D88** both Gap runs were filled on the last of 4 tries → now 6 tries (75 s).
- **Known limits:** a gap older than ~48 min stays hatched until a reload; after a reconnect the last live minute can show a
  slightly wrong close until the next tick; iPhone Safari not tested.

## Next (in order)
6. ~~Loop until 18:15~~ done. No more code changes or deploys.
7. ~~Publish~~ done at 15:29 (D69).
8. **Before 19:30, last check:** `git status -sb` → `## main...origin/main` (in sync) · `gh repo view juhaifahamedvst/twinchart
   --json visibility,defaultBranchRef` → PUBLIC + latest commit · prod `/health` → live, 5 symbols subscribed.
9. **Form + video before 20:30.** Video hygiene: never show `.env` or the host email; close the Gmail / Slack / Secret Manager tabs;
   `cls` (or a fresh terminal) before recording.

## Decisions log
D1–D88 in DECISIONS.md. Add new ones as they happen.

## Open bugs
- none known after the final suite (D71–D88)

## Host answers (Slack / email)
- **Feed key: the hosts gave a personal API key** (email from the host, 13 Dec; "just for you, don't share it").
  - The owner puts it in `twinchart\.env` as `TWELVE_DATA_API_KEY=…` (git- and gcloud-ignored). Never print, log or
    commit it; never show `.env` or the email on screen in the video.
  - At **L**: add it to Secret Manager as a NEW version of `twelvedata-key` through a no-print pipe from `.env`
    (rollback = `gcloud secrets versions disable <n> --secret twelvedata-key`). Our own Basic key stays as the older
    version (fallback).
  - The login/password in that email are not needed for the build: don't use them.
  - **✅ 13:10, in `twinchart\.env` (git + gcloud ignored) and probed (0 credits) [V]:** BTC/USD streams ~1 tick/s
    (Binance), heartbeats OK; WS timestamps have **minute precision** (all ticks in a minute share one `timestamp`),
    so our server-side `seq` is required. **Subscribe test: BTC/USD, ETH/USD, EUR/USD, AAPL, SOL/USD, XAU/USD all
    `success`, 0 fails** (our own Basic key failed ETH pairs), so the host key is a bigger plan. In 40 s: BTC 9,
    EUR/USD 5, ETH 4 events.
  - **Use it:** one upstream connection (by design; the host plan's connection limit is unknown [U]) subscribed to
    **BTC/USD, ETH/USD, SOL/USD** (crypto trades on Sunday) → the server fans out per symbol (`seq` per symbol) → the
    demo gets a **symbol switcher** ("~1 event per second **per symbol**" in the task). Credit limits for history are
    unknown [U] → keep the 60 s cache + credit guard.
  - **Plan [V 13:13]: PRO** (`/api_usage`: `plan_category: "pro"`, `plan_limit: 610`/min; pricing: no daily limit,
    500 WS credits, personal/internal licence). → DECISIONS D26–D29: prod = Pro key; local real-feed = our Basic key
    (`labs/.env`) or `FEED=synthetic`; symbols BTC/USD, ETH/USD, SOL/USD, EUR/USD, AAPL; 5,000 1-min bars per symbol +
    scroll-left paging; README "Data & licensing".
  - Load it locally with a relative path (uv splits paths with spaces): from a folder without spaces in the relative
    path, e.g. `uv run --env-file ../../../../twinchart/.env …` from `labs/`, or `--env-file .env` from `twinchart/`.
- prepared code allowed? · video format? · judging criteria?: fill in when the hosts answer.

## Research folded in (12:50–13:05)
The owner's 5 social-media research files → DECISIONS D15–D25, RESEARCH.md §"Owner's social-media research", PRD UX
rules, contracts §3 rules 9–10 + §3b gesture math. Features unchanged: F1 Honest candles, F2 HTF ghost; F3 wick-true
zoom-out = stretch (cut first).

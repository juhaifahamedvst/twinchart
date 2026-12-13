# STATE (update at every checkpoint, then commit, then /clear)

- **Now:** ~14:10 · **step 3 done** (ahead of the 14:35 box) → next: **L** (server/app.py + Dockerfile + deploy) ·
  prod URL: none yet
- **Decoded by:** the coach window (Hackathon-Prep), 12:15–12:45. `/hackday` was NOT used (its template assumes
  Lightweight Charts + MCP, which the task bans/doesn't ask for).
- **Files:** CLAUDE.md · PRD.md · contracts.md · DECISIONS.md (D1–D41) · RESEARCH.md · STATE.md · code in `src/`, `test/`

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

## Done at step 3 (14:10) [V]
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

## Next (in order)
4. **L** (now → 15:00): `server/app.py` (contracts §4, `FEED=synthetic` default) + Dockerfile (node build stage →
   python) → LIST → deploy → live BTC/USD at the public URL.
   - **Upload the host Pro key first (D35): no print, no trailing newline**, from `twinchart\` in PowerShell:
     ```powershell
     $key = (Get-Content .env | Where-Object { $_ -match '^TWELVE_DATA_API_KEY=' } | Select-Object -First 1) -replace '^TWELVE_DATA_API_KEY=', ''
     $tmp = [System.IO.Path]::GetTempFileName()
     [System.IO.File]::WriteAllBytes($tmp, [System.Text.Encoding]::UTF8.GetBytes($key.Trim()))
     gcloud secrets versions add twelvedata-key --data-file="$tmp"
     Remove-Item $tmp -Force
     ```
     Keep the older (Basic) version enabled; rollback = `gcloud secrets versions disable <new> --secret twelvedata-key`.
     Then **LIST**: `gcloud meta list-files-for-upload`, and `.env` must NOT be listed.
5. **Video hygiene (19:12):** never show `.env` or the host email; close the Gmail/Slack/Secret Manager tabs; `cls` (or a
   fresh terminal) before recording.

## Decisions log
D1–D48 in DECISIONS.md. Add new ones as they happen.

## Open bugs
- none yet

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

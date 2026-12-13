# STATE (update at every checkpoint, then commit, then /clear)

- **Now:** 12:45 · step **K** (Kill risk) · prod URL: none yet
- **Decoded by:** the coach window (Hackathon-Prep), 12:15–12:45. `/hackday` was NOT used (its template assumes
  Lightweight Charts + MCP, which the task bans/doesn't ask for).
- **Files:** CLAUDE.md · PRD.md · contracts.md · DECISIONS.md (D1–D14) · RESEARCH.md · STATE.md

- **13:30:** outside review applied (D30–D33): `seenSeq` ring, `prependHistory` + `setOptions`, volume NaN/null,
  client-side-only chaos, canvas zeroing + pointer capture. **Start K now.**

## Next (in order)
1. **Scaffold** (≤ 15 min): `package.json` (scripts: `build` = esbuild ESM + IIFE + `tsc --emitDeclarationOnly`,
   `test` = `node --test`, `dev`), `tsconfig.json` (strict, ES2022, DOM lib only for `src/render` + `src/platform`), the
   folders `src/core`, `src/render`, `src/platform`, `src/feed`, `test`, `demo`, `examples`, `server`. Confirm that
   `node --test` runs `.ts` on Node v26.13.0 (record it in D9).
2. **K core** (to 13:30): `src/core/bars.ts` + `src/core/timeframe.ts` + tests:
   - a property test: random ticks, shuffled + duplicated 50× → identical bars;
   - duplicate `seq` → no-op; late within K → `late-fixed`; older → `late-dropped` + counter;
   - history/live overlap on the open minute; a gap is detected between bars;
   - derived 5m/15m/1h equal a direct aggregation; an incremental update of the last derived bar;
   - a no-DOM test: grep `src/core` for `window|document|HTMLElement|requestAnimationFrame|setTimeout` = 0.
3. 13:30–14:20: `timescale.ts`, `pricescale.ts`, `state.ts`, `frame.ts` (+ tests) → `render/canvas.ts` + `index.ts`
   `createChart` on a synthetic in-page feed → `demo/index.html` on localhost:8077.
   - pricescale tests (D34): 0 bars, 1 flat bar (O=H=L=C=200.0), 50 identical flat bars → every Y finite, labels valid.
4. **L** 14:20–15:00: `server/app.py` (contracts §4, `FEED=synthetic` default) + Dockerfile (node build stage →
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
D1–D14 in DECISIONS.md. Add new ones as they happen.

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

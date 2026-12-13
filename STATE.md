# STATE (update at every checkpoint, then commit, then /clear)

- **Now:** 12:45 · step **K** (Kill risk) · prod URL: none yet
- **Decoded by:** the coach window (Hackathon-Prep), 12:15–12:45. `/hackday` was NOT used (its template assumes
  Lightweight Charts + MCP, which the task bans/doesn't ask for).
- **Files:** CLAUDE.md · PRD.md · contracts.md · DECISIONS.md (D1–D14) · RESEARCH.md · STATE.md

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
4. **L** 14:20–15:00: `server/app.py` (contracts §4, `FEED=synthetic` default) + Dockerfile (node build stage →
   python) → LIST → deploy → live BTC/USD at the public URL.

## Decisions log
D1–D14 in DECISIONS.md. Add new ones as they happen.

## Open bugs
- none yet

## Host answers (Slack)
- prepared code allowed? · feed key? · video format? · judging criteria?: fill in when the hosts answer.

// Feed adapter (outside the core; the chart never sees sockets): TwinChart server (contracts §4) → a chart.
// History over REST, live ticks over one WebSocket, reconnect with hello{lastSeq, epoch} → server replay,
// resync → history refetch. Ticks that arrive while history loads are buffered and applied after setHistory.
// REST also closes the seam at the live edge (a small backfill after a new live minute, D55) and pages older
// history on demand (loadOlder, D56).

import type { BarInput, FeedStatus, TickInput, TickResult } from '../core/types.ts';
import { Disposer, type Listenable, type Scheduler } from '../platform/disposer.ts';

/** The part of a Chart the feed drives. */
export interface FeedSink {
  setHistory(bars: BarInput[]): void;
  prependHistory(bars: BarInput[]): void;
  pushBar(bar: BarInput): void;
  pushTick(tick: TickInput): TickResult;
  setFeedStatus(s: FeedStatus): void;
}

export interface SocketLike extends Listenable {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
}

export type ServerMessage =
  | { type: 'welcome'; epoch: string; replayed: number; symbol?: string }
  | { type: 'tick'; symbol: string; t: number; price: number; seq: number }
  | { type: 'resync' }
  | { type: 'status'; upstream: 'live' | 'reconnecting' }
  | { type: 'ping'; t: number }
  | { type: 'error'; error: string };

export type FeedEvent =
  | ServerMessage
  | { type: 'history'; bars: number; ms: number }
  | { type: 'history-error'; error: string; retryInS: number }
  | { type: 'backfill'; bars: number; complete: boolean }
  | { type: 'older'; bars: number; exhausted: boolean };

export interface FeedOptions {
  /** Server origin, e.g. `location.origin` or `https://twinchart-….run.app`. */
  server: string;
  symbol: string;
  /** 1-min bars to load, max 5,000 (default). */
  outputsize?: number;
  /** Diagnostics hook (welcome.replayed, resync, history timing…). */
  onEvent?: (e: FeedEvent) => void;
  /** Injected for tests; defaults are the browser's. */
  deps?: {
    WebSocket?: new (url: string) => SocketLike;
    fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
    scheduler?: Scheduler;
    now?: () => number;
    random?: () => number;
  };
}

export interface FeedStats {
  state: FeedStatus['state'];
  symbol: string;
  epoch: string | null;
  lastSeq: number | null;
  lastReplayed: number;
  reconnects: number;
  resyncs: number;
  buffered: number;
  /** Time of the oldest loaded bar (paging cursor). */
  oldest: number | null;
  pages: number;
  backfills: number;
  /** No older history exists: loadOlder() does nothing. */
  exhausted: boolean;
  listeners: number;
  timers: number;
}

export interface Feed {
  /** Switch symbol: a new `hello` on the same socket + a history load. */
  setSymbol(symbol: string): void;
  stats(): FeedStats;
  /** Chaos (client-side only, D33): close this browser's socket → a real reconnect with hello{lastSeq} → replay. */
  drop(): void;
  /** REST backfill: upsert the last 10 one-minute bars (closes a seam or a local gap; rule 5). Retries every 15 s
   * (6 tries) until the page holds the last closed minute. */
  backfill(): void;
  /** Scroll-left paging: prepend up to 5,000 bars before the oldest loaded one. One page in flight at a time. */
  loadOlder(): void;
  /** Idempotent: closes the socket, cancels fetches and timers. */
  destroy(): void;
}

const WATCHDOG_MS = 35_000; // the server pings every 15 s when idle
const MAX_BUFFER = 5_000;
const OPEN = 1;
const BACKFILL_ROWS = 10;
const BACKFILL_MAX_ROWS = 50; // the server keeps pages of <= 50 rows fresh (10 s cache, D59): a retry needs that
const BACKFILL_DELAY_MS = 30_000; // Twelve Data REST closes a minute ~25-30 s after it ends (D55)
const BACKFILL_RETRY_MS = 15_000;
const BACKFILL_TRIES = 6; // = 75 s of patience (REST can be ~50 s late, D88); then give up: a later hole or a resync tries again
const AUTO_BACKFILLS = 2; // per history load: the seam, then the first full live minute
const PAGE_ROWS = 5_000;

type HistoryBody = { bars?: BarInput[]; error?: string; retryInS?: number };

const isoUtc = (sec: number): string => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');

function oldestTime(bars: readonly BarInput[]): number | null {
  let min = Infinity;
  for (const b of bars) if (Number.isFinite(b?.time) && b.time < min) min = b.time;
  return min === Infinity ? null : min;
}
function newestTime(bars: readonly BarInput[]): number | null {
  let max = -Infinity;
  for (const b of bars) if (Number.isFinite(b?.time) && b.time > max) max = b.time;
  return max === -Infinity ? null : max;
}

class WsFeed implements Feed {
  #sink: FeedSink;
  #opts: FeedOptions;
  #d: Disposer;
  #WS: new (url: string) => SocketLike;
  #fetch: NonNullable<NonNullable<FeedOptions['deps']>['fetch']>;
  #now: () => number;
  #random: () => number;

  #symbol: string;
  #ws: SocketLike | null = null;
  #wsOff: (() => void)[] = [];
  #watchdogOff: (() => void) | null = null;
  #state: FeedStatus['state'] = 'connecting';
  #epoch: string | null = null;
  #lastSeq: number | null = null;
  #lastTickAt: number | undefined;
  #attempt = 0;
  #lastReplayed = 0;
  #reconnects = 0;
  #resyncs = 0;

  #loading = false;
  #gen = 0; // history generation: a stale fetch result is ignored
  #shown: string | null = null; // the symbol whose bars the chart holds
  #buffer: Extract<ServerMessage, { type: 'tick' }>[] = [];
  #abortHistory: (() => void) | null = null;
  #aborts = new Set<AbortController>(); // every request in flight; destroy() aborts them all
  #dead = false;

  #lastBucket: number | null = null; // newest minute seen (history or live): a bigger one = a minute closed
  #autoBackfills = 0;
  /** The holes that wait for one backfill: the last bar before the oldest one, and the newest minute wanted (D84). */
  #hole: { from: number | null; want: number } | null = null;
  #backfillBusy = false;
  #backfills = 0;
  #oldest: number | null = null;
  #exhausted = false;
  #olderBusy = false;
  #olderRetryAt = 0;
  #pages = 0;

  constructor(sink: FeedSink, opts: FeedOptions) {
    this.#sink = sink;
    this.#opts = opts;
    this.#symbol = opts.symbol;
    const deps = opts.deps ?? {};
    this.#WS = deps.WebSocket ?? (WebSocket as unknown as new (url: string) => SocketLike);
    this.#fetch = deps.fetch ?? ((url, init) => fetch(url, init));
    this.#now = deps.now ?? (() => Date.now());
    this.#random = deps.random ?? Math.random;
    this.#d = new Disposer(
      deps.scheduler ?? {
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
        clearTimeout: (id) => globalThis.clearTimeout(id),
        requestFrame: () => 0, // the feed never draws: no animation frames
        cancelFrame: () => {},
      },
    );
    this.#status('connecting');
    this.#loadHistory();
    this.#connect();
  }

  // ---------- socket ----------
  #connect(): void {
    if (this.#dead) return;
    const url = this.#opts.server.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
    const ws = new this.#WS(url);
    this.#ws = ws;
    this.#wsOff = [
      this.#d.listen(ws, 'open', () => this.#hello()),
      this.#d.listen<{ data: unknown }>(ws, 'message', (e) => this.#onMessage(e.data)),
      this.#d.listen(ws, 'close', () => this.#lost()),
      this.#d.listen(ws, 'error', () => this.#lost()),
    ];
    this.#armWatchdog();
  }

  #hello(): void {
    const ws = this.#ws;
    if (!ws || ws.readyState !== OPEN) return;
    const fresh = this.#lastSeq === null;
    ws.send(JSON.stringify({ type: 'hello', symbol: this.#symbol, lastSeq: this.#lastSeq, epoch: fresh ? null : this.#epoch }));
  }

  /** The socket is gone (close, error or watchdog): detach it and schedule a reconnect with backoff + jitter. */
  #lost(): void {
    const ws = this.#ws;
    if (!ws) return;
    for (const off of this.#wsOff) off();
    this.#wsOff = [];
    this.#ws = null;
    this.#watchdogOff?.();
    this.#watchdogOff = null;
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    if (this.#dead) return;
    this.#attempt++;
    const delayS = Math.min(15, 2 ** (this.#attempt - 1)) * (0.5 + this.#random() / 2);
    // Never welcomed yet = the server can't be reached: offline (PRD failure state 1, D75).
    this.#status(this.#epoch === null ? 'offline' : 'reconnecting', Math.ceil(delayS));
    this.#d.timeout(() => {
      this.#reconnects++;
      this.#connect();
    }, delayS * 1000);
  }

  #armWatchdog(): void {
    this.#watchdogOff?.();
    this.#watchdogOff = this.#d.timeout(() => this.#lost(), WATCHDOG_MS);
  }

  #onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    let m: ServerMessage;
    try {
      m = JSON.parse(data) as ServerMessage;
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    this.#armWatchdog();
    switch (m.type) {
      case 'welcome':
        if (m.symbol !== undefined && m.symbol !== this.#symbol) return; // an answer to an older hello
        if (this.#epoch !== null && m.epoch !== this.#epoch) this.#lastSeq = null; // server restarted: new seq space
        this.#epoch = m.epoch;
        this.#attempt = 0;
        this.#lastReplayed = m.replayed;
        break;
      case 'tick':
        if (m.symbol !== this.#symbol || !Number.isFinite(m.seq)) return;
        this.#lastSeq = this.#lastSeq === null ? m.seq : Math.max(this.#lastSeq, m.seq);
        this.#lastTickAt = this.#now() / 1000;
        if (this.#loading) {
          this.#buffer.push(m);
          if (this.#buffer.length > MAX_BUFFER) this.#buffer.shift();
        } else {
          this.#apply(m);
        }
        break;
      case 'resync':
        this.#resyncs++;
        this.#loadHistory();
        break;
      case 'status':
        this.#status(m.upstream === 'live' ? 'live' : 'reconnecting');
        break;
      default:
        break;
    }
    this.#opts.onEvent?.(m);
  }

  #apply(m: Extract<ServerMessage, { type: 'tick' }>): void {
    this.#sink.pushTick({ time: m.t, price: m.price, seq: m.seq });
    const b = Math.floor(m.t / 60) * 60;
    const prev = this.#lastBucket;
    if (prev !== null && b <= prev) return;
    this.#lastBucket = b;
    // A new live minute: the previous one closed (or REST history ended early = a seam). Backfill it (D55).
    // After the first two, only when minutes were skipped: a quiet symbol (SOL/USD) or an upstream outage left
    // hatched gaps that REST can fill (PRD failure state 4, D70). Back-to-back minutes cost no call.
    if (this.#autoBackfills > 0) this.#autoBackfills--;
    else if (prev === null || b - prev <= 60) return;
    if (this.#hole) {
      // A replay after a reconnect brings several holes at once (a quiet symbol): one call fills them all (D84).
      this.#hole.want = b - 60;
      return;
    }
    this.#hole = { from: prev, want: b - 60 };
    const gen = this.#gen;
    this.#d.timeout(() => {
      const hole = this.#hole;
      if (gen !== this.#gen || !hole) return;
      this.#hole = null;
      // Enough rows to reach back to the last bar before the oldest hole (+1: a minute closes while we wait), D74.
      const span = hole.from === null ? 0 : (hole.want - hole.from) / 60 + 3;
      this.#backfill(hole.want, BACKFILL_TRIES, Math.min(BACKFILL_MAX_ROWS, Math.max(BACKFILL_ROWS, span)));
    }, BACKFILL_DELAY_MS);
  }

  #status(state: FeedStatus['state'], retryInS?: number): void {
    this.#state = state;
    const s: FeedStatus = { state };
    if (this.#lastTickAt !== undefined) s.lastTickAt = this.#lastTickAt;
    if (retryInS !== undefined) s.retryInS = retryInS;
    this.#sink.setFeedStatus(s);
  }

  // ---------- history ----------
  #loadHistory(retry = 0): void {
    if (this.#dead) return;
    const gen = ++this.#gen;
    this.#hole = null;
    this.#abortHistory?.();
    if (retry === 0) this.#buffer = []; // ticks from before this request are covered by the history it returns
    this.#loading = true;
    const t0 = this.#now();
    const n = Math.max(1, Math.min(5000, this.#opts.outputsize ?? 5000));
    const url = this.#historyUrl(n);
    const fail = (error: string, retryInS: number): void => {
      if (this.#dead || gen !== this.#gen) return;
      if (this.#shown !== null && this.#shown !== this.#symbol) {
        this.#shown = null;
        this.#sink.setHistory([]); // the old symbol's candles must not stay under the new symbol's name (D85)
      }
      this.#opts.onEvent?.({ type: 'history-error', error, retryInS });
      this.#d.timeout(() => {
        if (gen === this.#gen) this.#loadHistory(retry + 1);
      }, retryInS * 1000);
    };
    const req = this.#request(url);
    this.#abortHistory = req.abort;
    req.done
      .then(({ ok, status, body }) => {
        if (this.#dead || gen !== this.#gen) return;
        if (!ok || !Array.isArray(body.bars)) {
          fail(body.error ?? `HTTP ${status}`, body.retryInS ?? Math.min(30, 2 ** (retry + 1)));
          return;
        }
        this.#sink.setHistory(body.bars);
        this.#shown = this.#symbol;
        this.#loading = false;
        this.#oldest = oldestTime(body.bars);
        this.#exhausted = false;
        this.#lastBucket = newestTime(body.bars);
        this.#autoBackfills = AUTO_BACKFILLS;
        const buffered = this.#buffer;
        this.#buffer = [];
        for (const m of buffered) this.#apply(m);
        this.#opts.onEvent?.({ type: 'history', bars: body.bars.length, ms: this.#now() - t0 });
      })
      .catch((e: unknown) => {
        if ((e as { name?: string })?.name === 'AbortError') return;
        fail(String((e as Error)?.message ?? e), Math.min(30, 2 ** (retry + 1)));
      });
  }

  #historyUrl(n: number, endSec?: number): string {
    let url =
      this.#opts.server.replace(/\/$/, '') +
      `/api/history?symbol=${encodeURIComponent(this.#symbol)}&interval=1min&outputsize=${n}`;
    if (endSec !== undefined) url += `&end_date=${encodeURIComponent(isoUtc(endSec))}`;
    return url;
  }

  /** One GET; its AbortController is tracked so destroy() cancels every request in flight. */
  #request(url: string): { done: Promise<{ ok: boolean; status: number; body: HistoryBody }>; abort: () => void } {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctl) this.#aborts.add(ctl);
    const done = this.#fetch(url, ctl ? { signal: ctl.signal } : undefined)
      .then(async (r) => ({ ok: r.ok, status: r.status, body: ((await r.json()) ?? {}) as HistoryBody }))
      .finally(() => {
        if (ctl) this.#aborts.delete(ctl);
      });
    return { done, abort: () => ctl?.abort() };
  }

  // ---------- public ----------
  backfill(): void {
    this.#backfill(this.#lastBucket === null ? null : this.#lastBucket - 60, BACKFILL_TRIES);
  }

  /** `want` = the newest closed minute the page must hold; until it does, retry (REST lags the live feed). */
  #backfill(want: number | null, tries: number, rows = BACKFILL_ROWS): void {
    if (this.#dead || this.#loading || this.#backfillBusy) return;
    this.#backfillBusy = true;
    const gen = this.#gen;
    const retry = (): void => {
      if (tries > 1 && !this.#dead && gen === this.#gen) {
        this.#d.timeout(() => {
          if (gen === this.#gen) this.#backfill(want, tries - 1, rows);
        }, BACKFILL_RETRY_MS);
      }
    };
    this.#request(this.#historyUrl(rows))
      .done.then(({ ok, body }) => {
        if (this.#dead || gen !== this.#gen) return;
        const bars = ok && Array.isArray(body.bars) ? body.bars : [];
        for (const b of bars) this.#sink.pushBar(b); // idempotent upsert by time (rule 5)
        if (bars.length) this.#backfills++;
        const newest = newestTime(bars);
        const complete = want === null || (newest !== null && newest >= want);
        this.#opts.onEvent?.({ type: 'backfill', bars: bars.length, complete });
        if (!complete) retry();
      })
      .catch(() => retry())
      .finally(() => {
        this.#backfillBusy = false;
      });
  }

  loadOlder(): void {
    const oldest = this.#oldest;
    if (this.#dead || this.#loading || this.#olderBusy || this.#exhausted || oldest === null) return;
    if (this.#now() < this.#olderRetryAt) return; // cool-down after an error: panning must not spam the server
    this.#olderBusy = true;
    const gen = this.#gen;
    // end_date = the oldest bar itself, not one minute before: an overlap is filtered out here, while a minute
    // skipped by an exclusive end_date would be a fake gap (D56).
    this.#request(this.#historyUrl(PAGE_ROWS, oldest))
      .done.then(({ ok, status, body }) => {
        if (this.#dead || gen !== this.#gen) return;
        if (!ok || !Array.isArray(body.bars)) {
          const retryInS = body.retryInS ?? 10;
          this.#olderRetryAt = this.#now() + retryInS * 1000;
          this.#opts.onEvent?.({ type: 'history-error', error: body.error ?? `HTTP ${status}`, retryInS });
          return;
        }
        const older = body.bars.filter((b) => Number.isFinite(b?.time) && b.time < oldest);
        if (older.length === 0) {
          this.#exhausted = true;
        } else {
          this.#sink.prependHistory(older);
          this.#oldest = oldestTime(older);
          this.#pages++;
        }
        this.#opts.onEvent?.({ type: 'older', bars: older.length, exhausted: this.#exhausted });
      })
      .catch(() => {
        if (gen === this.#gen) this.#olderRetryAt = this.#now() + 10_000;
      })
      .finally(() => {
        this.#olderBusy = false;
      });
  }

  setSymbol(symbol: string): void {
    if (this.#dead || symbol === this.#symbol) return;
    this.#symbol = symbol;
    this.#lastSeq = null;
    this.#lastTickAt = undefined;
    this.#oldest = null;
    this.#olderRetryAt = 0;
    this.#loadHistory();
    this.#hello();
  }

  drop(): void {
    if (!this.#dead) this.#lost();
  }

  stats(): FeedStats {
    const d = this.#d.stats();
    return {
      state: this.#state,
      symbol: this.#symbol,
      epoch: this.#epoch,
      lastSeq: this.#lastSeq,
      lastReplayed: this.#lastReplayed,
      reconnects: this.#reconnects,
      resyncs: this.#resyncs,
      buffered: this.#buffer.length,
      oldest: this.#oldest,
      pages: this.#pages,
      backfills: this.#backfills,
      exhausted: this.#exhausted,
      listeners: d.listeners,
      timers: d.timers,
    };
  }

  destroy(): void {
    if (this.#dead) return;
    this.#dead = true;
    for (const ctl of this.#aborts) ctl.abort();
    this.#aborts.clear();
    this.#lost();
    this.#d.dispose();
    this.#buffer = [];
  }
}

export function createFeed(chart: FeedSink, options: FeedOptions): Feed {
  return new WsFeed(chart, options);
}

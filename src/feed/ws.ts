// Feed adapter (outside the core; the chart never sees sockets): TwinChart server (contracts §4) → a chart.
// History over REST, live ticks over one WebSocket, reconnect with hello{lastSeq, epoch} → server replay,
// resync → history refetch. Ticks that arrive while history loads are buffered and applied after setHistory.

import type { BarInput, FeedStatus, TickInput, TickResult } from '../core/types.ts';
import { Disposer, type Listenable, type Scheduler } from '../platform/disposer.ts';

/** The part of a Chart the feed drives. */
export interface FeedSink {
  setHistory(bars: BarInput[]): void;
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
  | { type: 'history-error'; error: string; retryInS: number };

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
  listeners: number;
  timers: number;
}

export interface Feed {
  /** Switch symbol: a new `hello` on the same socket + a history load. */
  setSymbol(symbol: string): void;
  stats(): FeedStats;
  /** Chaos (client-side only, D33): close this browser's socket → a real reconnect with hello{lastSeq} → replay. */
  drop(): void;
  /** Idempotent: closes the socket, cancels fetches and timers. */
  destroy(): void;
}

const WATCHDOG_MS = 35_000; // the server pings every 15 s when idle
const MAX_BUFFER = 5_000;
const OPEN = 1;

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
  #buffer: Extract<ServerMessage, { type: 'tick' }>[] = [];
  #abort: AbortController | null = null;
  #dead = false;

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
    this.#status('reconnecting', Math.ceil(delayS));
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
    this.#abort?.abort();
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    this.#abort = abort;
    if (retry === 0) this.#buffer = []; // ticks from before this request are covered by the history it returns
    this.#loading = true;
    const t0 = this.#now();
    const n = Math.max(1, Math.min(5000, this.#opts.outputsize ?? 5000));
    const url =
      this.#opts.server.replace(/\/$/, '') +
      `/api/history?symbol=${encodeURIComponent(this.#symbol)}&interval=1min&outputsize=${n}`;
    const fail = (error: string, retryInS: number): void => {
      if (this.#dead || gen !== this.#gen) return;
      this.#opts.onEvent?.({ type: 'history-error', error, retryInS });
      this.#d.timeout(() => {
        if (gen === this.#gen) this.#loadHistory(retry + 1);
      }, retryInS * 1000);
    };
    this.#fetch(url, abort ? { signal: abort.signal } : undefined)
      .then(async (r) => {
        const body = (await r.json()) as { bars?: BarInput[]; error?: string; retryInS?: number };
        if (this.#dead || gen !== this.#gen) return;
        if (!r.ok || !Array.isArray(body.bars)) {
          fail(body.error ?? `HTTP ${r.status}`, body.retryInS ?? Math.min(30, 2 ** (retry + 1)));
          return;
        }
        this.#sink.setHistory(body.bars);
        this.#loading = false;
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

  // ---------- public ----------
  setSymbol(symbol: string): void {
    if (this.#dead || symbol === this.#symbol) return;
    this.#symbol = symbol;
    this.#lastSeq = null;
    this.#lastTickAt = undefined;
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
      listeners: d.listeners,
      timers: d.timers,
    };
  }

  destroy(): void {
    if (this.#dead) return;
    this.#dead = true;
    this.#abort?.abort();
    this.#lost();
    this.#d.dispose();
    this.#buffer = [];
  }
}

export function createFeed(chart: FeedSink, options: FeedOptions): Feed {
  return new WsFeed(chart, options);
}

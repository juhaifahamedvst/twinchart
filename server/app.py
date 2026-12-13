"""TwinChart server (contracts §4): the API key stays here.

One upstream Twelve Data WebSocket → seq per symbol + epoch + replay ring → many browsers. REST history with a cache
and a credit guard. Serves the built library (`/dist`) and the demo (`/demo`).

Local:  uv run --directory server uvicorn app:app --port 8078          (FEED=synthetic, no key needed)
Prod:   FEED=twelvedata + TWELVE_DATA_API_KEY from Secret Manager
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import random
import secrets
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastapi import FastAPI, WebSocket
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

# httpx logs request URLs at INFO; keep it quiet (the key is in a header, but no URL needs to reach the logs).
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("twinchart")
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

FEED = os.environ.get("FEED", "synthetic")  # synthetic | twelvedata | off (tests)
SYMBOLS = [s for s in os.environ.get("SYMBOLS", "BTC/USD;ETH/USD;SOL/USD;EUR/USD;AAPL").replace(",", ";").split(";")
           if s.strip()]
SYMBOLS = [s.strip() for s in SYMBOLS]
TD_WS = "wss://ws.twelvedata.com/v1/quotes/price"
TD_REST = "https://api.twelvedata.com/time_series"
RING_SIZE = 2000            # replay buffer per symbol
CLIENT_QUEUE_MAX = 3000     # a client this far behind is resynced instead of buffered forever
PING_S = 15                 # idle keep-alive to browsers (their watchdog is 35 s)
STALL_S = 90                # no price at all for this long while subscribed = a dead upstream → reconnect
HEARTBEAT_S = 10            # Twelve Data asks for a heartbeat every 10 s
UPSTREAM_PER_MIN = 60       # own credit guard, far below the Pro limit of 610/min (D28)
HISTORY_MAX = 5000
CACHE_LATEST_S = 60
CACHE_SMALL_S = 10          # latest pages of <= SMALL_ROWS: the live-edge backfill needs the minute that just closed (D59)
SMALL_ROWS = 50
CACHE_PAGED_S = 3600


def td_key() -> str:
    """The key, stripped: a trailing newline breaks the Authorization header (D35). Never logged."""
    return os.environ.get("TWELVE_DATA_API_KEY", "").strip()


def td_headers() -> dict[str, str]:
    return {"Authorization": f"apikey {td_key()}"}


# ---------------- the hub: seq + epoch + replay ring + fan-out ----------------
class Client:
    __slots__ = ("queue", "symbol")

    def __init__(self) -> None:
        self.queue: asyncio.Queue = asyncio.Queue()
        self.symbol: str | None = None

    def send(self, msg: dict) -> None:
        if self.queue.qsize() >= CLIENT_QUEUE_MAX:  # slow client: never block the others; it refetches history
            while not self.queue.empty():
                self.queue.get_nowait()
            self.queue.put_nowait({"type": "resync"})
            return
        self.queue.put_nowait(msg)


class SymbolState:
    __slots__ = ("seq", "ring", "last_tick_at", "subscribed", "clients")

    def __init__(self) -> None:
        self.seq = 0
        self.ring: deque[dict] = deque(maxlen=RING_SIZE)
        self.last_tick_at: float | None = None  # OUR clock (feed timestamps have minute precision)
        self.subscribed: bool | None = None
        self.clients: set[Client] = set()


class Hub:
    """All state lives on the event loop; every method is sync (no await = no interleaving)."""

    def __init__(self, symbols: list[str]) -> None:
        self.epoch = f"{int(time.time())}-{secrets.token_hex(3)}"
        self.symbols = {s: SymbolState() for s in symbols}
        self.clients: set[Client] = set()
        self.upstream = "connecting"  # connecting | live | reconnecting

    def publish(self, symbol: str, t: int, price: float) -> None:
        s = self.symbols.get(symbol)
        if s is None:
            return
        s.seq += 1
        msg = {"type": "tick", "symbol": symbol, "t": int(t), "price": float(price), "seq": s.seq}
        s.ring.append(msg)
        s.last_tick_at = time.time()
        for c in s.clients:
            c.send(msg)

    def set_upstream(self, state: str) -> None:
        if state == self.upstream:
            return
        self.upstream = state
        msg = self.status_msg()
        for c in self.clients:
            if c.symbol is not None:
                c.send(msg)

    def status_msg(self) -> dict:
        return {"type": "status", "upstream": "live" if self.upstream == "live" else "reconnecting"}

    def hello(self, client: Client, msg: dict) -> None:
        symbol = msg.get("symbol")
        s = self.symbols.get(symbol) if isinstance(symbol, str) else None
        if s is None:
            client.send({"type": "error", "error": "unknown symbol"})
            return
        if client.symbol is not None:  # switching symbol: leave the old one, drop its queued ticks
            self.symbols[client.symbol].clients.discard(client)
            while not client.queue.empty():
                client.queue.get_nowait()
        last_seq, epoch = msg.get("lastSeq"), msg.get("epoch")
        has_seq = isinstance(last_seq, int) and not isinstance(last_seq, bool)
        replay: list[dict] = []
        resync = False
        if epoch is not None and epoch != self.epoch:
            resync = True                                   # server restarted: the seq space is new
        elif has_seq and epoch == self.epoch:
            if last_seq > s.seq:
                resync = True                               # impossible in one epoch: don't trust it
            elif last_seq < s.seq:
                if s.ring and s.ring[0]["seq"] <= last_seq + 1:
                    replay = [m for m in s.ring if m["seq"] > last_seq]
                else:
                    resync = True                           # older than the ring → REST backfill
        client.symbol = symbol
        client.send({"type": "welcome", "epoch": self.epoch, "replayed": len(replay), "symbol": symbol})
        if resync:
            client.send({"type": "resync"})
        for m in replay:
            client.send(m)
        client.send(self.status_msg())
        s.clients.add(client)  # same loop turn as the replay snapshot: no gap, no duplicate

    def leave(self, client: Client) -> None:
        self.clients.discard(client)
        if client.symbol is not None:
            self.symbols[client.symbol].clients.discard(client)


hub = Hub(SYMBOLS)


# ---------------- synthetic feed (local default, no key) ----------------
START_PRICE = {"BTC/USD": 90000.0, "ETH/USD": 3000.0, "SOL/USD": 150.0, "EUR/USD": 1.08, "AAPL": 230.0}


class Synth:
    """A seeded random walk per symbol. Its own ticks are folded into 1-min bars, so a resync sees no fake gap."""

    def __init__(self, symbols: list[str], now: float, n: int = 4 * HISTORY_MAX) -> None:  # 4 pages: scroll-left paging
        self.bars: dict[str, list[dict]] = {}
        self.price: dict[str, float] = {}
        self.rnd = random.Random(42)
        end = int(now) // 60 * 60
        for sym in symbols:
            rnd = random.Random(sym)
            p = START_PRICE.get(sym, 100.0)
            step = p * 0.0006
            bars = []
            for i in range(n):
                o = p
                p = max(p * 0.5, p + rnd.gauss(0, step))
                bars.append({"time": end - (n - i) * 60, "open": self._r(sym, o), "close": self._r(sym, p),
                             "high": self._r(sym, max(o, p) + abs(rnd.gauss(0, step / 2))),
                             "low": self._r(sym, min(o, p) - abs(rnd.gauss(0, step / 2)))})
            self.bars[sym] = bars
            self.price[sym] = p

    @staticmethod
    def _r(sym: str, p: float) -> float:
        return round(p, 5 if p < 10 else 2)

    def tick(self, sym: str, now: float) -> float:
        p = self.price[sym] = self.price[sym] * (1 + self.rnd.gauss(0, 0.0002))
        p = self._r(sym, p)
        bucket = int(now) // 60 * 60
        bars = self.bars[sym]
        if bars and bars[-1]["time"] == bucket:
            b = bars[-1]
            b["high"], b["low"], b["close"] = max(b["high"], p), min(b["low"], p), p
        elif not bars or bucket > bars[-1]["time"]:
            bars.append({"time": bucket, "open": p, "high": p, "low": p, "close": p})
            del bars[:-20000]
        return p

    def history(self, sym: str, outputsize: int, end_ts: int | None) -> list[dict]:
        bars = self.bars[sym]
        if end_ts is not None:
            bars = [b for b in bars if b["time"] <= end_ts]
        return [dict(b) for b in bars[-outputsize:]]


synth: Synth | None = None


async def synthetic_feed() -> None:
    global synth
    synth = Synth(SYMBOLS, time.time())
    for s in hub.symbols.values():
        s.subscribed = True
    hub.set_upstream("live")
    rnd = random.Random()
    while True:
        await asyncio.sleep(0.25)
        now = time.time()
        for sym in SYMBOLS:
            if rnd.random() < 0.25:  # ~1 tick/s per symbol, like the real feed
                hub.publish(sym, int(now), synth.tick(sym, now))


# ---------------- upstream: ONE Twelve Data WebSocket ----------------
async def twelvedata_feed() -> None:
    import websockets

    if not td_key():
        log.error("FEED=twelvedata but TWELVE_DATA_API_KEY is empty: no live feed")
        hub.set_upstream("reconnecting")
        return
    attempt = 0
    while True:
        try:
            async with websockets.connect(TD_WS, additional_headers={"X-TD-APIKEY": td_key()},
                                          open_timeout=15) as ws:
                await ws.send(json.dumps({"action": "subscribe", "params": {"symbols": ",".join(SYMBOLS)}}))

                async def heartbeat() -> None:
                    while True:
                        await asyncio.sleep(HEARTBEAT_S)
                        await ws.send(json.dumps({"action": "heartbeat"}))

                hb = asyncio.create_task(heartbeat())
                last_price = time.time()
                try:
                    while True:
                        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=STALL_S))
                        ev = m.get("event")
                        if ev == "subscribe-status":
                            ok = {x.get("symbol") for x in (m.get("success") or [])}
                            fails = [x.get("symbol") for x in (m.get("fails") or [])]
                            for sym, s in hub.symbols.items():
                                s.subscribed = sym in ok
                            log.info("subscribe-status: ok=%s fails=%s", sorted(ok), fails)
                            if not ok:
                                raise RuntimeError("subscribe failed for every symbol")
                            hub.set_upstream("live")
                            attempt = 0
                        elif ev == "price":
                            try:
                                sym, t, p = m["symbol"], int(m["timestamp"]), float(m["price"])
                            except (KeyError, TypeError, ValueError):
                                continue
                            hub.publish(sym, t, p)
                            last_price = time.time()
                        if time.time() - last_price > STALL_S:
                            raise TimeoutError(f"no price for {STALL_S} s")
                finally:
                    hb.cancel()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001: any failure → reconnect with backoff + jitter
            attempt += 1
            hub.set_upstream("reconnecting")
            delay = min(30, 2 ** min(attempt, 5)) * (0.5 + random.random() / 2)
            log.warning("upstream lost (%s); retry %d in %.1f s", type(e).__name__, attempt, delay)
            await asyncio.sleep(delay)


# ---------------- REST history: cache + credit guard ----------------
class UpstreamError(Exception):
    pass


_cache: dict[tuple, tuple[float, list[dict]]] = {}
_upstream_calls: deque[float] = deque()


def parse_end(s: str) -> datetime:
    """A UTC ISO date from the browser → an aware UTC datetime. Raises ValueError on anything else."""
    if len(s) > 40:
        raise ValueError("too long")
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def td_date(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


async def fetch_time_series(symbol: str, outputsize: int, end: datetime | None) -> list[dict]:
    params: dict = {"symbol": symbol, "interval": "1min", "outputsize": outputsize, "timezone": "UTC", "order": "asc"}
    if end is not None:
        params["end_date"] = td_date(end)
    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.get(TD_REST, params=params, headers=td_headers())
        data = r.json()
    except (httpx.HTTPError, ValueError) as e:
        raise UpstreamError(type(e).__name__) from None
    if data.get("status") != "ok":
        raise UpstreamError(f"{data.get('code')} {data.get('message')}")
    bars = []
    for v in data.get("values") or []:
        t = datetime.strptime(v["datetime"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        b = {"time": int(t.timestamp()), "open": float(v["open"]), "high": float(v["high"]),
             "low": float(v["low"]), "close": float(v["close"])}
        if v.get("volume") not in (None, ""):
            b["volume"] = float(v["volume"])  # absent = unknown, never a fake 0 (D32)
        bars.append(b)
    return bars


def _guard_retry_in(now: float) -> float:
    """0 if an upstream call is allowed now (and records it), else seconds until one is."""
    while _upstream_calls and now - _upstream_calls[0] >= 60:
        _upstream_calls.popleft()
    if len(_upstream_calls) >= UPSTREAM_PER_MIN:
        return round(60 - (now - _upstream_calls[0]), 1) or 0.1
    _upstream_calls.append(now)
    return 0.0


def bad(msg: str, code: int = 400, **extra) -> JSONResponse:
    return JSONResponse({"error": msg, **extra}, status_code=code)


# ---------------- app ----------------
@asynccontextmanager
async def lifespan(_: FastAPI):
    feeds = {"synthetic": synthetic_feed, "twelvedata": twelvedata_feed}
    task = asyncio.create_task(feeds[FEED]()) if FEED in feeds else None
    log.info("feed=%s symbols=%s epoch=%s", FEED, SYMBOLS, hub.epoch)
    yield
    if task:
        task.cancel()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
def health() -> dict:
    now = time.time()
    status = {"live": "live", "connecting": "connecting"}.get(hub.upstream, "lost")
    return {"status": status, "feed": FEED, "epoch": hub.epoch, "clients": len(hub.clients), "symbols": {
        sym: {"lastSeq": s.seq, "subscribed": s.subscribed,
              "lastTickAge": round(now - s.last_tick_at, 1) if s.last_tick_at else None}
        for sym, s in hub.symbols.items()}}


@app.get("/api/symbols")
def api_symbols() -> list[str]:
    return list(hub.symbols)


@app.get("/api/history")
async def api_history(symbol: str = "BTC/USD", interval: str = "1min", outputsize: int = HISTORY_MAX,
                      end_date: str | None = None):
    if symbol not in hub.symbols:
        return bad("unknown symbol")
    if interval != "1min":
        return bad("only interval=1min (other timeframes are derived in the browser)")
    outputsize = max(1, min(outputsize, HISTORY_MAX))
    try:
        end = parse_end(end_date) if end_date else None
    except ValueError:
        return bad("end_date must be a UTC ISO date")
    if FEED != "twelvedata":
        if synth is None:
            return {"bars": []}
        return {"bars": synth.history(symbol, outputsize, int(end.timestamp()) if end else None)}
    key = (symbol, outputsize, td_date(end) if end else None)
    now = time.time()
    hit = _cache.get(key)
    ttl = CACHE_PAGED_S if end else CACHE_SMALL_S if outputsize <= SMALL_ROWS else CACHE_LATEST_S
    if hit and now - hit[0] < ttl:
        return {"bars": hit[1]}
    retry = _guard_retry_in(now)
    if retry:
        if hit:
            return {"bars": hit[1], "stale": True}
        return bad("history rate limit", 429, retryInS=retry)
    try:
        bars = await fetch_time_series(symbol, outputsize, end)
    except UpstreamError as e:
        if hit:
            return {"bars": hit[1], "stale": True}
        return bad(f"upstream: {e}", 502)
    _cache[key] = (now, bars)
    if len(_cache) > 200:
        _cache.pop(next(iter(_cache)))
    return {"bars": bars}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    client = Client()
    hub.clients.add(client)

    async def reader() -> None:
        try:
            while True:
                raw = await ws.receive_text()
                if len(raw) > 2048:
                    continue
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(msg, dict) and msg.get("type") == "hello":
                    hub.hello(client, msg)
        except Exception:  # noqa: BLE001: disconnect or a non-text frame ends this socket
            return

    rd = asyncio.create_task(reader())
    getter: asyncio.Future | None = None
    try:
        while True:
            if getter is None:
                getter = asyncio.ensure_future(client.queue.get())
            done, _ = await asyncio.wait({getter, rd}, timeout=PING_S, return_when=asyncio.FIRST_COMPLETED)
            if getter in done:
                msg, getter = getter.result(), None
                await ws.send_text(json.dumps(msg))
            elif rd in done:
                break
            else:
                await ws.send_text(json.dumps({"type": "ping", "t": int(time.time())}))
    except Exception:  # noqa: BLE001: the browser went away mid-send
        pass
    finally:
        if getter is not None:
            getter.cancel()
        rd.cancel()
        hub.leave(client)


ROOT = Path(os.environ.get("STATIC_ROOT", Path(__file__).resolve().parent.parent))


@app.get("/")
def root() -> RedirectResponse:
    return RedirectResponse("/demo/")


for name in ("dist", "demo", "examples"):
    if (ROOT / name).is_dir():
        app.mount(f"/{name}", StaticFiles(directory=ROOT / name, html=(name != "dist")), name=name)

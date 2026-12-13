"""Server tests (contracts Â§4). Run: uv run --directory server pytest -q"""
import os

os.environ["FEED"] = "off"  # no background feed in tests; ticks come from hub.publish()

import pytest
from fastapi.testclient import TestClient

import app as server


@pytest.fixture()
def hub(monkeypatch):
    """A fresh hub per test (seq, rings, caches)."""
    h = server.Hub(["BTC/USD", "ETH/USD"])
    monkeypatch.setattr(server, "hub", h)
    monkeypatch.setattr(server, "_cache", {})
    monkeypatch.setattr(server, "_upstream_calls", server.deque())
    return h


def recv_until(ws, kind):
    """Receive messages until one of type `kind` arrives; return all of them."""
    out = []
    while True:
        m = ws.receive_json()
        out.append(m)
        if m["type"] == kind:
            return out


def test_key_is_stripped(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "  abc123\r\n")
    assert server.td_headers() == {"Authorization": "apikey abc123"}


def test_publish_gives_seq_per_symbol_and_caps_the_ring(hub):
    hub.publish("BTC/USD", 1, 10.0)
    hub.publish("BTC/USD", 2, 11.0)
    hub.publish("ETH/USD", 2, 3.0)
    assert hub.symbols["BTC/USD"].seq == 2
    assert hub.symbols["ETH/USD"].seq == 1
    hub.publish("XXX/USD", 3, 1.0)  # unknown symbol: ignored
    for i in range(server.RING_SIZE + 10):
        hub.publish("ETH/USD", 100 + i, 1.0)
    ring = hub.symbols["ETH/USD"].ring
    assert len(ring) == server.RING_SIZE
    assert ring[-1]["seq"] == server.RING_SIZE + 11


def test_fresh_hello_gets_welcome_with_no_replay(hub):
    for i in range(5):
        hub.publish("BTC/USD", 60 + i, 100.0 + i)
    with TestClient(server.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": None, "epoch": None})
        msgs = recv_until(ws, "status")
        assert msgs[0] == {"type": "welcome", "epoch": hub.epoch, "replayed": 0, "symbol": "BTC/USD"}
        assert [m["type"] for m in msgs] == ["welcome", "status"]


def test_reconnect_replays_exactly_the_missed_ticks_in_order(hub):
    for i in range(10):
        hub.publish("BTC/USD", 60 + i, 100.0 + i)
    with TestClient(server.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": 6, "epoch": hub.epoch})
        msgs = recv_until(ws, "status")
        assert msgs[0]["type"] == "welcome" and msgs[0]["replayed"] == 4
        ticks = [m for m in msgs if m["type"] == "tick"]
        assert [m["seq"] for m in ticks] == [7, 8, 9, 10]
        assert ticks[0] == {"type": "tick", "symbol": "BTC/USD", "t": 66, "price": 106.0, "seq": 7}


def test_up_to_date_client_gets_nothing_replayed(hub):
    for i in range(3):
        hub.publish("BTC/USD", 60 + i, 1.0)
    with TestClient(server.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": 3, "epoch": hub.epoch})
        msgs = recv_until(ws, "status")
        assert [m["type"] for m in msgs] == ["welcome", "status"]


def test_wrong_epoch_or_too_old_lastseq_means_resync(hub):
    for i in range(server.RING_SIZE + 5):
        hub.publish("BTC/USD", 60 + i, 1.0)
    with TestClient(server.app) as c:
        with c.websocket_connect("/ws") as ws:
            ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": 7, "epoch": "old-epoch"})
            assert [m["type"] for m in recv_until(ws, "status")] == ["welcome", "resync", "status"]
        with c.websocket_connect("/ws") as ws:
            ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": 2, "epoch": hub.epoch})  # left the ring
            assert [m["type"] for m in recv_until(ws, "status")] == ["welcome", "resync", "status"]
        with c.websocket_connect("/ws") as ws:  # a seq from the future (can't happen in one epoch) is not trusted
            ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": 99999, "epoch": hub.epoch})
            assert [m["type"] for m in recv_until(ws, "status")] == ["welcome", "resync", "status"]


def test_live_ticks_go_only_to_the_hello_symbol_and_hello_switches(hub):
    with TestClient(server.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_json({"type": "hello", "symbol": "BTC/USD", "lastSeq": None, "epoch": None})
        recv_until(ws, "status")
        c.portal.call(hub.publish, "ETH/USD", 60, 3.0)
        c.portal.call(hub.publish, "BTC/USD", 60, 100.0)
        m = ws.receive_json()
        assert m["symbol"] == "BTC/USD" and m["seq"] == 1
        ws.send_json({"type": "hello", "symbol": "ETH/USD", "lastSeq": None, "epoch": None})
        recv_until(ws, "status")
        c.portal.call(hub.publish, "BTC/USD", 61, 101.0)
        c.portal.call(hub.publish, "ETH/USD", 61, 3.1)
        m = ws.receive_json()
        assert m["symbol"] == "ETH/USD" and m["seq"] == 2


def test_bad_frames_are_ignored_and_unknown_symbol_is_an_error(hub):
    with TestClient(server.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_text("not json")
        ws.send_json(["a", "list"])
        ws.send_json({"type": "hello", "symbol": "NOPE"})
        assert ws.receive_json() == {"type": "error", "error": "unknown symbol"}


def test_symbols_and_health(hub):
    with TestClient(server.app) as c:
        assert c.get("/api/symbols").json() == ["BTC/USD", "ETH/USD"]
        hub.publish("BTC/USD", 60, 1.0)
        h = c.get("/health").json()
        assert h["epoch"] == hub.epoch
        assert h["symbols"]["BTC/USD"]["lastSeq"] == 1
        assert h["symbols"]["ETH/USD"]["lastTickAge"] is None
        assert set(h) >= {"status", "epoch", "symbols", "clients"}


def test_examples_and_demo_are_served(hub):
    with TestClient(server.app) as c:
        r = c.get("/examples/")
        assert r.status_code == 200 and "TwinChart examples" in r.text
        assert c.get("/examples/esm.html").status_code == 200
        assert c.get("/demo/").status_code == 200


def test_history_validates_input(hub):
    with TestClient(server.app) as c:
        assert c.get("/api/history", params={"symbol": "NOPE"}).status_code == 400
        assert c.get("/api/history", params={"symbol": "BTC/USD", "interval": "5min"}).status_code == 400
        assert c.get("/api/history", params={"symbol": "BTC/USD", "end_date": "yesterday"}).status_code == 400


def test_parse_end_date_is_reformatted_in_utc():
    dt = server.parse_end("2026-12-13T10:00:00Z")
    assert server.td_date(dt) == "2026-12-13 10:00:00"
    assert server.td_date(server.parse_end("2026-12-13T14:00:00+04:00")) == "2026-12-13 10:00:00"


def test_history_cache_and_credit_guard(hub, monkeypatch):
    calls = []

    async def fake_fetch(symbol, outputsize, end):
        calls.append((symbol, outputsize, end))
        return [{"time": 60, "open": 1.0, "high": 2.0, "low": 0.5, "close": 1.5}]

    monkeypatch.setattr(server, "FEED", "twelvedata")
    monkeypatch.setattr(server, "fetch_time_series", fake_fetch)
    monkeypatch.setattr(server, "UPSTREAM_PER_MIN", 2)
    c = TestClient(server.app)  # no `with`: no lifespan, so FEED=twelvedata never opens a real socket
    r1 = c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": 10})
    r2 = c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": 10})  # cached
    assert r1.json()["bars"] == r2.json()["bars"] and len(calls) == 1
    c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": 11})
    assert len(calls) == 2
    r = c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": 12})
    assert r.status_code == 429 and r.json()["retryInS"] > 0 and len(calls) == 2


def test_small_latest_pages_expire_after_10_s(hub, monkeypatch):
    calls = []

    async def fake_fetch(symbol, outputsize, end):
        calls.append(outputsize)
        return [{"time": 60, "open": 1.0, "high": 2.0, "low": 0.5, "close": 1.5}]

    clock = [1000.0]
    monkeypatch.setattr(server, "FEED", "twelvedata")
    monkeypatch.setattr(server, "fetch_time_series", fake_fetch)
    monkeypatch.setattr(server.time, "time", lambda: clock[0])
    c = TestClient(server.app)
    for size in (10, 5000):
        c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": size})
    clock[0] += 11  # the backfill page is stale after 10 s, the big latest page after 60 s
    for size in (10, 5000):
        c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": size})
    assert calls == [10, 5000, 10]


def test_upstream_error_serves_stale_cache_else_502(hub, monkeypatch):
    async def failing(symbol, outputsize, end):
        raise server.UpstreamError("429 out of credits")

    monkeypatch.setattr(server, "FEED", "twelvedata")
    monkeypatch.setattr(server, "fetch_time_series", failing)
    c = TestClient(server.app)  # no lifespan (see above)
    r = c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": 10})
    assert r.status_code == 502 and "out of credits" in r.json()["error"]
    server._cache[("BTC/USD", 10, None)] = (0.0, [{"time": 60, "open": 1, "high": 1, "low": 1, "close": 1}])
    r = c.get("/api/history", params={"symbol": "BTC/USD", "outputsize": 10})
    assert r.status_code == 200 and r.json()["stale"] is True


def test_synthetic_history_folds_live_ticks_into_bars():
    s = server.Synth(["BTC/USD"], now=6000.0, n=50)
    bars = s.history("BTC/USD", 5000, None)
    assert len(bars) == 50 and bars[-1]["time"] == 6000 - 60  # up to the minute before "now"
    assert all(b["low"] <= min(b["open"], b["close"]) and b["high"] >= max(b["open"], b["close"]) for b in bars)
    p1 = s.tick("BTC/USD", 6001.0)
    p2 = s.tick("BTC/USD", 6030.0)
    last = s.history("BTC/USD", 5000, None)[-1]
    assert last["time"] == 6000 and last["open"] == p1 and last["close"] == p2
    assert last["high"] == max(p1, p2) and last["low"] == min(p1, p2)
    assert s.history("BTC/USD", 3, 5880)[-1]["time"] == 5880

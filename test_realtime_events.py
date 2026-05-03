import asyncio
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

from app.api.v1.realtime import realtime_events
from app.api.v1.realtime import router as realtime_router
from app.core.config import settings
from app.observability import realtime_flow
from app.observability.realtime_flow import build_event_payload, current_trace_id, flow_event_hub


def _build_test_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(realtime_flow.RealtimeFlowMiddleware)
    app.include_router(realtime_router, prefix="/realtime")

    @app.get("/ping")
    def ping():
        return {"ok": True}

    return app


def _decode_sse_chunk(chunk: bytes | str) -> dict:
    text = chunk.decode("utf-8") if isinstance(chunk, bytes) else chunk
    data = {"event": None, "id": None, "payload": None}
    for line in text.splitlines():
        if line.startswith("event:"):
            data["event"] = line.split(":", 1)[1].strip()
        elif line.startswith("id:"):
            data["id"] = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            raw = line.split(":", 1)[1].strip()
            data["payload"] = json.loads(raw)
    return data


def _build_request(*, last_event_id: str | None = None) -> Request:
    headers = []
    if last_event_id is not None:
        headers.append((b"last-event-id", last_event_id.encode("utf-8")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/realtime/events",
        "raw_path": b"/realtime/events",
        "query_string": b"",
        "headers": headers,
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }

    received = False

    async def receive():
        nonlocal received
        if not received:
            received = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.disconnect"}

    return Request(scope, receive)


@pytest.fixture(autouse=True)
def reset_flow_state(monkeypatch):
    flow_event_hub.clear()
    monkeypatch.setattr(settings, "FLOW_EVENTS_ENABLED", True)
    monkeypatch.setattr(settings, "FLOW_EVENTS_SAMPLE_RATE", 1.0)
    monkeypatch.setattr(settings, "FLOW_EVENTS_MAX_CLIENT_QUEUE", 50)
    monkeypatch.setattr(realtime_flow, "HEARTBEAT_SECONDS", 0.05)


def test_event_payload_shape_unit():
    payload = build_event_payload(
        event_id="1",
        event_type="response_sent",
        request_id="req-1",
        trace_id=None,
        method="get",
        path_template="/ping",
        raw_path="/ping",
        status_code=200,
        duration_ms=12.345,
        client_ip="127.0.0.1",
    )
    assert payload["event_id"] == "1"
    assert payload["event_type"] == "response_sent"
    assert payload["request_id"] == "req-1"
    assert payload["trace_id"] is None
    assert payload["method"] == "GET"
    assert payload["path_template"] == "/ping"
    assert payload["raw_path"] == "/ping"
    assert payload["status_code"] == 200
    assert payload["duration_ms"] == 12.35
    assert payload["client_ip"] == "127.0.0.1"
    assert payload["timestamp"].endswith("Z")


def test_trace_id_null_without_span_unit():
    assert current_trace_id() is None


def test_hub_drop_policy_with_full_queue_unit():
    sid, queue, _ = flow_event_hub.register(max_queue=1)
    try:
        flow_event_hub.publish({"event_id": "1", "event_type": "request_started"})
        flow_event_hub.publish({"event_id": "2", "event_type": "response_sent"})
        assert queue.qsize() == 1
    finally:
        flow_event_hub.unregister(sid)


@pytest.mark.anyio
async def test_sse_emits_heartbeat():
    request = _build_request()
    response = await realtime_events(request)
    chunk = await asyncio.wait_for(response.body_iterator.__anext__(), timeout=1.0)
    decoded = _decode_sse_chunk(chunk)
    assert decoded["event"] == "heartbeat"
    assert decoded["payload"]["event_type"] == "heartbeat"


def test_sse_emits_response_sent_for_test_route():
    app = _build_test_app()
    with TestClient(app) as client:
        client.get("/ping")

    request = _build_request(last_event_id="0")
    response = asyncio.run(realtime_events(request))

    async def read_until_response_sent():
        for _ in range(10):
            chunk = await asyncio.wait_for(response.body_iterator.__anext__(), timeout=1.0)
            decoded = _decode_sse_chunk(chunk)
            if decoded["event"] == "response_sent":
                return decoded
        return None

    event = asyncio.run(read_until_response_sent())
    assert event is not None
    assert event["payload"]["method"] == "GET"
    assert event["payload"]["raw_path"] == "/ping"
    assert event["payload"]["status_code"] == 200


@pytest.mark.anyio
async def test_sse_supports_multiple_clients():
    req_a = _build_request(last_event_id="0")
    req_b = _build_request(last_event_id="0")
    resp_a = await realtime_events(req_a)
    resp_b = await realtime_events(req_b)

    event = {
        "event_id": flow_event_hub.next_event_id(),
        "event_type": "response_sent",
        "request_id": "r",
        "trace_id": None,
        "method": "GET",
        "path_template": "/x",
        "raw_path": "/x",
        "status_code": 200,
        "duration_ms": 1.0,
        "timestamp": realtime_flow.utc_iso_now(),
        "client_ip": "127.0.0.1",
    }
    flow_event_hub.publish(event)

    chunk_a = await asyncio.wait_for(resp_a.body_iterator.__anext__(), timeout=1.0)
    chunk_b = await asyncio.wait_for(resp_b.body_iterator.__anext__(), timeout=1.0)
    assert _decode_sse_chunk(chunk_a)["event"] == "response_sent"
    assert _decode_sse_chunk(chunk_b)["event"] == "response_sent"


@pytest.mark.anyio
async def test_sse_last_event_id_replay():
    e1 = {
        "event_id": flow_event_hub.next_event_id(),
        "event_type": "response_sent",
        "request_id": "r1",
        "trace_id": None,
        "method": "GET",
        "path_template": "/a",
        "raw_path": "/a",
        "status_code": 200,
        "duration_ms": 1.0,
        "timestamp": realtime_flow.utc_iso_now(),
        "client_ip": "127.0.0.1",
    }
    flow_event_hub.publish(e1)
    e2 = dict(e1)
    e2["event_id"] = flow_event_hub.next_event_id()
    e2["request_id"] = "r2"
    flow_event_hub.publish(e2)

    request = _build_request(last_event_id=e1["event_id"])
    response = await realtime_events(request)
    chunk = await asyncio.wait_for(response.body_iterator.__anext__(), timeout=1.0)
    decoded = _decode_sse_chunk(chunk)
    assert decoded["event"] == "response_sent"
    assert decoded["id"] == e2["event_id"]


def test_sampling_rate_zero_suppresses_request_events(monkeypatch):
    monkeypatch.setattr(settings, "FLOW_EVENTS_SAMPLE_RATE", 0.0)
    app = _build_test_app()
    with TestClient(app) as client:
        client.get("/ping")
    sid, _, replay = flow_event_hub.register(max_queue=10, last_event_id="0")
    try:
        assert replay == []
    finally:
        flow_event_hub.unregister(sid)

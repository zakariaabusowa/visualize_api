import asyncio
import json
import os
import random
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.sdk.resources import SERVICE_NAME, Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from app.core.config import settings


HEARTBEAT_SECONDS = 15.0
REPLAY_BUFFER_SIZE = 500
IGNORED_FLOW_PATHS = {
    "/realtime/events",
    "/metrics",
    "/openapi.json",
    "/docs",
    "/redoc",
}


def utc_iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def clamp_sample_rate(value: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return 1.0
    return max(0.0, min(1.0, parsed))


def parse_max_queue(value: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 200
    return max(10, parsed)


def current_trace_id() -> str | None:
    span = trace.get_current_span()
    if span is None:
        return None
    context = span.get_span_context()
    if not context or not context.is_valid:
        return None
    return f"{context.trace_id:032x}"


def resolve_path_template(scope: dict[str, Any]) -> str | None:
    route = scope.get("route")
    if route is None:
        return None
    path_format = getattr(route, "path_format", None)
    if path_format:
        return str(path_format)
    path = getattr(route, "path", None)
    if path:
        return str(path)
    return None


def build_event_payload(
    *,
    event_id: str,
    event_type: str,
    request_id: str,
    trace_id: str | None,
    method: str,
    raw_path: str,
    path_template: str | None,
    status_code: int | None = None,
    duration_ms: float | None = None,
    client_ip: str | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "event_id": event_id,
        "event_type": event_type,
        "request_id": request_id,
        "trace_id": trace_id,
        "method": method.upper(),
        "path_template": path_template,
        "raw_path": raw_path,
        "timestamp": utc_iso_now(),
        "client_ip": client_ip,
    }
    if status_code is not None:
        payload["status_code"] = status_code
    if duration_ms is not None:
        payload["duration_ms"] = round(duration_ms, 2)
    return payload


def to_sse(event: dict[str, Any]) -> str:
    return (
        f"id: {event['event_id']}\n"
        f"event: {event['event_type']}\n"
        f"data: {json.dumps(event, separators=(',', ':'))}\n\n"
    )


def heartbeat_sse() -> str:
    payload = {"event_type": "heartbeat", "timestamp": utc_iso_now()}
    return f"event: heartbeat\ndata: {json.dumps(payload, separators=(',', ':'))}\n\n"


class FlowEventHub:
    def __init__(self, replay_size: int = REPLAY_BUFFER_SIZE) -> None:
        self._lock = threading.Lock()
        self._next_event_id = 1
        self._next_subscriber_id = 1
        self._subscribers: dict[int, asyncio.Queue] = {}
        self._replay: deque[dict[str, Any]] = deque(maxlen=replay_size)

    def publish(self, event: dict[str, Any]) -> None:
        with self._lock:
            self._replay.append(event)
            queues = list(self._subscribers.values())
        for queue in queues:
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                # Slow clients are allowed to drop events; request path must not block.
                continue

    def next_event_id(self) -> str:
        with self._lock:
            eid = str(self._next_event_id)
            self._next_event_id += 1
            return eid

    def register(self, *, max_queue: int, last_event_id: str | None = None) -> tuple[int, asyncio.Queue, list[dict[str, Any]]]:
        queue: asyncio.Queue = asyncio.Queue(maxsize=max_queue)
        with self._lock:
            sid = self._next_subscriber_id
            self._next_subscriber_id += 1
            self._subscribers[sid] = queue
            replay_events: list[dict[str, Any]] = []
            if last_event_id:
                try:
                    marker = int(last_event_id)
                except ValueError:
                    marker = -1
                replay_events = [event for event in self._replay if int(event["event_id"]) > marker]
        return sid, queue, replay_events

    def unregister(self, subscriber_id: int) -> None:
        with self._lock:
            self._subscribers.pop(subscriber_id, None)

    def clear(self) -> None:
        with self._lock:
            self._next_event_id = 1
            self._next_subscriber_id = 1
            self._subscribers.clear()
            self._replay.clear()


flow_event_hub = FlowEventHub()


class RealtimeFlowMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if not settings.FLOW_EVENTS_ENABLED:
            return await call_next(request)

        raw_path = request.url.path
        if raw_path in IGNORED_FLOW_PATHS:
            return await call_next(request)

        sample_rate = clamp_sample_rate(settings.FLOW_EVENTS_SAMPLE_RATE)
        sampled = random.random() <= sample_rate
        started_at = time.perf_counter()
        request_id = str(uuid.uuid4())
        method = request.method.upper()
        client_ip = request.client.host if request.client else None
        trace_id = current_trace_id()
        path_template = resolve_path_template(request.scope)

        if sampled:
            started_event = build_event_payload(
                event_id=flow_event_hub.next_event_id(),
                event_type="request_started",
                request_id=request_id,
                trace_id=trace_id,
                method=method,
                raw_path=raw_path,
                path_template=path_template,
                client_ip=client_ip,
            )
            flow_event_hub.publish(started_event)

        status_code = 500
        response = None
        try:
            response = await call_next(request)
            status_code = response.status_code
            return response
        finally:
            duration_ms = (time.perf_counter() - started_at) * 1000.0
            trace_after = current_trace_id() or trace_id
            path_template_after = resolve_path_template(request.scope) or path_template
            if sampled:
                sent_event = build_event_payload(
                    event_id=flow_event_hub.next_event_id(),
                    event_type="response_sent",
                    request_id=request_id,
                    trace_id=trace_after,
                    method=method,
                    raw_path=raw_path,
                    path_template=path_template_after,
                    status_code=status_code,
                    duration_ms=duration_ms,
                    client_ip=client_ip,
                )
                flow_event_hub.publish(sent_event)
            if response is not None and trace_after:
                response.headers["X-Trace-Id"] = trace_after


def configure_otel(app) -> None:
    provider = trace.get_tracer_provider()
    if provider.__class__.__name__ == "ProxyTracerProvider":
        service_name = app.title.lower().replace(" ", "-")
        tracer_provider = TracerProvider(resource=Resource.create({SERVICE_NAME: service_name}))
        exporter_endpoint = (
            os.environ.get("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
            or os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT")
        )
        if exporter_endpoint:
            tracer_provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        trace.set_tracer_provider(tracer_provider)
    FastAPIInstrumentor.instrument_app(app)

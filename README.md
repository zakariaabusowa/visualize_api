# FastAPI Realtime Metrics (Grafana API + React)

This React app polls Grafana's datasource proxy API with a bearer token and displays FastAPI request metrics in realtime.

## 1) Configure env vars

Copy `.env.example` to `.env` and fill in values:

- `GRAFANA_URL`: Grafana base URL (for example `http://localhost:3000`)
- `GRAFANA_TOKEN`: Grafana service account token with datasource query permission
- `VITE_GRAFANA_PROXY_PATH`: local proxy prefix used by the browser (default `/grafana-proxy`)
- `VITE_GRAFANA_DATASOURCE_UID`: Prometheus datasource UID from Grafana
- `VITE_OPENAPI_URL`: optional URL to any OpenAPI JSON for automatic endpoint wiring
- `VITE_INCLUDE_OPENAPI_UNSEEN`: when `true`, show documented operations even with zero traffic
- `VITE_EVENTS_ENABLED`: enable realtime event stream ingestion (`true`/`false`)
- `VITE_EVENTS_URL`: SSE endpoint from backend (example `http://localhost:8000/realtime/events`)
- `VITE_EVENTS_MAX_BUFFER`: maximum in-memory realtime events kept by the frontend
- `VITE_EVENTS_LOOKBACK_SECONDS`: event lookback window merged per refresh tick
- `VITE_TEMPO_TRACE_URL_TEMPLATE`: optional trace link template, use `{trace_id}` placeholder

You can also customize polling interval and PromQL queries.
For endpoint animation map:
- `VITE_QUERY_ENDPOINT_FLOW`: query returning per-endpoint req/s (`... by (handler)`)
- `VITE_QUERY_ENDPOINT_FLOW_BY_METHOD_STATUS`: method + status lanes (`... by (handler, method, status)`)
- `VITE_QUERY_ENDPOINT_COUNTERS_BY_METHOD_STATUS`: counter snapshot for per-request pulse spawning
- `VITE_QUERY_ENDPOINT_FLOW_RANGE`: range query for playback frames
- `VITE_QUERY_ENDPOINT_FLOW_BY_METHOD_STATUS_RANGE`: range query for method/status playback lanes
- `VITE_PLAYBACK_WINDOW_MINUTES`: historical window size
- `VITE_PLAYBACK_STEP_SECONDS`: frame granularity
- `VITE_PLAYBACK_TICK_MS`: playback speed
- `VITE_MAX_FLOW_ENDPOINTS`: max nodes on flow map
- `VITE_MAX_PULSES_PER_METHOD`: safety cap for one-pulse-per-request animation bursts
- `VITE_FLOW_LABEL_TOP_N`: maximum visible labels when compact labels are enabled
- `VITE_FLOW_LABELS_PER_GROUP`: minimum labels reserved per route group
- `VITE_FLOW_CLUSTER_ENABLED`: cluster low-priority endpoints for dense specs
- `VITE_FLOW_CLUSTER_MAX_PER_GROUP`: max explicit endpoints shown per group before overflow cluster
- `VITE_FLOW_CLUSTER_MAX_NODES`: hard cap of nodes rendered on the flow map
When range queries return sparse/empty series, the UI automatically builds playback frames from live polling snapshots.
You can also paste raw OpenAPI JSON directly in the UI.

## 2) Run

```bash
npm install
npm run dev
```

Open `http://localhost:5173`.

## 3) Generate test traffic

Use the built-in traffic generator to create repeatable mixed load while tuning the visualization:

```bash
npm run traffic
```

Reliable positional form (works across npm versions):

```bash
npm run traffic -- 90 200 4
```

Direct-node form with named flags:

```bash
node scripts/generate-traffic.mjs --base-url http://localhost:8000 --duration 90 --interval-ms 200 --requests-per-tick 4
```

Optional auth header for protected endpoints:

```bash
TRAFFIC_AUTH_TOKEN=YOUR_BEARER_TOKEN npm run traffic -- 90 200 4
```

## Notes

- In local dev, requests are routed through Vite proxy to avoid browser CORS issues.
- Keep the token in `GRAFANA_TOKEN` (non-`VITE_`) so it is not exposed to browser code.
- For production, use a backend/API proxy instead of direct browser access.
- Query labels differ by instrumentation library. If `handler` is empty, update `VITE_QUERY_TOP_ENDPOINTS` to use your label (`path`, `route`, etc.).
- Live flow responsiveness depends on Prometheus `scrape_interval`; for near-realtime animation, use a fast scrape (for example `5s` to `15s`) for the FastAPI target.
- Realtime event stream is optional and augments pulses; metrics polling remains the source for KPI cards and trend history.

# Handoff - FastAPI Realtime Flow Visualizer

## Project Snapshot
- Stack: React + Vite (`src/App.jsx`, `src/styles.css`)
- Goal: visualize FastAPI traffic from Grafana/Prometheus in real time, including animated request/response flow per endpoint.
- Current app includes:
  - Live KPI cards: req/s, 5xx rate, p95 latency, active endpoints
  - `Timeline` and `Instant` modes
  - Endpoint flow map with animated request/response pulses
  - Method differentiation (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `FETCH`, `OTHER`)
  - Status differentiation (`2xx`, `4xx`, `5xx`, `other`)
  - OpenAPI integration (load by URL or pasted JSON) to map metric labels to documented operations
  - Endpoint visibility modes: `Active only` / `All documented`
  - Label declutter controls (top-N labels + hover via SVG title)

## Key Files
- Main UI and flow logic: `src/App.jsx`
- Grafana API client/parsers: `src/api/grafana.js`
- OpenAPI indexing/matching: `src/api/openapi.js`
- Dev proxy + Grafana token header injection: `vite.config.js`
- Env template: `.env.example`

## Environment Setup
1. Copy `.env.example` to `.env`.
2. Fill at minimum:
   - `GRAFANA_URL`
   - `GRAFANA_TOKEN`
   - `VITE_GRAFANA_DATASOURCE_UID`
3. Optional:
   - `VITE_OPENAPI_URL` for auto-loading OpenAPI JSON
   - playback/polling/query overrides in `.env.example`

## Run
```bash
npm install
npm run dev
```
- App URL: `http://localhost:5173`
- Grafana requests go through Vite proxy (`/grafana-proxy`) to avoid browser CORS issues.

## Important Runtime Behavior
- One-pulse-per-request behavior is approximated from counter deltas:
  - Query: `VITE_QUERY_ENDPOINT_COUNTERS_BY_METHOD_STATUS`
  - Delta is computed each poll against previous counter snapshot.
- Timeline frames prefer Prometheus range queries:
  - `VITE_QUERY_ENDPOINT_FLOW_RANGE`
  - `VITE_QUERY_ENDPOINT_FLOW_BY_METHOD_STATUS_RANGE`
  - Fallback uses live snapshots when range data is sparse.
- Endpoint label extraction priority: `handler`, `path`, `route`, `endpoint`, `uri`.

## Known Limits / Risks
- Very large OpenAPI specs can still look dense despite top-N labels.
- Pulse accuracy depends on scrape/poll cadence and counter reset behavior.
- `FETCH` is supported visually, but most backends expose standard HTTP verbs.

## Chrome DevTools MCP Status
- Updated VS Code MCP config at:
  - `C:\Users\Bazina-Dell\AppData\Roaming\Code\User\mcp.json`
- Server entry uses `chrome-devtools-mcp@latest`.
- Note: this chat session cannot hot-load new MCP servers. A new Codex chat/session after VS Code reload is required.

## Next Chat Bootstrap Prompt
Use this in the next chat:

`Read HANDOFF.md, inspect src/App.jsx and styles, then continue improving the flow map UX for large OpenAPI specs (better clustering + better label strategy).`


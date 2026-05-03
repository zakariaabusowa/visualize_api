# Product Plan: Endpoint-Flow Observability Wedge

Last updated: 2026-04-24

## Summary
Build this as a developer-first endpoint-flow observability product for backend teams, delivered as OSS + paid cloud, with a self-serve dev-led motion.

Core promise: "Understand request/response behavior per endpoint in seconds, not dashboards-in-hours."

## Positioning
- Category claim: Realtime API Flow Visualization for Prometheus/Grafana stacks.
- Primary ICP: Backend teams (5-100 engineers) running FastAPI/Node/Go services on Prometheus/Grafana, needing faster troubleshooting and release validation.
- Not target in v1: Enterprise SRE governance buyers and API product analytics buyers.
- Competitive wedge: Faster endpoint-level visual diagnosis (live pulses + OpenAPI-persistent topology) versus broad but heavier platforms.
- Core use cases:
  - Deploy verification (traffic shape changed as expected)
  - Incident triage (where requests/responses degrade)
  - Endpoint behavior drift detection (unexpected routes/status mix)

## Product Packaging
- OSS (free):
  - Live flow map, endpoint persistence, OpenAPI import/select, timeline replay, request/response pulse visualization.
  - Prometheus/Grafana integration plus basic SSE ingestion.
- Cloud paid (Team):
  - Hosted setup, shared saved views/layouts, team workspaces, trace deep-link templates, retention of view snapshots, basic auth/RBAC.
- Cloud paid (Pro/Enterprise):
  - SSO/SAML, audit logs, policy controls, multi-environment federation, advanced anomaly overlays, support SLA.
- Pricing motion:
  - Start with seat-based Team pricing plus usage guardrails (events/second or retained snapshots).
  - Keep OSS strong for single-team debugging; monetize collaboration and operations scale.

## 90-Day Execution
- Phase 1 (0-30 days): Product readiness
  - Stabilize rendering under load, add explicit request/response differentiation defaults, improve onboarding/import UX.
  - Ship "quickstart in 10 minutes" for FastAPI + Prometheus + Grafana.
- Phase 2 (31-60 days): Adoption hooks
  - Add saved layouts/views, shareable links, environment presets, and install docs for common stacks.
  - Publish benchmark/demo scenarios showing faster MTTR-style workflows.
- Phase 3 (61-90 days): Monetization readiness
  - Introduce hosted beta with team workspace plus auth.
  - Add billing-ready feature gating around collaboration and retention features.

## Validation & Success Criteria
- Activation: User connects datasource and sees live endpoint flow within 15 minutes.
- Engagement: Repeated weekly sessions for active projects.
- Outcome metric: Users report faster incident triage and deploy verification versus dashboard-only workflow.
- Commercial signal: OSS installs convert to hosted trial from teams needing collaboration and persistence.

## Locked Assumptions
- ICP = backend teams.
- Model = OSS + paid cloud.
- Motion = self-serve dev-led.
- v1 objective = win as a focused wedge, not replace full observability suites.


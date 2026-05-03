import { useEffect, useMemo, useRef, useState } from "react";
import {
  parseLabelValuePairs,
  parseRangeLabelSeries,
  parseSingleValue,
  queryInstant,
  queryRange
} from "./api/grafana";
import { buildOpenApiIndex, matchOpenApiOperation } from "./api/openapi";

const POLL_MS = Number(import.meta.env.VITE_REFRESH_MS || 5000);
const POLL_SECONDS = Math.max(POLL_MS / 1000, 1);
const HISTORY_SIZE = Number(import.meta.env.VITE_HISTORY_POINTS || 40);
const PLAYBACK_WINDOW_MINUTES = Number(import.meta.env.VITE_PLAYBACK_WINDOW_MINUTES || 10);
const PLAYBACK_STEP_SECONDS = Number(import.meta.env.VITE_PLAYBACK_STEP_SECONDS || 5);
const PLAYBACK_TICK_MS = Number(import.meta.env.VITE_PLAYBACK_TICK_MS || 700);
const MAX_FLOW_ENDPOINTS = Number(import.meta.env.VITE_MAX_FLOW_ENDPOINTS || 24);
const MAX_PULSES_PER_METHOD = Number(import.meta.env.VITE_MAX_PULSES_PER_METHOD || 18);
const MAX_VISIBLE_PULSES_PER_PATH = Number(import.meta.env.VITE_MAX_VISIBLE_PULSES_PER_PATH || 5);
const DEFAULT_LABEL_TOP_N = Number(import.meta.env.VITE_FLOW_LABEL_TOP_N || 12);
const DEFAULT_FLOW_CLUSTER_ENABLED = parseEnvBoolean(
  import.meta.env.VITE_FLOW_CLUSTER_ENABLED,
  true
);
const DEFAULT_FLOW_CLUSTER_MAX_PER_GROUP = Number(
  import.meta.env.VITE_FLOW_CLUSTER_MAX_PER_GROUP || 6
);
const DEFAULT_FLOW_CLUSTER_MAX_NODES = Number(
  import.meta.env.VITE_FLOW_CLUSTER_MAX_NODES || MAX_FLOW_ENDPOINTS
);
const DEFAULT_FLOW_LABELS_PER_GROUP = Number(import.meta.env.VITE_FLOW_LABELS_PER_GROUP || 1);
const DEFAULT_OPENAPI_URL = import.meta.env.VITE_OPENAPI_URL || "";
const EVENTS_ENABLED = parseEnvBoolean(import.meta.env.VITE_EVENTS_ENABLED, false);
const EVENTS_URL = import.meta.env.VITE_EVENTS_URL || "/realtime/events";
const EVENTS_MAX_BUFFER = Number(import.meta.env.VITE_EVENTS_MAX_BUFFER || 2000);
const EVENTS_LOOKBACK_SECONDS = Number(import.meta.env.VITE_EVENTS_LOOKBACK_SECONDS || POLL_SECONDS);
const DEFAULT_FLOW_DATA_SOURCE = import.meta.env.VITE_FLOW_DATA_SOURCE || "grafana";
const FLOW_ACTIVITY_HOLD_SECONDS = Math.max(
  0,
  Number(import.meta.env.VITE_FLOW_ACTIVITY_HOLD_SECONDS || 6)
);
const TRACE_URL_TEMPLATE = import.meta.env.VITE_TEMPO_TRACE_URL_TEMPLATE || "";
const FLOW_CENTER = { x: 560, y: 300 };
const ROUTE_GROUP_IGNORED_SEGMENTS = new Set([
  "api",
  "apis",
  "service",
  "services",
  "internal",
  "public",
  "private",
  "gateway"
]);
const VERSION_SEGMENT_PATTERN = /^v\d+$/i;

const STATUS_META = {
  "2xx": { request: "#2f8ad3", response: "#31df8b", label: "2xx" },
  "4xx": { request: "#2f8ad3", response: "#ffbf3c", label: "4xx" },
  "5xx": { request: "#2f8ad3", response: "#ff4d66", label: "5xx" },
  other: { request: "#2f8ad3", response: "#86ccff", label: "other" }
};

const METHOD_META = {
  GET: { request: "#2ca7ff", response: "#7ddcff", label: "GET" },
  POST: { request: "#19d6a2", response: "#8cf1a3", label: "POST" },
  PUT: { request: "#f5b63a", response: "#ffe08c", label: "PUT" },
  PATCH: { request: "#ad6dff", response: "#dcafff", label: "PATCH" },
  DELETE: { request: "#ff6f9b", response: "#ffafbb", label: "DELETE" },
  FETCH: { request: "#42c2ff", response: "#8ae6f3", label: "FETCH" },
  OTHER: { request: "#7aa2c8", response: "#afc6df", label: "OTHER" }
};

const METHOD_ORDER = ["GET", "POST", "PUT", "PATCH", "DELETE", "FETCH", "OTHER"];
const DATA_SOURCE_OPTIONS = new Set(["grafana", "hybrid", "events"]);
const PULSE_AVATAR_STORAGE_KEY = "flow_pulse_avatar_prefs_v1";
const PULSE_AVATAR_OPTIONS = [
  { id: "dot", label: "Dot" },
  { id: "diamond", label: "Diamond" },
  { id: "chevron", label: "Chevron" },
  { id: "spark", label: "Spark" },
  { id: "triangle", label: "Triangle" },
  { id: "square", label: "Square" },
  { id: "ring", label: "Ring" },
  { id: "comet", label: "Comet" },
  { id: "banana", label: "Banana (funny)" },
  { id: "ghost", label: "Ghost (funny)" },
  { id: "robot", label: "Robot (funny)" },
  { id: "poop", label: "Poop (funny)" }
];
const PULSE_AVATAR_IDS = new Set(PULSE_AVATAR_OPTIONS.map((item) => item.id));
const PULSE_AVATAR_FUNNY_EMOJI = {
  banana: String.fromCodePoint(0x1f34c),
  ghost: String.fromCodePoint(0x1f47b),
  robot: String.fromCodePoint(0x1f916),
  poop: String.fromCodePoint(0x1f4a9)
};
const PULSE_AVATAR_CUSTOM_TYPES = new Set(["emoji", "svg_url"]);
const REQUEST_AVATAR_DEFAULT_PRESET = "dot";
const RESPONSE_AVATAR_DEFAULT_PRESET = "diamond";
const CORD_COLORS = {
  request: "#5b82a8",
  response: "#7fa8cb",
  requestAlert: "#f37986",
  responseAlert: "#ff9aa4"
};

const QUERIES = {
  requestsPerSecond:
    import.meta.env.VITE_QUERY_RPS || "sum(rate(http_requests_total[5m]))",
  errorRate:
    import.meta.env.VITE_QUERY_ERROR_RATE ||
    "(sum(rate(http_requests_total{status=~\"5..\"}[5m])) / clamp_min(sum(rate(http_requests_total[5m])), 0.0001)) * 100",
  p95Latency:
    import.meta.env.VITE_QUERY_P95 ||
    "histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))",
  endpointFlow:
    import.meta.env.VITE_QUERY_ENDPOINT_FLOW ||
    "sum(rate(http_requests_total[1m])) by (handler)",
  endpointFlowByMethodStatus:
    import.meta.env.VITE_QUERY_ENDPOINT_FLOW_BY_METHOD_STATUS ||
    import.meta.env.VITE_QUERY_ENDPOINT_FLOW_BY_STATUS ||
    "sum(rate(http_requests_total[1m])) by (handler, method, status)",
  endpointCountersByMethodStatus:
    import.meta.env.VITE_QUERY_ENDPOINT_COUNTERS_BY_METHOD_STATUS ||
    "sum(http_requests_total) by (handler, method, status)",
  endpointFlowRange:
    import.meta.env.VITE_QUERY_ENDPOINT_FLOW_RANGE ||
    "sum(rate(http_requests_total[1m])) by (handler)",
  endpointFlowByMethodStatusRange:
    import.meta.env.VITE_QUERY_ENDPOINT_FLOW_BY_METHOD_STATUS_RANGE ||
    import.meta.env.VITE_QUERY_ENDPOINT_FLOW_BY_STATUS_RANGE ||
    "sum(rate(http_requests_total[1m])) by (handler, method, status)",
  topEndpoints:
    import.meta.env.VITE_QUERY_TOP_ENDPOINTS ||
    "topk(5, sum(rate(http_requests_total[5m])) by (handler))"
};

const LEFT_RAIL_MODULES = [
  { id: "endpoints", label: "Endpoints", icon: "list", live: true },
  { id: "flow", label: "Flow", icon: "pulse", live: true },
  { id: "alerts", label: "Alerts", icon: "bell", live: false, hint: "Anomaly routing and paging rules (mock data)." },
  { id: "settings", label: "Settings", icon: "gear", live: false, hint: "Workspace and profile settings (mock data)." },
  { id: "help", label: "Help", icon: "help", live: false, hint: "Inline diagnostics and docs handoff (mock data)." }
];

const DETAIL_TABS = [
  { id: "overview", label: "Overview", live: true },
  { id: "traffic", label: "Traffic", live: false },
  { id: "errors", label: "Errors", live: false },
  { id: "raw_data", label: "Raw data", live: false }
];

const COMING_SOON_TAB_MOCKS = {
  traffic: {
    cards: [
      { label: "Predicted burst", value: "32.4 req/s", tone: "text-cyan-200" },
      { label: "Queue pressure", value: "Low", tone: "text-emerald-200" },
      { label: "Auto-scale plan", value: "2 pods + standby", tone: "text-indigo-200" }
    ]
  },
  errors: {
    cards: [
      { label: "Most likely 5xx cluster", value: "/admin/plans", tone: "text-rose-200" },
      { label: "Spike confidence", value: "74%", tone: "text-amber-200" },
      { label: "Suggested action", value: "Enable warm cache", tone: "text-sky-200" }
    ],
    rows: [
      { code: "502", message: "Bad gateway", ago: "2m ago" },
      { code: "503", message: "Service unavailable", ago: "4m ago" },
      { code: "500", message: "Unexpected upstream body", ago: "9m ago" }
    ]
  },
  raw_data: {
    cards: [
      { label: "Schema profile", value: "v1 draft", tone: "text-fuchsia-200" },
      { label: "Export mode", value: "JSONL", tone: "text-cyan-200" },
      { label: "Retention target", value: "24h hot window", tone: "text-emerald-200" }
    ],
    snippet: `{
  "mock": true,
  "coming_soon": "raw endpoint payload explorer",
  "fields": ["request_id", "trace_id", "headers", "body"]
}`
  }
};

function parseEnvBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeDataSourceMode(value, fallback = "grafana") {
  const mode = String(value || "").trim().toLowerCase();
  if (DATA_SOURCE_OPTIONS.has(mode)) return mode;
  return fallback;
}

function percentile(values, ratio) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values]
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const clampedRatio = clamp(Number(ratio) || 0, 0, 1);
  const index = Math.floor(clampedRatio * (sorted.length - 1));
  return sorted[index] || 0;
}

function normalizePulseAvatar(value, fallback = "dot") {
  const key = String(value || "").trim().toLowerCase();
  if (PULSE_AVATAR_IDS.has(key)) return key;
  return fallback;
}

function normalizeAvatarMode(value) {
  return value === "custom" ? "custom" : "preset";
}

function normalizeCustomAvatarType(value) {
  const key = String(value || "").trim().toLowerCase();
  if (PULSE_AVATAR_CUSTOM_TYPES.has(key)) return key;
  return "emoji";
}

function createDefaultPulseAvatarConfig(fallbackPresetId) {
  return {
    mode: "preset",
    presetId: normalizePulseAvatar(fallbackPresetId, "dot"),
    customType: "emoji",
    customValue: ""
  };
}

function normalizePulseAvatarConfig(value, fallbackPresetId) {
  const defaults = createDefaultPulseAvatarConfig(fallbackPresetId);
  if (!value || typeof value !== "object") return defaults;
  return {
    mode: normalizeAvatarMode(value.mode),
    presetId: normalizePulseAvatar(value.presetId, defaults.presetId),
    customType: normalizeCustomAvatarType(value.customType),
    customValue: typeof value.customValue === "string" ? value.customValue.slice(0, 500) : ""
  };
}

function normalizeCustomEmoji(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/\s/.test(text)) return "";
  return text;
}

function normalizeCustomSvgUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "https:") return "";
    return parsed.toString();
  } catch (_error) {
    return "";
  }
}

function getCustomSvgUrlForConfig(config) {
  const safe = normalizePulseAvatarConfig(config, REQUEST_AVATAR_DEFAULT_PRESET);
  if (safe.mode !== "custom" || safe.customType !== "svg_url") return "";
  return normalizeCustomSvgUrl(safe.customValue);
}

function readPulseAvatarPreferences() {
  const requestDefaults = createDefaultPulseAvatarConfig(REQUEST_AVATAR_DEFAULT_PRESET);
  const responseDefaults = createDefaultPulseAvatarConfig(RESPONSE_AVATAR_DEFAULT_PRESET);

  if (typeof window === "undefined" || !window.localStorage) {
    return { request: requestDefaults, response: responseDefaults };
  }

  try {
    const raw = window.localStorage.getItem(PULSE_AVATAR_STORAGE_KEY);
    if (!raw) return { request: requestDefaults, response: responseDefaults };
    const parsed = JSON.parse(raw);
    return {
      request: normalizePulseAvatarConfig(parsed?.request, REQUEST_AVATAR_DEFAULT_PRESET),
      response: normalizePulseAvatarConfig(parsed?.response, RESPONSE_AVATAR_DEFAULT_PRESET)
    };
  } catch (_error) {
    return { request: requestDefaults, response: responseDefaults };
  }
}

function resolvePulseAvatarSpec(config, fallbackPresetId, svgLoadStates = {}) {
  const safe = normalizePulseAvatarConfig(config, fallbackPresetId);

  if (safe.mode === "preset") {
    return { kind: "preset", presetId: normalizePulseAvatar(safe.presetId, fallbackPresetId) };
  }

  if (safe.customType === "emoji") {
    const emoji = normalizeCustomEmoji(safe.customValue);
    if (emoji) return { kind: "emoji", value: emoji };
    return { kind: "preset", presetId: normalizePulseAvatar(fallbackPresetId, "dot") };
  }

  const url = normalizeCustomSvgUrl(safe.customValue);
  if (!url) return { kind: "preset", presetId: normalizePulseAvatar(fallbackPresetId, "dot") };
  if (svgLoadStates[url] === "ready") {
    return { kind: "svg_url", url };
  }
  return { kind: "preset", presetId: normalizePulseAvatar(fallbackPresetId, "dot") };
}

function describePulseAvatarConfig(config, fallbackPresetId, svgLoadStates = {}) {
  const safe = normalizePulseAvatarConfig(config, fallbackPresetId);
  if (safe.mode !== "custom") return null;

  if (safe.customType === "emoji") {
    const emoji = normalizeCustomEmoji(safe.customValue);
    if (emoji) return { tone: "ok", text: `Using custom emoji ${emoji}` };
    return { tone: "error", text: `Enter one emoji/token without spaces. Using ${fallbackPresetId}.` };
  }

  const url = normalizeCustomSvgUrl(safe.customValue);
  if (!url) {
    return { tone: "error", text: `Enter a valid HTTPS SVG URL. Using ${fallbackPresetId}.` };
  }

  const state = svgLoadStates[url];
  if (state === "ready") return { tone: "ok", text: "SVG loaded and active." };
  if (state === "error") return { tone: "error", text: `SVG failed to load. Using ${fallbackPresetId}.` };
  return { tone: "info", text: "Loading SVG... fallback active until ready." };
}

function normalizeStatusClass(status) {
  const value = String(status || "").toLowerCase();
  if (value.startsWith("2")) return "2xx";
  if (value.startsWith("4")) return "4xx";
  if (value.startsWith("5")) return "5xx";
  return "other";
}

function normalizeMethod(method) {
  const value = String(method || "").toUpperCase();
  if (METHOD_META[value]) return value;
  if (value === "FETCH") return "FETCH";
  return "OTHER";
}

function resolveEndpointLabel(metric = {}, fallback = "unknown") {
  return metric.handler || metric.path || metric.route || metric.endpoint || metric.uri || fallback;
}

function normalizePathForGrouping(value) {
  if (value === undefined || value === null) return "";
  const raw = String(value).split("?")[0].trim();
  if (!raw) return "";
  const slashIndex = raw.indexOf("/");
  if (slashIndex < 0) return raw;
  return raw.slice(slashIndex).replace(/\/+/g, "/");
}

function pickRouteGroupSegment(segments) {
  if (!segments.length) return "";
  for (let index = 0; index < segments.length; index += 1) {
    const segment = String(segments[index] || "");
    const lower = segment.toLowerCase();
    const dynamicParam = segment.startsWith("{") && segment.endsWith("}");
    if (ROUTE_GROUP_IGNORED_SEGMENTS.has(lower)) continue;
    if (VERSION_SEGMENT_PATTERN.test(segment)) continue;
    if (dynamicParam && index < segments.length - 1) continue;
    return segment;
  }
  return segments[0];
}

function getRouteGroup(label) {
  if (!label || label === "none" || label === "unknown") return "misc";
  const normalized = normalizePathForGrouping(label);
  if (!normalized.startsWith("/")) return "misc";
  const segment = pickRouteGroupSegment(normalized.split("/").filter(Boolean));
  if (!segment) return "/root";
  return `/${segment}`;
}

function emptyStatuses() {
  return { "2xx": 0, "4xx": 0, "5xx": 0, other: 0 };
}

function emptyMethods() {
  return METHOD_ORDER.reduce((acc, method) => {
    acc[method] = 0;
    return acc;
  }, {});
}

function emptyMethodStatus() {
  return METHOD_ORDER.reduce((acc, method) => {
    acc[method] = emptyStatuses();
    return acc;
  }, {});
}

function dominantKey(entries, fallback) {
  let winner = fallback;
  let value = -Infinity;
  Object.entries(entries).forEach(([key, val]) => {
    if (val > value) {
      winner = key;
      value = val;
    }
  });
  return winner;
}

function formatEndpointLabel(label) {
  if (!label) return "unknown";
  if (label.length <= 34) return label;
  return `${label.slice(0, 31)}...`;
}

function sumObjectValues(obj = {}) {
  return Object.values(obj).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

function cloneEndpointForHold(endpoint) {
  return {
    ...endpoint,
    statuses: { ...(endpoint.statuses || emptyStatuses()) },
    methods: { ...(endpoint.methods || emptyMethods()) },
    methodStatuses: METHOD_ORDER.reduce((acc, method) => {
      acc[method] = { ...(endpoint.methodStatuses?.[method] || emptyStatuses()) };
      return acc;
    }, {}),
    pulseMethods: { ...(endpoint.pulseMethods || emptyMethods()) }
  };
}

function endpointHasFreshActivity(endpoint) {
  return (Number(endpoint?.value) || 0) > 0.05 || sumObjectValues(endpoint?.pulseMethods) > 0;
}

function scaleEndpointRates(endpoint, factor) {
  const clamped = clamp(factor, 0, 1);
  const next = cloneEndpointForHold(endpoint);
  next.value = (Number(endpoint?.value) || 0) * clamped;
  METHOD_ORDER.forEach((method) => {
    next.methods[method] = (Number(endpoint?.methods?.[method]) || 0) * clamped;
    next.pulseMethods[method] = 0;
    Object.keys(STATUS_META).forEach((statusClass) => {
      next.methodStatuses[method][statusClass] =
        (Number(endpoint?.methodStatuses?.[method]?.[statusClass]) || 0) * clamped;
    });
  });
  Object.keys(STATUS_META).forEach((statusClass) => {
    next.statuses[statusClass] = (Number(endpoint?.statuses?.[statusClass]) || 0) * clamped;
  });
  return next;
}

function applyFlowActivityHold(currentEndpoints, previousEndpoints, activitySeenRef, nowSeconds, holdSeconds) {
  if (!holdSeconds || holdSeconds <= 0) {
    return [...currentEndpoints];
  }

  const seen = activitySeenRef.current;
  const previousByLabel = new Map((previousEndpoints || []).map((endpoint) => [endpoint.label, endpoint]));
  const nextByLabel = new Map();

  currentEndpoints.forEach((endpoint) => {
    const cloned = cloneEndpointForHold(endpoint);
    nextByLabel.set(cloned.label, cloned);
    if (endpointHasFreshActivity(cloned)) seen.set(cloned.label, nowSeconds);
  });

  nextByLabel.forEach((endpoint, label) => {
    if (endpointHasFreshActivity(endpoint)) return;
    const lastSeen = seen.get(label);
    if (!Number.isFinite(lastSeen)) return;
    const age = nowSeconds - lastSeen;
    if (age < 0 || age > holdSeconds) return;
    const decay = 1 - age / holdSeconds;
    const prevEndpoint = previousByLabel.get(label);
    if (!prevEndpoint) return;
    const held = scaleEndpointRates(prevEndpoint, decay);
    // Keep endpoint visually active for a short decay window between scrapes.
    endpoint.value = Math.max(endpoint.value || 0, held.value || 0, 0.055 * decay);
    METHOD_ORDER.forEach((method) => {
      endpoint.methods[method] = Math.max(endpoint.methods[method] || 0, held.methods[method] || 0);
      Object.keys(STATUS_META).forEach((statusClass) => {
        endpoint.methodStatuses[method][statusClass] = Math.max(
          endpoint.methodStatuses[method][statusClass] || 0,
          held.methodStatuses[method][statusClass] || 0
        );
      });
    });
    Object.keys(STATUS_META).forEach((statusClass) => {
      endpoint.statuses[statusClass] = Math.max(
        endpoint.statuses[statusClass] || 0,
        held.statuses[statusClass] || 0
      );
    });
  });

  previousByLabel.forEach((endpoint, label) => {
    if (nextByLabel.has(label)) return;
    const lastSeen = seen.get(label);
    if (!Number.isFinite(lastSeen)) return;
    const age = nowSeconds - lastSeen;
    if (age < 0 || age > holdSeconds) return;
    const decay = 1 - age / holdSeconds;
    const held = scaleEndpointRates(endpoint, decay);
    held.value = Math.max(held.value || 0, 0.055 * decay);
    nextByLabel.set(label, held);
  });

  const staleCutoff = nowSeconds - holdSeconds * 4;
  [...seen.keys()].forEach((label) => {
    if ((seen.get(label) || 0) < staleCutoff) seen.delete(label);
  });

  return [...nextByLabel.values()].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
}

function parseTimestampToEpochSeconds(value, fallback = Date.now() / 1000) {
  if (value === undefined || value === null || value === "") return fallback;

  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1e12) return value / 1000;
    if (value > 1e9) return value;
    return fallback;
  }

  if (typeof value === "string") {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      if (numeric > 1e12) return numeric / 1000;
      if (numeric > 1e9) return numeric;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed / 1000;
  }

  return fallback;
}

function parseRealtimeResponseEvent(payload, forcedType = "") {
  const type = String(forcedType || payload?.event_type || payload?.type || payload?.event || "").toLowerCase();
  if (type && type !== "response_sent" && type !== "response") return null;

  const method = normalizeMethod(payload?.method);
  const rawStatus =
    payload?.status_code ??
    payload?.status ??
    payload?.http_status ??
    payload?.statusCode ??
    payload?.code;
  const statusCode = Number(rawStatus);
  const rawDuration = payload?.duration_ms ?? payload?.durationMs ?? payload?.latency_ms;
  const durationMs = Number(rawDuration);
  const statusClass = normalizeStatusClass(rawStatus);
  const label = resolveEndpointLabel(
    {
      handler: payload?.path_template || payload?.route || payload?.path,
      path: payload?.raw_path || payload?.path
    },
    "unknown"
  );

  return {
    timestamp: parseTimestampToEpochSeconds(payload?.timestamp),
    label,
    method,
    statusClass,
    statusCode: Number.isFinite(statusCode) ? statusCode : null,
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    traceId: payload?.trace_id || payload?.traceId || null
  };
}

function buildRealtimeDeltas(events, nowSeconds, lookbackSeconds) {
  const pulseByEndpoint = new Map();
  const deltaByEndpoint = new Map();
  const traceByEndpoint = new Map();
  const cutoff = nowSeconds - Math.max(0.5, lookbackSeconds);

  const ensureDeltaEntry = (label) => {
    if (!deltaByEndpoint.has(label)) {
      deltaByEndpoint.set(label, {
        total: 0,
        methods: emptyMethods(),
        statuses: emptyStatuses(),
        methodStatuses: emptyMethodStatus()
      });
    }
    return deltaByEndpoint.get(label);
  };

  events.forEach((event) => {
    if (!event || !event.label || event.timestamp < cutoff || event.timestamp > nowSeconds + 1) return;

    if (!pulseByEndpoint.has(event.label)) pulseByEndpoint.set(event.label, emptyMethods());
    const pulseEntry = pulseByEndpoint.get(event.label);
    pulseEntry[event.method] += 1;

    const deltaEntry = ensureDeltaEntry(event.label);
    deltaEntry.total += 1;
    deltaEntry.methods[event.method] += 1;
    deltaEntry.statuses[event.statusClass] += 1;
    deltaEntry.methodStatuses[event.method][event.statusClass] += 1;

    if (event.traceId) traceByEndpoint.set(event.label, event.traceId);
  });

  return { pulseByEndpoint, deltaByEndpoint, traceByEndpoint };
}

function mergePulseMaps(primary, extra) {
  const merged = new Map();

  primary.forEach((methods, label) => {
    merged.set(label, { ...(methods || emptyMethods()) });
  });

  extra.forEach((methods, label) => {
    if (!merged.has(label)) merged.set(label, emptyMethods());
    const target = merged.get(label);
    METHOD_ORDER.forEach((method) => {
      target[method] += Number(methods?.[method]) || 0;
    });
  });

  return merged;
}

function mergeDeltaMaps(primary, extra) {
  const merged = new Map();

  const cloneDelta = (delta) => ({
    total: Number(delta?.total) || 0,
    methods: { ...(delta?.methods || emptyMethods()) },
    statuses: { ...(delta?.statuses || emptyStatuses()) },
    methodStatuses: METHOD_ORDER.reduce((acc, method) => {
      acc[method] = { ...(delta?.methodStatuses?.[method] || emptyStatuses()) };
      return acc;
    }, {})
  });

  primary.forEach((delta, label) => {
    merged.set(label, cloneDelta(delta));
  });

  extra.forEach((delta, label) => {
    if (!merged.has(label)) {
      merged.set(label, cloneDelta(delta));
      return;
    }
    const target = merged.get(label);
    target.total += Number(delta?.total) || 0;
    METHOD_ORDER.forEach((method) => {
      target.methods[method] += Number(delta?.methods?.[method]) || 0;
      Object.keys(STATUS_META).forEach((statusClass) => {
        target.methodStatuses[method][statusClass] +=
          Number(delta?.methodStatuses?.[method]?.[statusClass]) || 0;
      });
    });
    Object.keys(STATUS_META).forEach((statusClass) => {
      target.statuses[statusClass] += Number(delta?.statuses?.[statusClass]) || 0;
    });
  });

  return merged;
}

function buildTraceUrl(traceId) {
  if (!traceId || !TRACE_URL_TEMPLATE) return null;
  return TRACE_URL_TEMPLATE.replace("{trace_id}", encodeURIComponent(traceId));
}

function isEndpointActive(endpoint) {
  const value = Number(endpoint?.value) || 0;
  if (value > 0.00001) return true;
  return sumObjectValues(endpoint?.pulseMethods) > 0;
}

function endpointUnitCount(endpoint) {
  if (endpoint?.isCluster) return Math.max(1, Number(endpoint.clusterSize) || 0);
  return 1;
}

function countEndpointUnits(endpoints = []) {
  return endpoints.reduce((sum, endpoint) => sum + endpointUnitCount(endpoint), 0);
}

function createEmptyEndpoint(label, group) {
  return {
    label,
    group,
    value: 0,
    statuses: emptyStatuses(),
    methods: emptyMethods(),
    methodStatuses: emptyMethodStatus(),
    pulseMethods: emptyMethods()
  };
}

function absorbEndpoint(target, source) {
  target.value += Number(source?.value) || 0;
  target.statuses["2xx"] += Number(source?.statuses?.["2xx"]) || 0;
  target.statuses["4xx"] += Number(source?.statuses?.["4xx"]) || 0;
  target.statuses["5xx"] += Number(source?.statuses?.["5xx"]) || 0;
  target.statuses.other += Number(source?.statuses?.other) || 0;

  METHOD_ORDER.forEach((method) => {
    target.methods[method] += Number(source?.methods?.[method]) || 0;
    target.pulseMethods[method] += Number(source?.pulseMethods?.[method]) || 0;
    target.methodStatuses[method]["2xx"] += Number(source?.methodStatuses?.[method]?.["2xx"]) || 0;
    target.methodStatuses[method]["4xx"] += Number(source?.methodStatuses?.[method]?.["4xx"]) || 0;
    target.methodStatuses[method]["5xx"] += Number(source?.methodStatuses?.[method]?.["5xx"]) || 0;
    target.methodStatuses[method].other += Number(source?.methodStatuses?.[method]?.other) || 0;
  });
}

function endpointPriorityScore(endpoint, maxValue) {
  const value = Number(endpoint?.value) || 0;
  const valueScore = maxValue > 0 ? value / maxValue : 0;
  const errorShare = (Number(endpoint?.statuses?.["5xx"]) || 0) / Math.max(value, 0.00001);
  const pulseScore = sumObjectValues(endpoint?.pulseMethods) > 0 ? 0.12 : 0;
  const multiMethod = Object.values(endpoint?.methods || {}).filter((item) => (Number(item) || 0) > 0)
    .length;
  const methodScore = multiMethod > 1 ? 0.06 : 0;
  const clusterPenalty = endpoint?.isCluster ? -0.08 : 0;
  return valueScore * 0.78 + errorShare * 0.34 + pulseScore + methodScore + clusterPenalty;
}

function buildGroupCluster(groupKey, endpoints, options = {}) {
  const clusterSize = countEndpointUnits(endpoints);
  const clusterLabel = options.label || `${groupKey} others (+${clusterSize})`;
  const cluster = createEmptyEndpoint(clusterLabel, groupKey);
  endpoints.forEach((endpoint) => absorbEndpoint(cluster, endpoint));
  cluster.isCluster = true;
  cluster.clusterSize = clusterSize;
  cluster.clusterKind = options.kind || "mixed";
  cluster.hasTraffic = endpoints.some((endpoint) => isEndpointActive(endpoint));
  cluster.isGlobalCluster = Boolean(options.global);
  cluster.clusterMembers = endpoints
    .flatMap((endpoint) => {
      if (endpoint?.isCluster && Array.isArray(endpoint.clusterMembers) && endpoint.clusterMembers.length) {
        return endpoint.clusterMembers;
      }
      return [endpoint?.label || "unknown"];
    })
    .slice(0, 7);
  return cluster;
}

function clusterEndpointsForFlow(endpoints, options = {}) {
  const enabled = options.enabled !== false;
  const safeMaxPerGroup = clamp(Math.round(Number(options.maxPerGroup) || 1), 1, 50);
  const safeMaxTotal = clamp(Math.round(Number(options.maxTotal) || 1), 1, 200);
  if (!Array.isArray(endpoints) || !endpoints.length) {
    return { endpoints: [], collapsedCount: 0 };
  }

  const byGroup = new Map();
  endpoints.forEach((endpoint) => {
    const groupKey = endpoint.group || getRouteGroup(endpoint.label);
    if (!byGroup.has(groupKey)) byGroup.set(groupKey, []);
    byGroup.get(groupKey).push({ ...endpoint, group: groupKey });
  });

  const maxValue = endpoints.reduce((max, endpoint) => Math.max(max, Number(endpoint.value) || 0), 0);
  const orderedGroups = [...byGroup.entries()]
    .map(([groupKey, items]) => ({
      groupKey,
      total: items.reduce((sum, endpoint) => sum + (Number(endpoint.value) || 0), 0),
      items: [...items].sort((a, b) => {
        const diff = endpointPriorityScore(b, maxValue) - endpointPriorityScore(a, maxValue);
        if (Math.abs(diff) > 1e-9) return diff;
        return (Number(b.value) || 0) - (Number(a.value) || 0) || a.label.localeCompare(b.label);
      })
    }))
    .sort((a, b) => b.total - a.total || a.groupKey.localeCompare(b.groupKey));

  const flattened = [];
  let collapsedCount = 0;

  orderedGroups.forEach((group) => {
    if (!enabled) {
      flattened.push(...group.items);
      return;
    }
    const keep = group.items.slice(0, safeMaxPerGroup);
    const overflow = group.items.slice(safeMaxPerGroup);
    flattened.push(...keep);
    if (!overflow.length) return;

    const activeOverflow = overflow.filter((endpoint) => isEndpointActive(endpoint));
    const idleOverflow = overflow.filter((endpoint) => !isEndpointActive(endpoint));

    if (activeOverflow.length) {
      const activeCount = countEndpointUnits(activeOverflow);
      flattened.push(
        buildGroupCluster(group.groupKey, activeOverflow, {
          label: `${group.groupKey} active overflow (+${activeCount})`,
          kind: "active"
        })
      );
      collapsedCount += activeCount;
    }

    if (idleOverflow.length) {
      const idleCount = countEndpointUnits(idleOverflow);
      flattened.push(
        buildGroupCluster(group.groupKey, idleOverflow, {
          label: `${group.groupKey} idle docs (+${idleCount})`,
          kind: "idle"
        })
      );
      collapsedCount += idleCount;
    }
  });

  const sorted = flattened.sort(
    (a, b) => (Number(b.value) || 0) - (Number(a.value) || 0) || a.label.localeCompare(b.label)
  );
  if (sorted.length <= safeMaxTotal) {
    return { endpoints: sorted, collapsedCount };
  }

  const keepCount = Math.max(1, safeMaxTotal - 1);
  const kept = sorted.slice(0, keepCount);
  const overflow = sorted.slice(keepCount);
  const overflowEndpointCount = countEndpointUnits(overflow);
  collapsedCount += overflowEndpointCount;

  const crossGroupHasTraffic = overflow.some((endpoint) => isEndpointActive(endpoint));
  const crossGroup = buildGroupCluster("misc", overflow, {
    label: crossGroupHasTraffic
      ? `Cross-group overflow (+${overflowEndpointCount})`
      : `Cross-group idle docs (+${overflowEndpointCount})`,
    kind: crossGroupHasTraffic ? "active" : "idle",
    global: true
  });
  crossGroup.clusterSize = overflowEndpointCount;

  const finalEndpoints = [...kept, crossGroup].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
  return { endpoints: finalEndpoints, collapsedCount };
}

function labelPriorityScore(link, maxValue) {
  const value = Number(link?.value) || 0;
  const valueScore = maxValue > 0 ? value / maxValue : 0;
  const errorShare = (Number(link?.endpoint?.statuses?.["5xx"]) || 0) / Math.max(value, 0.00001);
  const pulseScore = sumObjectValues(link?.endpoint?.pulseMethods) > 0 ? 0.12 : 0;
  const activeBonus = isEndpointActive(link?.endpoint) ? 0.26 : -0.16;
  const clusterBonus = link?.endpoint?.isCluster
    ? link?.endpoint?.clusterKind === "idle"
      ? 0.18
      : 0.36
    : 0;
  const methodCount = Object.values(link?.endpoint?.methods || {}).filter((item) => (Number(item) || 0) > 0)
    .length;
  const methodBonus = methodCount > 1 ? 0.05 : 0;
  return valueScore * 0.74 + errorShare * 0.42 + pulseScore + activeBonus + clusterBonus + methodBonus;
}

function selectVisibleLabelKeys(links, compactLabels, labelTopN, labelsPerGroup) {
  if (!compactLabels) return new Set(links.map((link) => link.key));
  const limit = clamp(Math.round(Number(labelTopN) || 1), 1, 200);
  const perGroup = clamp(Math.round(Number(labelsPerGroup) || 1), 1, 10);
  if (!links.length) return new Set();

  const maxValue = links.reduce((max, link) => Math.max(max, Number(link.value) || 0), 0);
  const sorted = [...links].sort((a, b) => {
    const diff = labelPriorityScore(b, maxValue) - labelPriorityScore(a, maxValue);
    if (Math.abs(diff) > 1e-9) return diff;
    return (Number(b.value) || 0) - (Number(a.value) || 0) || a.label.localeCompare(b.label);
  });

  const selected = new Set();
  const trySelect = (link) => {
    if (!link || selected.size >= limit || selected.has(link.key)) return false;
    selected.add(link.key);
    return true;
  };

  const byGroup = new Map();
  sorted.forEach((link) => {
    const groupKey = link.endpoint?.group || "misc";
    if (!byGroup.has(groupKey)) byGroup.set(groupKey, []);
    byGroup.get(groupKey).push(link);
  });

  const orderedGroups = [...byGroup.entries()].sort((a, b) => {
    const leftScore = labelPriorityScore(a[1][0], maxValue);
    const rightScore = labelPriorityScore(b[1][0], maxValue);
    return rightScore - leftScore;
  });

  orderedGroups.forEach(([, groupLinks]) => {
    if (selected.size >= limit) return;
    const activeCandidate = groupLinks.find((link) => isEndpointActive(link.endpoint));
    trySelect(activeCandidate || groupLinks[0]);
  });

  orderedGroups.forEach(([, groupLinks]) => {
    if (selected.size >= limit) return;
    const clusterCandidate = groupLinks.find((link) => link.endpoint?.isCluster);
    trySelect(clusterCandidate);
  });

  orderedGroups.forEach(([, groupLinks]) => {
    let selectedInGroup = groupLinks.filter((link) => selected.has(link.key)).length;
    for (let index = 0; index < groupLinks.length && selected.size < limit; index += 1) {
      if (selectedInGroup >= perGroup) break;
      if (trySelect(groupLinks[index])) {
        selectedInGroup += 1;
      }
    }
  });

  sorted.forEach((link) => {
    if (selected.size >= limit) return;
    trySelect(link);
  });

  return selected;
}

function hasLabelCollision(targetY, used, minGap) {
  return used.some((existingY) => Math.abs(existingY - targetY) < minGap);
}

function placeLabelY(baseY, used, minY, maxY, minGap) {
  const clampedBase = clamp(baseY, minY, maxY);
  if (!hasLabelCollision(clampedBase, used, minGap)) return clampedBase;

  const maxSteps = Math.ceil((maxY - minY) / minGap) + 2;
  for (let step = 1; step <= maxSteps; step += 1) {
    const upCandidate = clamp(clampedBase - step * minGap, minY, maxY);
    if (!hasLabelCollision(upCandidate, used, minGap)) return upCandidate;

    const downCandidate = clamp(clampedBase + step * minGap, minY, maxY);
    if (!hasLabelCollision(downCandidate, used, minGap)) return downCandidate;
  }
  return null;
}

function buildVisibleLabelLayout(links, visibleLabelKeys) {
  if (!links.length || !visibleLabelKeys.size) return new Map();
  const minY = 18;
  const maxY = 620;
  const minGap = 18;
  const maxValue = links.reduce((max, link) => Math.max(max, Number(link.value) || 0), 0);
  const candidates = links
    .filter((link) => visibleLabelKeys.has(link.key))
    .sort((a, b) => {
      const diff = labelPriorityScore(b, maxValue) - labelPriorityScore(a, maxValue);
      if (Math.abs(diff) > 1e-9) return diff;
      return (Number(b.value) || 0) - (Number(a.value) || 0) || a.label.localeCompare(b.label);
    });

  const placedBySide = {
    left: [],
    right: []
  };
  const layout = new Map();

  candidates.forEach((link) => {
    const side = link.x >= FLOW_CENTER.x ? "right" : "left";
    const y = placeLabelY(link.y, placedBySide[side], minY, maxY, minGap);
    if (y === null) return;

    placedBySide[side].push(y);
    placedBySide[side].sort((a, b) => a - b);

    const shiftSteps = Math.round(Math.abs(y - link.y) / minGap);
    const distance = 16 + shiftSteps * 8;
    const x = link.x + (side === "right" ? distance : -distance);

    layout.set(link.key, {
      x,
      y,
      guideX: link.x + (side === "right" ? 8 : -8),
      guideY: y - 4,
      textAnchor: side === "right" ? "start" : "end"
    });
  });

  return layout;
}

function MetricCard({ title, value, unit, subtitle }) {
  return (
    <article className="metric-card">
      <h3>{title}</h3>
      <p className="metric-value">
        {value}
        <span>{unit}</span>
      </p>
      <small>{subtitle}</small>
    </article>
  );
}

function Sparkline({ points }) {
  if (!points.length) return <div className="sparkline-empty">No datapoints</div>;

  const width = 780;
  const height = 130;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = Math.max(max - min, 1e-6);

  const path = points
    .map((value, index) => {
      const x = (index / Math.max(points.length - 1, 1)) * width;
      const y = height - ((value - min) / range) * height;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="sparkline">
      <path d={path} />
    </svg>
  );
}

function TinyTrend({ points, color = "#60d6ff" }) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const width = 112;
  const height = 30;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = Math.max(max - min, 1e-6);
  const path = points
    .map((value, index) => {
      const x = (index / Math.max(points.length - 1, 1)) * width;
      const y = height - ((value - min) / range) * height;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-8 w-full">
      <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function RailIcon({ icon }) {
  if (icon === "pulse") return <span aria-hidden>~</span>;
  if (icon === "bell") return <span aria-hidden>*</span>;
  if (icon === "gear") return <span aria-hidden>o</span>;
  if (icon === "help") return <span aria-hidden>?</span>;
  return <span aria-hidden>:</span>;
}

function formatLargeNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "0";
  if (Math.abs(numeric) >= 1000000) return `${(numeric / 1000000).toFixed(1)}M`;
  if (Math.abs(numeric) >= 1000) return `${(numeric / 1000).toFixed(1)}k`;
  return numeric.toFixed(numeric >= 100 ? 0 : 1);
}

function buildEndpointLatencyStats(events, nowSeconds, lookbackSeconds) {
  const byLabel = new Map();
  const cutoff = nowSeconds - Math.max(0.5, lookbackSeconds);

  events.forEach((event) => {
    if (!event?.label || event.timestamp < cutoff || event.timestamp > nowSeconds + 1) return;
    const duration = Number(event.durationMs);
    if (!Number.isFinite(duration) || duration < 0) return;
    if (!byLabel.has(event.label)) {
      byLabel.set(event.label, { values: [], sum: 0, count: 0 });
    }
    const entry = byLabel.get(event.label);
    entry.values.push(duration);
    entry.sum += duration;
    entry.count += 1;
  });

  const stats = {};
  byLabel.forEach((entry, label) => {
    stats[label] = {
      avgMs: entry.count ? entry.sum / entry.count : 0,
      p95Ms: percentile(entry.values, 0.95),
      samples: entry.count
    };
  });
  return stats;
}

function mergeEndpointSeriesWithMethodStatus(endpointSeries, methodStatusRows, limit = null) {
  const map = new Map();

  endpointSeries.forEach((row) => {
    if (!row?.label) return;
    map.set(row.label, {
      label: row.label,
      group: getRouteGroup(row.label),
      value: Number(row.value) || 0,
      statuses: emptyStatuses(),
      methods: emptyMethods(),
      methodStatuses: emptyMethodStatus(),
      pulseMethods: emptyMethods()
    });
  });

  methodStatusRows.forEach((row) => {
    const metric = row?.metric || {};
    const label = resolveEndpointLabel(metric, row?.label || "unknown");
    const method = normalizeMethod(metric.method);
    const statusClass = normalizeStatusClass(metric.status);
    const value = Number(row?.value?.[1]);
    if (!Number.isFinite(value)) return;

    if (!map.has(label)) {
      map.set(label, {
        label,
        group: getRouteGroup(label),
        value: 0,
        statuses: emptyStatuses(),
        methods: emptyMethods(),
        methodStatuses: emptyMethodStatus(),
        pulseMethods: emptyMethods()
      });
    }

    const entry = map.get(label);
    entry.methods[method] += value;
    entry.statuses[statusClass] += value;
    entry.methodStatuses[method][statusClass] += value;
  });

  const merged = [...map.values()]
    .map((endpoint) => {
      const methodsSum = Object.values(endpoint.methods).reduce((sum, value) => sum + value, 0);
      return {
        ...endpoint,
        value: Math.max(endpoint.value, methodsSum)
      };
    })
    .sort((a, b) => b.value - a.value);

  if (Number.isFinite(limit) && limit > 0) {
    return merged.slice(0, limit);
  }

  return merged;
}

function computePulseCountsFromCounters(counterRows, prevMap) {
  const nextMap = new Map();
  const pulseByEndpoint = new Map();
  const deltaByEndpoint = new Map();

  const ensureDeltaEntry = (label) => {
    if (!deltaByEndpoint.has(label)) {
      deltaByEndpoint.set(label, {
        total: 0,
        methods: emptyMethods(),
        statuses: emptyStatuses(),
        methodStatuses: emptyMethodStatus()
      });
    }
    return deltaByEndpoint.get(label);
  };

  counterRows.forEach((row) => {
    const metric = row?.metric || {};
    const label = resolveEndpointLabel(metric, row?.label || "unknown");
    const method = normalizeMethod(metric.method);
    const statusClass = normalizeStatusClass(metric.status);
    const value = Number(row?.value?.[1]);
    if (!Number.isFinite(value)) return;

    const counterKey = `${label}|${method}|${statusClass}`;
    nextMap.set(counterKey, value);

    const prevValue = prevMap.get(counterKey);
    if (!Number.isFinite(prevValue)) return;

    const diff = value - prevValue;
    if (diff <= 0) return;
    const requestCount = Math.max(1, Math.round(diff));

    if (!pulseByEndpoint.has(label)) pulseByEndpoint.set(label, emptyMethods());
    const pulseEntry = pulseByEndpoint.get(label);
    pulseEntry[method] += requestCount;

    const deltaEntry = ensureDeltaEntry(label);
    deltaEntry.total += requestCount;
    deltaEntry.methods[method] += requestCount;
    deltaEntry.statuses[statusClass] += requestCount;
    deltaEntry.methodStatuses[method][statusClass] += requestCount;
  });

  return { pulseByEndpoint, deltaByEndpoint, nextMap };
}

function mergeCounterDeltasIntoEndpoints(
  baseEndpoints,
  deltaByEndpoint,
  pulseByEndpoint,
  traceByEndpoint = null,
  windowSeconds = POLL_SECONDS
) {
  const endpointMap = new Map();
  const safeWindowSeconds = Math.max(0.25, Number(windowSeconds) || POLL_SECONDS);

  baseEndpoints.forEach((endpoint) => {
    endpointMap.set(endpoint.label, {
      ...endpoint,
      statuses: { ...(endpoint.statuses || emptyStatuses()) },
      methods: { ...(endpoint.methods || emptyMethods()) },
      methodStatuses: METHOD_ORDER.reduce((acc, method) => {
        acc[method] = { ...(endpoint.methodStatuses?.[method] || emptyStatuses()) };
        return acc;
      }, {}),
      pulseMethods: { ...(endpoint.pulseMethods || emptyMethods()) }
    });
  });

  deltaByEndpoint.forEach((delta, label) => {
    if (!endpointMap.has(label)) {
      endpointMap.set(label, {
        label,
        group: getRouteGroup(label),
        value: 0,
        statuses: emptyStatuses(),
        methods: emptyMethods(),
        methodStatuses: emptyMethodStatus(),
        pulseMethods: emptyMethods()
      });
    }

    const endpoint = endpointMap.get(label);
    const burstRate = delta.total / safeWindowSeconds;
    endpoint.value = Math.max(endpoint.value, burstRate);

    METHOD_ORDER.forEach((method) => {
      const methodRate = (delta.methods?.[method] || 0) / safeWindowSeconds;
      endpoint.methods[method] = Math.max(endpoint.methods[method] || 0, methodRate);

      Object.keys(STATUS_META).forEach((statusClass) => {
        const methodStatusRate =
          (delta.methodStatuses?.[method]?.[statusClass] || 0) / safeWindowSeconds;
        endpoint.methodStatuses[method][statusClass] = Math.max(
          endpoint.methodStatuses[method][statusClass] || 0,
          methodStatusRate
        );
      });
    });

    Object.keys(STATUS_META).forEach((statusClass) => {
      const statusRate = (delta.statuses?.[statusClass] || 0) / safeWindowSeconds;
      endpoint.statuses[statusClass] = Math.max(endpoint.statuses[statusClass] || 0, statusRate);
    });
  });

  endpointMap.forEach((endpoint, label) => {
    endpoint.pulseMethods = pulseByEndpoint.get(label) || endpoint.pulseMethods || emptyMethods();
    endpoint.traceId = traceByEndpoint?.get(label) || endpoint.traceId || null;
    const methodsSum = Object.values(endpoint.methods || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
    endpoint.value = Math.max(endpoint.value || 0, methodsSum);
  });

  return [...endpointMap.values()].sort((a, b) => b.value - a.value);
}

function mapEndpointsWithOpenApi(
  endpoints,
  openApiIndex,
  includeUnseenOpenApi = false,
  selectedOperationKeys = null
) {
  if (!openApiIndex) {
    return {
      endpoints,
      coverage: {
        documentedOperations: 0,
        seenOperations: 0,
        unmappedMetricEndpoints: endpoints.length
      }
    };
  }

  const seenOperationKeys = new Set();
  let unmappedMetricEndpoints = 0;

  const mapped = endpoints.map((endpoint) => {
    const methods = endpoint.methods || {};
    let bestMatch = null;
    let bestWeight = -1;

    METHOD_ORDER.forEach((method) => {
      const weight = Number(methods[method]) || 0;
      if (weight <= 0) return;
      const op = matchOpenApiOperation(openApiIndex, endpoint.label, method);
      if (!op) return;
      seenOperationKeys.add(op.key);
      if (weight > bestWeight) {
        bestMatch = op;
        bestWeight = weight;
      }
    });

    if (!bestMatch) {
      unmappedMetricEndpoints += 1;
      return endpoint;
    }
    if (selectedOperationKeys?.size && !selectedOperationKeys.has(bestMatch.key)) {
      return { ...endpoint, __excludedBySelection: true };
    }

    return {
      ...endpoint,
      label: bestMatch.path,
      group: bestMatch.group || endpoint.group,
      openApi: bestMatch
    };
  });

  const aggregatedMap = new Map();
  mapped.forEach((endpoint) => {
    if (endpoint.__excludedBySelection) return;
    const key = `${endpoint.label}|${endpoint.group}`;
    if (!aggregatedMap.has(key)) {
      aggregatedMap.set(key, {
        ...endpoint,
        statuses: { ...endpoint.statuses },
        methods: { ...endpoint.methods },
        methodStatuses: METHOD_ORDER.reduce((acc, method) => {
          acc[method] = { ...(endpoint.methodStatuses?.[method] || emptyStatuses()) };
          return acc;
        }, {}),
        pulseMethods: { ...(endpoint.pulseMethods || emptyMethods()) }
      });
      return;
    }

    const target = aggregatedMap.get(key);
    target.value += endpoint.value || 0;
    target.traceId = endpoint.traceId || target.traceId || null;
    METHOD_ORDER.forEach((method) => {
      target.methods[method] += endpoint.methods?.[method] || 0;
      target.pulseMethods[method] += endpoint.pulseMethods?.[method] || 0;
      const sourceStatus = endpoint.methodStatuses?.[method] || emptyStatuses();
      target.methodStatuses[method]["2xx"] += sourceStatus["2xx"] || 0;
      target.methodStatuses[method]["4xx"] += sourceStatus["4xx"] || 0;
      target.methodStatuses[method]["5xx"] += sourceStatus["5xx"] || 0;
      target.methodStatuses[method].other += sourceStatus.other || 0;
    });
    target.statuses["2xx"] += endpoint.statuses?.["2xx"] || 0;
    target.statuses["4xx"] += endpoint.statuses?.["4xx"] || 0;
    target.statuses["5xx"] += endpoint.statuses?.["5xx"] || 0;
    target.statuses.other += endpoint.statuses?.other || 0;
  });

  if (includeUnseenOpenApi) {
    openApiIndex.operations.forEach((operation) => {
      if (selectedOperationKeys?.size && !selectedOperationKeys.has(operation.key)) return;
      if (seenOperationKeys.has(operation.key)) return;
      const methods = emptyMethods();
      methods[operation.method] = 0;
      const synthetic = {
        label: operation.path,
        group: operation.group || getRouteGroup(operation.path),
        value: 0,
        statuses: emptyStatuses(),
        methods,
        methodStatuses: emptyMethodStatus(),
        pulseMethods: emptyMethods(),
        openApi: operation
      };
      aggregatedMap.set(`${synthetic.label}|${synthetic.group}`, synthetic);
    });
  }

  const aggregated = [...aggregatedMap.values()].sort((a, b) => b.value - a.value);

  return {
    endpoints: aggregated,
    coverage: {
      documentedOperations: openApiIndex.operations.length,
      seenOperations: seenOperationKeys.size,
      unmappedMetricEndpoints
    }
  };
}

function buildPlaybackFrames(flowSeries, methodStatusSeries, limit = null) {
  if (!flowSeries.length && !methodStatusSeries.length) return [];

  const frameMap = new Map();
  const totalByLabel = new Map();

  const ensureEndpoint = (timestamp, label) => {
    if (!frameMap.has(timestamp)) frameMap.set(timestamp, new Map());
    const frame = frameMap.get(timestamp);
    if (!frame.has(label)) {
      frame.set(label, {
        label,
        group: getRouteGroup(label),
        value: 0,
        statuses: emptyStatuses(),
        methods: emptyMethods(),
        methodStatuses: emptyMethodStatus()
      });
    }
    return frame.get(label);
  };

  flowSeries.forEach((series) => {
    const label = series.label || "unknown";
    series.values.forEach((point) => {
      const timestamp = Number(point.timestamp);
      const value = Number(point.value);
      if (!Number.isFinite(timestamp) || !Number.isFinite(value)) return;
      const endpoint = ensureEndpoint(timestamp, label);
      endpoint.value += value;
      totalByLabel.set(label, (totalByLabel.get(label) || 0) + value);
    });
  });

  methodStatusSeries.forEach((series) => {
    const metric = series.metric || {};
    const label = resolveEndpointLabel(metric, series.label || "unknown");
    const method = normalizeMethod(metric.method);
    const statusClass = normalizeStatusClass(metric.status);

    series.values.forEach((point) => {
      const timestamp = Number(point.timestamp);
      const value = Number(point.value);
      if (!Number.isFinite(timestamp) || !Number.isFinite(value)) return;
      const endpoint = ensureEndpoint(timestamp, label);
      endpoint.methods[method] += value;
      endpoint.statuses[statusClass] += value;
      endpoint.methodStatuses[method][statusClass] += value;
      endpoint.value = Math.max(endpoint.value, value);
      totalByLabel.set(label, (totalByLabel.get(label) || 0) + value);
    });
  });

  const timestamps = [...frameMap.keys()].sort((a, b) => a - b);
  if (!timestamps.length) return [];

  const sortedLabels = [...totalByLabel.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label);
  const selectedLabels =
    Number.isFinite(limit) && limit > 0 ? sortedLabels.slice(0, limit) : sortedLabels;

  return timestamps.map((timestamp) => {
    const frame = frameMap.get(timestamp) || new Map();
    const endpoints = selectedLabels
      .map((label) => frame.get(label))
      .filter(Boolean)
      .map((endpoint) => {
        const methodsSum = Object.values(endpoint.methods).reduce((sum, value) => sum + value, 0);
        return {
          ...endpoint,
          value: Math.max(endpoint.value, methodsSum)
        };
      })
      .sort((a, b) => b.value - a.value);
    const totalRate = endpoints.reduce((sum, endpoint) => sum + endpoint.value, 0);
    return { timestamp, endpoints, totalRate };
  });
}

function frameTrafficScore(frame) {
  if (!frame || !Array.isArray(frame.endpoints) || !frame.endpoints.length) return 0;
  const totalRate = Number(frame.totalRate) || 0;
  if (totalRate > 0.00001) return totalRate;
  return frame.endpoints.some((endpoint) => isEndpointActive(endpoint)) ? 0.00001 : 0;
}

function endpointIdentityKey(endpoint) {
  return `${endpoint?.label || "unknown"}|${endpoint?.group || "misc"}`;
}

function hasSevereEndpointErrors(endpoint) {
  const statuses = endpoint?.statuses || {};
  const serverRate = Number(statuses["5xx"]) || 0;
  const totalRate =
    (Number(statuses["2xx"]) || 0) +
    (Number(statuses["4xx"]) || 0) +
    serverRate +
    (Number(statuses.other) || 0);
  const share = serverRate / Math.max(totalRate, 0.00001);
  return serverRate >= 1.25 || (totalRate >= 0.8 && share >= 0.55);
}

function endpointStableNodeKey(endpoint) {
  if (endpoint?.isCluster) {
    return `cluster|${endpoint?.group || "misc"}|${endpoint?.clusterKind || "mixed"}`;
  }
  return `endpoint|${endpoint?.label || "unknown"}`;
}

function buildCurvedPaths(x, y, curveBias = 0, center = FLOW_CENTER) {
  const dx = x - center.x;
  const dy = y - center.y;
  const dist = Math.hypot(dx, dy) || 1;
  const normalX = -dy / dist;
  const normalY = dx / dist;
  const baseCurve = 42 + curveBias;
  const split = clamp(16 + curveBias * 0.2, 12, 34);
  const midX = (center.x + x) / 2;
  const midY = (center.y + y) / 2;
  const reqOffset = baseCurve + split;
  const resOffset = -(baseCurve * 0.72 + split * 0.65);
  const reqCx = midX + normalX * reqOffset;
  const reqCy = midY + normalY * reqOffset;
  const resCx = midX + normalX * resOffset;
  const resCy = midY + normalY * resOffset;

  return {
    pathTo: `M ${center.x.toFixed(2)} ${center.y.toFixed(2)} Q ${reqCx.toFixed(2)} ${reqCy.toFixed(
      2
    )} ${x.toFixed(2)} ${y.toFixed(2)}`,
    pathBack: `M ${x.toFixed(2)} ${y.toFixed(2)} Q ${resCx.toFixed(2)} ${resCy.toFixed(2)} ${center.x.toFixed(
      2
    )} ${center.y.toFixed(2)}`
  };
}

function createEndpointLink(endpoint, keyPrefix, x, y, maxRate, p95Latency, curveBias = 0, center = FLOW_CENTER) {
  const { pathTo, pathBack } = buildCurvedPaths(x, y, curveBias, center);
  const rawRate = Number(endpoint.value) || 0;
  const normalized = maxRate > 0 ? rawRate / maxRate : 0;
  const intensity = rawRate > 0 ? clamp(normalized, 0.06, 1) : 0;
  const errorWeight = (endpoint.statuses["5xx"] || 0) / Math.max(rawRate, 0.00001);
  const requestDuration = clamp(4.8 - intensity * 2.7, 1.25, 4.8);
  const responseDuration = clamp(requestDuration * (1 + p95Latency + errorWeight * 1.3), 1.1, 7.2);
  const strokeWidth = 1 + intensity * 3.3;
  const opacity = 0.14 + intensity * 0.7;
  const dominantMethod = dominantKey(endpoint.methods, "GET");
  const dominantStatus = dominantKey(endpoint.statuses, "2xx");
  const severeError = hasSevereEndpointErrors(endpoint);

  const methodCounts = METHOD_ORDER.reduce((acc, method) => {
    const explicitCount = Number(endpoint.pulseMethods?.[method]) || 0;
    if (explicitCount > 0) {
      acc[method] = clamp(explicitCount, 1, MAX_PULSES_PER_METHOD);
      return acc;
    }

    const methodRate = endpoint.methods[method] || 0;
    if (methodRate <= 0) {
      acc[method] = 0;
    } else {
      acc[method] = clamp(Math.round(methodRate * POLL_SECONDS), 1, MAX_PULSES_PER_METHOD);
    }
    return acc;
  }, {});

  return {
    key: `${keyPrefix}-${endpoint.label}`,
    endpoint,
    label: endpoint.label,
    value: rawRate,
    x,
    y,
    pathTo,
    pathBack,
    intensity,
    strokeWidth,
    opacity,
    requestDuration,
    responseDuration,
    methodCounts,
    dominantMethod,
    dominantStatus,
    severeError
  };
}

function buildGroupedEndpointLinks(endpoints, maxRate, p95Latency, center = FLOW_CENTER) {
  const grouped = new Map();
  endpoints.forEach((endpoint) => {
    const key = endpoint.group || getRouteGroup(endpoint.label);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(endpoint);
  });

  const groups = [...grouped.entries()]
    .map(([key, items]) => ({
      key,
      items: [...items].sort((a, b) => b.value - a.value),
      total: items.reduce((sum, item) => sum + item.value, 0)
    }))
    .sort((a, b) => b.total - a.total);

  const groupGap = Math.PI / 22;
  const totalMembers = Math.max(endpoints.length, 1);
  const totalGap = groups.length * groupGap;
  const sweep = Math.max(Math.PI * 2 - totalGap, Math.PI * 1.25);
  let cursor = -Math.PI / 2;

  const links = [];
  const annotations = [];

  groups.forEach((group, groupIndex) => {
    const span = sweep * (group.items.length / totalMembers);
    const start = cursor;
    const end = start + span;
    const mid = start + span / 2;
    const labelRadius = 392 + (groupIndex % 2) * 24;

    annotations.push({
      key: group.key,
      label: group.key,
      x: FLOW_CENTER.x + Math.cos(mid) * labelRadius,
      y: FLOW_CENTER.y + Math.sin(mid) * labelRadius,
      count: group.items.length,
      totalRate: group.total
    });

    group.items.forEach((endpoint, index) => {
      const ratio = group.items.length === 1 ? 0.5 : index / (group.items.length - 1);
      const angle = start + span * ratio;
      const ring = Math.floor(index / 8);
      const radius = 220 + (groupIndex % 2) * 56 + ring * 52;
      const x = center.x + Math.cos(angle) * radius;
      const y = center.y + Math.sin(angle) * radius;
      links.push(
        createEndpointLink(
          endpoint,
          `${group.key}-${index}`,
          x,
          y,
          maxRate,
          p95Latency,
          (groupIndex % 3) * 13 + ring * 10,
          center
        )
      );
    });

    cursor = end + groupGap;
  });

  return { links, annotations };
}

function buildCompactEndpointLinks(endpoints, maxRate, p95Latency, center = FLOW_CENTER) {
  const items = [...endpoints].sort((a, b) => b.value - a.value);
  const links = [];

  items.forEach((endpoint, index) => {
    const angle = -Math.PI / 2 + (Math.PI * 2 * index) / Math.max(items.length, 1);
    const ring = Math.floor(index / 14);
    const radius = 230 + ring * 46;
    const x = center.x + Math.cos(angle) * radius;
    const y = center.y + Math.sin(angle) * radius;
    links.push(createEndpointLink(endpoint, `compact-${index}`, x, y, maxRate, p95Latency, ring * 8, center));
  });

  return { links, annotations: [] };
}

function buildGridEndpointLinks(endpoints, maxRate, p95Latency, center = FLOW_CENTER) {
  const items = [...endpoints].sort((a, b) => b.value - a.value);
  if (!items.length) return { links: [], annotations: [] };

  const columns = Math.max(2, Math.ceil(Math.sqrt(items.length)));
  const rows = Math.max(1, Math.ceil(items.length / columns));
  const xMin = 160;
  const xMax = 960;
  const yMin = 120;
  const yMax = 520;
  const xStep = columns > 1 ? (xMax - xMin) / (columns - 1) : 0;
  const yStep = rows > 1 ? (yMax - yMin) / (rows - 1) : 0;

  const links = items.map((endpoint, index) => {
    const row = Math.floor(index / columns);
    const col = index % columns;
    const x = xMin + col * xStep;
    const y = yMin + row * yStep;
    return createEndpointLink(endpoint, `grid-${row}-${col}`, x, y, maxRate, p95Latency, row * 6, center);
  });

  return { links, annotations: [] };
}

function buildMethodLanesEndpointLinks(endpoints, maxRate, p95Latency, center = FLOW_CENTER) {
  const byMethod = new Map();
  const methodSlots = METHOD_ORDER.filter((method) => method !== "OTHER");
  methodSlots.forEach((method) => byMethod.set(method, []));
  byMethod.set("OTHER", []);

  endpoints.forEach((endpoint) => {
    const dominantMethod = dominantKey(endpoint.methods || {}, "OTHER");
    const bucket = byMethod.has(dominantMethod) ? dominantMethod : "OTHER";
    byMethod.get(bucket).push(endpoint);
  });

  const laneOrder = [...methodSlots, "OTHER"];
  const laneSpacing = 780 / Math.max(laneOrder.length - 1, 1);
  const xStart = 170;
  const yTop = 130;
  const yBottom = 530;
  const links = [];
  const annotations = [];

  laneOrder.forEach((method, laneIndex) => {
    const laneItems = byMethod.get(method) || [];
    if (!laneItems.length) return;

    const x = xStart + laneIndex * laneSpacing;
    annotations.push({
      key: `lane-${method}`,
      label: `${method} lane`,
      x,
      y: 88,
      count: laneItems.length,
      totalRate: laneItems.reduce((sum, endpoint) => sum + (Number(endpoint.value) || 0), 0)
    });

    laneItems
      .sort((a, b) => b.value - a.value)
      .forEach((endpoint, index) => {
        const ratio = laneItems.length === 1 ? 0.5 : index / (laneItems.length - 1);
        const y = yTop + ratio * (yBottom - yTop);
        links.push(createEndpointLink(endpoint, `lane-${method}-${index}`, x, y, maxRate, p95Latency, 16, center));
      });
  });

  return { links, annotations };
}

function buildTopDownEndpointLinks(endpoints, maxRate, p95Latency, center = FLOW_CENTER) {
  const items = [...endpoints].sort((a, b) => {
    const aGroup = a.group || getRouteGroup(a.label);
    const bGroup = b.group || getRouteGroup(b.label);
    if (aGroup !== bGroup) return aGroup.localeCompare(bGroup);
    if (b.value !== a.value) return b.value - a.value;
    return a.label.localeCompare(b.label);
  });
  if (!items.length) return { links: [], annotations: [] };

  const columns = clamp(Math.ceil(Math.sqrt(items.length * 1.5)), 2, 8);
  const rows = Math.max(1, Math.ceil(items.length / columns));
  const xMin = 100;
  const xMax = 1020;
  const yTop = clamp(center.y + 140, 190, 300);
  const yBottom = 565;
  const xStep = columns > 1 ? (xMax - xMin) / (columns - 1) : 0;
  const yStep = rows > 1 ? (yBottom - yTop) / (rows - 1) : 0;

  const links = items.map((endpoint, index) => {
    const row = Math.floor(index / columns);
    const col = index % columns;
    const x = xMin + col * xStep;
    const y = yTop + row * yStep;
    return createEndpointLink(endpoint, `topdown-${row}-${col}`, x, y, maxRate, p95Latency, row * 8, center);
  });

  // Keep top-down map visually clean: endpoint labels are enough context.
  return { links, annotations: [] };
}

function buildEndpointLinks(endpoints, maxRate, p95Latency, layoutMode = "grouped_radial", center = FLOW_CENTER) {
  if (layoutMode === "compact_ring") {
    return buildCompactEndpointLinks(endpoints, maxRate, p95Latency, center);
  }
  if (layoutMode === "grid") {
    return buildGridEndpointLinks(endpoints, maxRate, p95Latency, center);
  }
  if (layoutMode === "method_lanes") {
    return buildMethodLanesEndpointLinks(endpoints, maxRate, p95Latency, center);
  }
  if (layoutMode === "top_down_diagram") {
    return buildTopDownEndpointLinks(endpoints, maxRate, p95Latency, center);
  }
  return buildGroupedEndpointLinks(endpoints, maxRate, p95Latency, center);
}

function renderPulseAvatarGlyph(avatarSpec, color, role, intensity) {
  const avatar =
    avatarSpec?.kind === "preset"
      ? normalizePulseAvatar(
          avatarSpec.presetId,
          role === "response" ? RESPONSE_AVATAR_DEFAULT_PRESET : REQUEST_AVATAR_DEFAULT_PRESET
        )
      : null;
  const base = role === "response" ? 5.3 : 4.7;
  const size = base + intensity * 2.1;
  const stroke = role === "response" ? "#ffffff" : "#cce9ff";
  const strokeWidth = role === "response" ? 1.35 : 1.15;

  if (avatarSpec?.kind === "emoji") {
    return (
      <text
        x="0"
        y="0"
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={size * 2.2}
        style={{ paintOrder: "stroke", stroke: "#ffffff", strokeWidth: 0.35 }}
      >
        {avatarSpec.value}
      </text>
    );
  }

  if (avatarSpec?.kind === "svg_url") {
    const side = size * 2.05;
    return (
      <image
        href={avatarSpec.url}
        x={-side / 2}
        y={-side / 2}
        width={side}
        height={side}
        preserveAspectRatio="xMidYMid meet"
      />
    );
  }

  if (avatar === "diamond") {
    const side = size * 1.12;
    return (
      <rect
        x={-side / 2}
        y={-side / 2}
        width={side}
        height={side}
        rx={side * 0.12}
        fill={color}
        stroke={stroke}
        strokeWidth={strokeWidth}
        transform="rotate(45)"
      />
    );
  }

  if (avatar === "chevron") {
    const width = size * 1.7;
    const height = size * 1.05;
    const points = [
      `${(-width * 0.62).toFixed(2)},${(-height * 0.58).toFixed(2)}`,
      `${(width * 0.7).toFixed(2)},0`,
      `${(-width * 0.62).toFixed(2)},${(height * 0.58).toFixed(2)}`,
      `${(-width * 0.2).toFixed(2)},0`
    ].join(" ");
    return (
      <polygon points={points} fill={color} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />
    );
  }

  if (avatar === "spark") {
    const r = size * 0.62;
    const points = [
      `0,${(-r * 1.75).toFixed(2)}`,
      `${(r * 0.55).toFixed(2)},${(-r * 0.5).toFixed(2)}`,
      `${(r * 1.75).toFixed(2)},0`,
      `${(r * 0.55).toFixed(2)},${(r * 0.5).toFixed(2)}`,
      `0,${(r * 1.75).toFixed(2)}`,
      `${(-r * 0.55).toFixed(2)},${(r * 0.5).toFixed(2)}`,
      `${(-r * 1.75).toFixed(2)},0`,
      `${(-r * 0.55).toFixed(2)},${(-r * 0.5).toFixed(2)}`
    ].join(" ");
    return <polygon points={points} fill={color} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />;
  }

  if (avatar === "triangle") {
    const width = size * 1.45;
    const height = size * 1.4;
    const points = [
      `0,${(-height * 0.7).toFixed(2)}`,
      `${(width * 0.72).toFixed(2)},${(height * 0.62).toFixed(2)}`,
      `${(-width * 0.72).toFixed(2)},${(height * 0.62).toFixed(2)}`
    ].join(" ");
    return <polygon points={points} fill={color} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />;
  }

  if (avatar === "square") {
    const side = size * 1.28;
    return (
      <rect
        x={-side / 2}
        y={-side / 2}
        width={side}
        height={side}
        rx={side * 0.18}
        fill={color}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }

  if (avatar === "ring") {
    const r = size * 0.72;
    return (
      <g>
        <circle r={r} fill="none" stroke={color} strokeWidth={Math.max(1.2, strokeWidth + 0.7)} />
        <circle
          r={r * 0.46}
          fill="none"
          stroke={stroke}
          strokeWidth={Math.max(0.8, strokeWidth - 0.2)}
          opacity="0.9"
        />
      </g>
    );
  }

  if (avatar === "comet") {
    const r = size * 0.58;
    return (
      <g>
        <circle cx={r * 0.3} cy={0} r={r} fill={color} stroke={stroke} strokeWidth={strokeWidth} />
        <path
          d={`M ${(-r * 1.7).toFixed(2)} 0 Q ${(-r * 0.9).toFixed(2)} ${(-r * 0.45).toFixed(2)} ${(r * 0.1).toFixed(
            2
          )} 0 Q ${(-r * 0.9).toFixed(2)} ${(r * 0.45).toFixed(2)} ${(-r * 1.7).toFixed(2)} 0`}
          fill={stroke}
          opacity="0.85"
        />
      </g>
    );
  }

  if (avatar === "banana") {
    return (
      <text
        x="0"
        y="0"
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={size * 2.35}
        style={{ paintOrder: "stroke", stroke: "#ffffff", strokeWidth: 0.35 }}
      >
        {PULSE_AVATAR_FUNNY_EMOJI.banana}
      </text>
    );
  }

  if (avatar === "ghost") {
    return (
      <text
        x="0"
        y="0"
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={size * 2.35}
        style={{ paintOrder: "stroke", stroke: "#ffffff", strokeWidth: 0.35 }}
      >
        {PULSE_AVATAR_FUNNY_EMOJI.ghost}
      </text>
    );
  }

  if (avatar === "robot") {
    return (
      <text
        x="0"
        y="0"
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={size * 2.35}
        style={{ paintOrder: "stroke", stroke: "#ffffff", strokeWidth: 0.35 }}
      >
        {PULSE_AVATAR_FUNNY_EMOJI.robot}
      </text>
    );
  }

  if (avatar === "poop") {
    return (
      <text
        x="0"
        y="0"
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={size * 2.35}
        style={{ paintOrder: "stroke", stroke: "#ffffff", strokeWidth: 0.35 }}
      >
        {PULSE_AVATAR_FUNNY_EMOJI.poop}
      </text>
    );
  }

  return <circle r={size * 0.56} fill={color} stroke={stroke} strokeWidth={strokeWidth} />;
}

function FlowMap({
  endpoints,
  p95Latency,
  frameCount,
  frameIndex,
  playbackTimestamp,
  showTimelineControls,
  compactLabels,
  labelTopN,
  labelsPerGroup,
  collapsedEndpointCount,
  layoutMode,
  pulseSpeed,
  motionPaused,
  cordBrightness,
  requestAvatarSpec,
  responseAvatarSpec,
  selectedEndpointKey,
  onSelectEndpoint,
  isPlaying,
  timelineActivity,
  showPulseBadges,
  lockNodePositions,
  onTogglePlay,
  onScrub,
  onPulseSpeedChange
}) {
  const svgRef = useRef(null);
  const freePositionRef = useRef(new Map());
  const positionCacheRef = useRef(new Map());
  const previousPinnedLayoutRef = useRef(layoutMode);
  const [freeLayoutVersion, setFreeLayoutVersion] = useState(0);
  const [dragState, setDragState] = useState(null);
  const flowCenter = useMemo(
    () => (layoutMode === "top_down_diagram" ? { x: 560, y: 92 } : FLOW_CENTER),
    [layoutMode]
  );
  const maxRate = useMemo(
    () => endpoints.reduce((max, endpoint) => Math.max(max, endpoint.value), 0),
    [endpoints]
  );
  const { links, annotations } = useMemo(
    () => buildEndpointLinks(endpoints, maxRate, p95Latency, layoutMode, flowCenter),
    [endpoints, maxRate, p95Latency, layoutMode, flowCenter]
  );
  const renderedLinks = useMemo(() => {
    if (layoutMode === "free_move") {
      const freePositions = freePositionRef.current;
      return links.map((link) => {
        const stableKey = endpointStableNodeKey(link.endpoint);
        if (!freePositions.has(stableKey)) {
          freePositions.set(stableKey, { x: link.x, y: link.y });
        }
        const point = freePositions.get(stableKey);
        const paths = buildCurvedPaths(point.x, point.y, 14, flowCenter);
        return {
          ...link,
          stableKey,
          x: point.x,
          y: point.y,
          pathTo: paths.pathTo,
          pathBack: paths.pathBack
        };
      });
    }

    if (!lockNodePositions) return links;

    const cache = positionCacheRef.current;
    const nextLinks = links.map((link) => {
      const stableKey = endpointStableNodeKey(link.endpoint);
      const cached = cache.get(stableKey);
      if (!cached) {
        cache.set(stableKey, {
          x: link.x,
          y: link.y,
          pathTo: link.pathTo,
          pathBack: link.pathBack
        });
        return { ...link, stableKey };
      }

      return {
        ...link,
        stableKey,
        x: cached.x,
        y: cached.y,
        pathTo: cached.pathTo,
        pathBack: cached.pathBack
      };
    });

    const activeKeys = new Set(nextLinks.map((link) => link.stableKey));
    if (cache.size > 260) {
      [...cache.keys()].forEach((key) => {
        if (!activeKeys.has(key) && cache.size > 180) {
          cache.delete(key);
        }
      });
    }

    return nextLinks;
  }, [links, lockNodePositions, layoutMode, freeLayoutVersion, flowCenter]);
  const mapClientPointToSvg = (clientX, clientY) => {
    const svgElement = svgRef.current;
    if (!svgElement) return null;
    const rect = svgElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp(((clientX - rect.left) / rect.width) * 1120, 80, 1040),
      y: clamp(((clientY - rect.top) / rect.height) * 640, 70, 570)
    };
  };
  const startFreeDrag = (event, link) => {
    if (layoutMode !== "free_move") return;
    event.preventDefault();
    const point = mapClientPointToSvg(event.clientX, event.clientY);
    if (!point) return;
    const stableKey = link.stableKey || endpointStableNodeKey(link.endpoint);
    const current = freePositionRef.current.get(stableKey) || { x: link.x, y: link.y };
    setDragState({
      stableKey,
      offsetX: current.x - point.x,
      offsetY: current.y - point.y
    });
  };
  useEffect(() => {
    if (!dragState || layoutMode !== "free_move") return undefined;

    const onMove = (event) => {
      const point = mapClientPointToSvg(event.clientX, event.clientY);
      if (!point) return;
      freePositionRef.current.set(dragState.stableKey, {
        x: clamp(point.x + dragState.offsetX, 80, 1040),
        y: clamp(point.y + dragState.offsetY, 70, 570)
      });
      setFreeLayoutVersion((prev) => prev + 1);
    };
    const onUp = () => setDragState(null);

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragState, layoutMode]);
  useEffect(() => {
    if (!lockNodePositions || layoutMode === "free_move") {
      positionCacheRef.current.clear();
      previousPinnedLayoutRef.current = layoutMode;
      return;
    }
    if (previousPinnedLayoutRef.current !== layoutMode) {
      positionCacheRef.current.clear();
      previousPinnedLayoutRef.current = layoutMode;
    }
  }, [lockNodePositions, layoutMode]);
  useEffect(() => {
    if (layoutMode !== "free_move") {
      setDragState(null);
    }
  }, [layoutMode]);
  const totalTraffic = useMemo(
    () => endpoints.reduce((sum, endpoint) => sum + endpoint.value, 0),
    [endpoints]
  );
  const activeEndpoints = useMemo(
    () => endpoints.filter((endpoint) => isEndpointActive(endpoint)).length,
    [endpoints]
  );
  const visibleLabelKeys = useMemo(
    () => selectVisibleLabelKeys(renderedLinks, compactLabels, labelTopN, labelsPerGroup),
    [renderedLinks, compactLabels, labelTopN, labelsPerGroup]
  );
  const labelLayout = useMemo(
    () => buildVisibleLabelLayout(renderedLinks, visibleLabelKeys),
    [renderedLinks, visibleLabelKeys]
  );
  const frameLabel = playbackTimestamp ? new Date(playbackTimestamp * 1000).toLocaleTimeString() : "live";
  const maxTimelineActivity = useMemo(
    () => timelineActivity.reduce((max, value) => Math.max(max, Number(value) || 0), 0),
    [timelineActivity]
  );
  const activeTimelineFrames = useMemo(
    () => timelineActivity.filter((value) => (Number(value) || 0) > 0).length,
    [timelineActivity]
  );

  return (
    <section className="rounded-2xl border border-slate-700/60 bg-[#061327]/85">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 p-3">
        <button
          type="button"
          onClick={onTogglePlay}
          className="rounded-lg border border-fuchsia-300/40 bg-fuchsia-500/75 px-4 py-1.5 text-sm font-semibold text-white"
        >
          {isPlaying ? "Pause" : "Play"}
        </button>
        <div className="min-w-[220px] flex-1">
          <div className="mb-1 h-2 overflow-hidden rounded-full bg-slate-900/80">
            <div className="flex h-full gap-[2px] px-[2px]">
              {(timelineActivity.length ? timelineActivity : [totalTraffic]).map((value, index) => {
                const numeric = Number(value) || 0;
                const intensity = maxTimelineActivity > 0 ? clamp(numeric / maxTimelineActivity, 0.2, 1) : 0.2;
                const isCurrent = showTimelineControls && index === frameIndex;
                return (
                  <button
                    key={`timeline-segment-${index}`}
                    type="button"
                    onClick={() => onScrub(index)}
                    className={`h-full flex-1 rounded-sm ${isCurrent ? "ring-1 ring-sky-300/80" : ""}`}
                    style={{ background: `rgba(67, 162, 255, ${intensity.toFixed(2)})` }}
                    aria-label={`Frame ${index + 1}`}
                  />
                );
              })}
            </div>
          </div>
          <div className="text-[10px] text-slate-500">{frameLabel}</div>
        </div>
        <select
          value={pulseSpeed}
          onChange={(event) => onPulseSpeedChange?.(Number(event.target.value))}
          className="rounded-lg border border-slate-700/80 bg-slate-900/75 px-2.5 py-1.5 text-xs text-slate-200"
        >
          <option value={0.5}>0.5x</option>
          <option value={1}>1x</option>
          <option value={1.5}>1.5x</option>
          <option value={2}>2x</option>
        </select>
        <div className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/75 px-3 py-1.5 text-xs text-pink-200">
          <span className="h-1.5 w-1.5 rounded-full bg-pink-400" />
          Live
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-4 text-slate-300">
          {METHOD_ORDER.filter((method) => method !== "OTHER").map((method) => (
            <span key={method} className="inline-flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-full" style={{ background: METHOD_META[method].request }} />
              {METHOD_META[method].label}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-4 text-slate-300">
          {["2xx", "4xx", "5xx"].map((status) => (
            <span key={status} className="inline-flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_META[status].response }} />
              {STATUS_META[status].label}
            </span>
          ))}
        </div>
      </div>

      {!renderedLinks.length ? (
        <div className="flow-empty">No endpoint traffic found yet.</div>
      ) : (
        <div
          className={`flow-canvas flow-canvas-${cordBrightness}${motionPaused ? " flow-canvas-motion-paused" : ""}`}
        >
          <svg ref={svgRef} viewBox="0 0 1120 640" aria-label="Realtime endpoint flow map">
            <defs>
              <radialGradient id="apiCore" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#96deff" />
                <stop offset="100%" stopColor="#2490ff" />
              </radialGradient>
              <filter id="pulseGlow" x="-60%" y="-60%" width="220%" height="220%">
                <feGaussianBlur stdDeviation="2.1" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <filter id="pulseGlowStrong" x="-80%" y="-80%" width="260%" height="260%">
                <feGaussianBlur stdDeviation="3.2" result="blurStrong" />
                <feColorMatrix
                  in="blurStrong"
                  type="matrix"
                  values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1.15 0"
                  result="boosted"
                />
                <feMerge>
                  <feMergeNode in="boosted" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {annotations.map((group) => (
              <g key={`group-${group.key}`} className="group-annotation">
                <text x={group.x} y={group.y - 4} textAnchor="middle" className="group-label">
                  {group.label}
                </text>
                <text x={group.x} y={group.y + 12} textAnchor="middle" className="group-stats">
                  {group.count} ep | {group.totalRate.toFixed(2)} req/s
                </text>
              </g>
            ))}

            {renderedLinks.map((link) => (
              <g key={`${link.key}-base`}>
                {(() => {
                  const requestCount = METHOD_ORDER.reduce(
                    (sum, method) => sum + (Number(link.methodCounts?.[method]) || 0),
                    0
                  );
                  const responseCount = Object.values(link.endpoint.statuses || {}).reduce(
                    (sum, value) => sum + (Number(value) || 0),
                    0
                  );
                  return (
                    <>
                      <path
                        d={link.pathTo}
                        className="flow-line flow-cord flow-request-cord"
                        style={{
                          stroke: link.severeError ? CORD_COLORS.requestAlert : CORD_COLORS.request,
                          strokeWidth: Math.max(1.4, link.strokeWidth + 0.35),
                          opacity: 0.13 + link.intensity * 0.5
                        }}
                      />
                      <path
                        d={link.pathBack}
                        className="flow-line flow-cord flow-response-cord"
                        style={{
                          stroke: link.severeError ? CORD_COLORS.responseAlert : CORD_COLORS.response,
                          strokeWidth: Math.max(1.2, link.strokeWidth - 0.2),
                          opacity: 0.12 + link.intensity * 0.47
                        }}
                      />
                    </>
                  );
                })()}
              </g>
            ))}

            {!motionPaused
              ? renderedLinks.map((link) => {
              const requestCountRaw = METHOD_ORDER.reduce(
                (sum, method) => sum + (Number(link.methodCounts?.[method]) || 0),
                0
              );
              const responseCountRaw = requestCountRaw;
              const maxVisible = Math.max(1, MAX_VISIBLE_PULSES_PER_PATH);
              const requestCount = Math.max(
                0,
                Math.min(maxVisible, Math.round(Math.sqrt(Math.max(0, requestCountRaw)) * 1.65))
              );
              const responseCount = Math.max(
                0,
                Math.min(maxVisible, Math.round(Math.sqrt(Math.max(0, responseCountRaw)) * 1.65))
              );

              const requestPulseColor = METHOD_META[link.dominantMethod].request;
              const responsePulseColor = STATUS_META[link.dominantStatus].response;
              const requestDur = link.requestDuration / Math.max(0.2, pulseSpeed);
              const responseDur = link.responseDuration / Math.max(0.2, pulseSpeed);
              const requestSpacing = requestCount > 0 ? requestDur / requestCount : 0;
              const responseSpacing = responseCount > 0 ? responseDur / responseCount : 0;

              return (
                <g key={`${link.key}-pulses`}>
                  {Array.from({ length: requestCount }).map((_, index) => {
                    const begin = (-index * requestSpacing).toFixed(2);
                    const requestDurText = requestDur.toFixed(2);
                    return (
                      <g key={`${link.key}-req-${index}`}>
                        <g className="flow-particle shiny-request-pulse" filter="url(#pulseGlowStrong)">
                          <animateMotion
                            path={link.pathTo}
                            begin={`${begin}s`}
                            dur={`${requestDurText}s`}
                            repeatCount="indefinite"
                          />
                          <animate
                            attributeName="opacity"
                            values="0.25;1;1;0.25"
                            begin={`${begin}s`}
                            dur={`${requestDurText}s`}
                            repeatCount="indefinite"
                          />
                          {renderPulseAvatarGlyph(requestAvatarSpec, requestPulseColor, "request", link.intensity)}
                        </g>
                        {showPulseBadges ? (
                          <text className="pulse-badge pulse-badge-request" textAnchor="middle" dominantBaseline="middle">
                            R
                            <animateMotion
                              path={link.pathTo}
                              begin={`${begin}s`}
                              dur={`${requestDurText}s`}
                              repeatCount="indefinite"
                            />
                            <animate
                              attributeName="opacity"
                              values="0.25;1;1;0.25"
                              begin={`${begin}s`}
                              dur={`${requestDurText}s`}
                              repeatCount="indefinite"
                            />
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                  {Array.from({ length: responseCount }).map((_, index) => {
                    const begin = (-index * responseSpacing + requestDur * 0.25).toFixed(2);
                    const responseDurText = responseDur.toFixed(2);
                    return (
                      <g key={`${link.key}-res-${index}`}>
                        <g className="flow-particle shiny-response-pulse" filter="url(#pulseGlowStrong)">
                          <animateMotion
                            path={link.pathBack}
                            begin={`${begin}s`}
                            dur={`${responseDurText}s`}
                            repeatCount="indefinite"
                          />
                          <animate
                            attributeName="opacity"
                            values="0.25;1;1;0.25"
                            begin={`${begin}s`}
                            dur={`${responseDurText}s`}
                            repeatCount="indefinite"
                          />
                          {renderPulseAvatarGlyph(responseAvatarSpec, responsePulseColor, "response", link.intensity)}
                        </g>
                        {showPulseBadges ? (
                          <text className="pulse-badge pulse-badge-response" textAnchor="middle" dominantBaseline="middle">
                            S
                            <animateMotion
                              path={link.pathBack}
                              begin={`${begin}s`}
                              dur={`${responseDurText}s`}
                              repeatCount="indefinite"
                            />
                            <animate
                              attributeName="opacity"
                              values="0.25;1;1;0.25"
                              begin={`${begin}s`}
                              dur={`${responseDurText}s`}
                              repeatCount="indefinite"
                            />
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </g>
              );
            })
              : null}

            <g className="api-node">
              <circle className="api-node-pulse" cx={flowCenter.x} cy={flowCenter.y} r="41" />
              <circle className="api-node-core" cx={flowCenter.x} cy={flowCenter.y} r="23" />
              <text x={flowCenter.x} y={flowCenter.y + 4} textAnchor="middle">
                API
              </text>
            </g>

            {renderedLinks.map((link) => {
              const isCluster = Boolean(link.endpoint.isCluster);
              const labelMeta = labelLayout.get(link.key);
              const showLabel = Boolean(labelMeta);
              const titleParts = [
                link.label,
                `${link.value.toFixed(2)} req/s`,
                `dominant ${link.dominantMethod}`
              ];
              if (isCluster && link.endpoint.clusterKind === "idle") {
                titleParts.push("mostly idle documented endpoints");
              }
              if (isCluster && link.endpoint.clusterMembers?.length) {
                titleParts.push(`includes: ${link.endpoint.clusterMembers.join(", ")}`);
              }
              return (
                <g key={link.key} className="endpoint-node-group">
                  <title>{titleParts.join(" | ")}</title>
                  {(() => {
                    const key = endpointIdentityKey(link.endpoint);
                    const isSelected = selectedEndpointKey && selectedEndpointKey === key;
                    return (
                  <circle
                    className={`endpoint-node${isCluster ? " endpoint-node-cluster" : ""}${
                      layoutMode === "free_move" ? " endpoint-node-draggable" : ""
                    }${dragState?.stableKey === link.stableKey ? " endpoint-node-dragging" : ""}`}
                    cx={link.x}
                    cy={link.y}
                    r={8 + link.intensity * 5.5}
                    style={{
                      stroke: METHOD_META[link.dominantMethod].request,
                      strokeWidth: isSelected ? 2.6 : undefined,
                      filter: isSelected ? "drop-shadow(0 0 8px rgba(173, 224, 255, 0.8))" : undefined
                    }}
                    onMouseDown={(event) => startFreeDrag(event, link)}
                    onClick={() => onSelectEndpoint?.(link.endpoint)}
                  />
                    );
                  })()}
                  <circle
                    className={`endpoint-node-core${isCluster ? " endpoint-node-core-cluster" : ""}`}
                    cx={link.x}
                    cy={link.y}
                    r={3 + link.intensity * 2.4}
                  />
                  {showLabel ? (
                    <>
                      <line
                        x1={link.x}
                        y1={link.y}
                        x2={labelMeta.guideX}
                        y2={labelMeta.guideY}
                        className={`endpoint-label-guide${
                          isCluster ? " endpoint-label-guide-cluster" : ""
                        }`}
                      />
                      <text
                        x={labelMeta.x}
                        y={labelMeta.y - 4}
                        textAnchor={labelMeta.textAnchor}
                        className={`endpoint-label${isCluster ? " endpoint-label-cluster" : ""}`}
                      >
                        {isCluster ? link.label : formatEndpointLabel(link.label)}
                      </text>
                      <text
                        x={labelMeta.x}
                        y={labelMeta.y + 12}
                        textAnchor={labelMeta.textAnchor}
                        className={`endpoint-rate${isCluster ? " endpoint-rate-cluster" : ""}`}
                      >
                        {isCluster
                          ? `${link.endpoint.clusterSize || 0} endpoints | ${link.value.toFixed(2)} req/s`
                          : `${link.value.toFixed(2)} req/s | ${link.dominantMethod}`}
                      </text>
                    </>
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>
      )}
      <div className="flex items-center justify-center gap-0 border-t border-slate-800/80 p-3">
        <button type="button" className="rounded-l-lg border border-slate-700/80 bg-slate-900/70 px-5 py-2 text-sm text-slate-300">
          Fit view
        </button>
        <button type="button" className="border-y border-slate-700/80 bg-slate-900/70 px-5 py-2 text-lg text-slate-200">
          -
        </button>
        <button type="button" className="border border-slate-700/80 bg-slate-900/70 px-5 py-2 text-lg text-slate-200">
          +
        </button>
        <button type="button" className="rounded-r-lg border border-slate-700/80 bg-slate-900/70 px-5 py-2 text-sm text-slate-300">
          Lock
        </button>
      </div>
    </section>
  );
}

export default function App() {
  const eventsConfigured = EVENTS_ENABLED && Boolean(EVENTS_URL);
  const [openApiUrl, setOpenApiUrl] = useState(DEFAULT_OPENAPI_URL);
  const [openApiText, setOpenApiText] = useState("");
  const [openApiIndex, setOpenApiIndex] = useState(null);
  const [openApiStatus, setOpenApiStatus] = useState("OpenAPI not loaded");
  const [endpointDisplayMode, setEndpointDisplayMode] = useState("all_documented");
  const [showUnrecognizedLive, setShowUnrecognizedLive] = useState(true);
  const [showOpenApiImportModal, setShowOpenApiImportModal] = useState(false);
  const [openApiImportMode, setOpenApiImportMode] = useState("url");
  const [selectedOpenApiKeys, setSelectedOpenApiKeys] = useState([]);
  const [compactLabels, setCompactLabels] = useState(true);
  const [endpointLayoutMode, setEndpointLayoutMode] = useState("grouped_radial");
  const [cordBrightness, setCordBrightness] = useState("bright");
  const [pulseSpeed, setPulseSpeed] = useState(1);
  const initialAvatarPrefs = useMemo(() => readPulseAvatarPreferences(), []);
  const [requestAvatarConfig, setRequestAvatarConfig] = useState(
    initialAvatarPrefs.request
  );
  const [responseAvatarConfig, setResponseAvatarConfig] = useState(
    initialAvatarPrefs.response
  );
  const [avatarSvgLoadStates, setAvatarSvgLoadStates] = useState({});
  const [showPulseBadges, setShowPulseBadges] = useState(true);
  const [motionPaused, setMotionPaused] = useState(false);
  const [labelTopN, setLabelTopN] = useState(clamp(DEFAULT_LABEL_TOP_N, 1, 100));
  const [labelsPerGroup, setLabelsPerGroup] = useState(clamp(DEFAULT_FLOW_LABELS_PER_GROUP, 1, 10));
  const [flowClusteringEnabled, setFlowClusteringEnabled] = useState(DEFAULT_FLOW_CLUSTER_ENABLED);
  const [keepSeenEndpointsVisible, setKeepSeenEndpointsVisible] = useState(true);
  const [lockNodePositions, setLockNodePositions] = useState(true);
  const [endpointSearch, setEndpointSearch] = useState("");
  const [endpointMethodFilter, setEndpointMethodFilter] = useState("ALL");
  const [endpointVisibleLimit, setEndpointVisibleLimit] = useState(12);
  const [selectedEndpointKey, setSelectedEndpointKey] = useState("");
  const [detailTab, setDetailTab] = useState("overview");
  const [detailPanelOpen, setDetailPanelOpen] = useState(true);
  const [activeRailModule, setActiveRailModule] = useState("endpoints");
  const [showAdvancedControls, setShowAdvancedControls] = useState(false);
  const [clusterMaxPerGroup, setClusterMaxPerGroup] = useState(
    clamp(DEFAULT_FLOW_CLUSTER_MAX_PER_GROUP, 1, 50)
  );
  const [clusterMaxNodes, setClusterMaxNodes] = useState(clamp(DEFAULT_FLOW_CLUSTER_MAX_NODES, 1, 200));
  const [rps, setRps] = useState(0);
  const [errorRate, setErrorRate] = useState(0);
  const [p95, setP95] = useState(0);
  const [history, setHistory] = useState([]);
  const [latestEndpoints, setLatestEndpoints] = useState([]);
  const [snapshotFrames, setSnapshotFrames] = useState([]);
  const [playbackFrames, setPlaybackFrames] = useState([]);
  const [playbackIndex, setPlaybackIndex] = useState(0);
  const [playbackInitialized, setPlaybackInitialized] = useState(false);
  const [viewMode, setViewMode] = useState("instant");
  const [dataSourceMode, setDataSourceMode] = useState(() => {
    const normalized = normalizeDataSourceMode(DEFAULT_FLOW_DATA_SOURCE);
    if (normalized === "events" && !eventsConfigured) return "grafana";
    if (normalized === "hybrid" && !eventsConfigured) return "grafana";
    return normalized;
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [status, setStatus] = useState("Loading...");
  const [eventsStatus, setEventsStatus] = useState(
    eventsConfigured ? "connecting" : "disabled"
  );
  const [endpointLatencyStats, setEndpointLatencyStats] = useState({});
  const prevCounterValuesRef = useRef(new Map());
  const realtimeEventsRef = useRef([]);
  const stickyEndpointsRef = useRef(new Map());
  const latestEndpointsRef = useRef([]);
  const activitySeenRef = useRef(new Map());
  const avatarSvgInFlightRef = useRef(new Set());
  const selectedOperationKeySet = useMemo(() => new Set(selectedOpenApiKeys), [selectedOpenApiKeys]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) return;
    const payload = {
      request: normalizePulseAvatarConfig(requestAvatarConfig, REQUEST_AVATAR_DEFAULT_PRESET),
      response: normalizePulseAvatarConfig(responseAvatarConfig, RESPONSE_AVATAR_DEFAULT_PRESET)
    };
    try {
      window.localStorage.setItem(PULSE_AVATAR_STORAGE_KEY, JSON.stringify(payload));
    } catch (_error) {
      // Ignore storage write issues.
    }
  }, [requestAvatarConfig, responseAvatarConfig]);

  const activeCustomSvgUrls = useMemo(() => {
    const urls = [
      getCustomSvgUrlForConfig(requestAvatarConfig),
      getCustomSvgUrlForConfig(responseAvatarConfig)
    ].filter(Boolean);
    return [...new Set(urls)];
  }, [requestAvatarConfig, responseAvatarConfig]);

  useEffect(() => {
    activeCustomSvgUrls.forEach((url) => {
      let shouldLoad = false;
      setAvatarSvgLoadStates((prev) => {
        if (prev[url] || avatarSvgInFlightRef.current.has(url)) return prev;
        shouldLoad = true;
        return { ...prev, [url]: "loading" };
      });
      if (!shouldLoad) return;

      avatarSvgInFlightRef.current.add(url);
      const image = new Image();
      image.decoding = "async";
      image.onload = () => {
        avatarSvgInFlightRef.current.delete(url);
        setAvatarSvgLoadStates((prev) => ({ ...prev, [url]: "ready" }));
      };
      image.onerror = () => {
        avatarSvgInFlightRef.current.delete(url);
        setAvatarSvgLoadStates((prev) => ({ ...prev, [url]: "error" }));
      };
      image.src = url;
    });
  }, [activeCustomSvgUrls]);

  const requestAvatarSpec = useMemo(
    () =>
      resolvePulseAvatarSpec(
        requestAvatarConfig,
        REQUEST_AVATAR_DEFAULT_PRESET,
        avatarSvgLoadStates
      ),
    [requestAvatarConfig, avatarSvgLoadStates]
  );
  const responseAvatarSpec = useMemo(
    () =>
      resolvePulseAvatarSpec(
        responseAvatarConfig,
        RESPONSE_AVATAR_DEFAULT_PRESET,
        avatarSvgLoadStates
      ),
    [responseAvatarConfig, avatarSvgLoadStates]
  );
  const requestAvatarFeedback = useMemo(
    () =>
      describePulseAvatarConfig(
        requestAvatarConfig,
        REQUEST_AVATAR_DEFAULT_PRESET,
        avatarSvgLoadStates
      ),
    [requestAvatarConfig, avatarSvgLoadStates]
  );
  const responseAvatarFeedback = useMemo(
    () =>
      describePulseAvatarConfig(
        responseAvatarConfig,
        RESPONSE_AVATAR_DEFAULT_PRESET,
        avatarSvgLoadStates
      ),
    [responseAvatarConfig, avatarSvgLoadStates]
  );

  useEffect(() => {
    if (eventsConfigured) return;
    if (dataSourceMode !== "grafana") {
      setDataSourceMode("grafana");
    }
  }, [dataSourceMode, eventsConfigured]);

  const applyOpenApiIndex = (index, sourceLabel) => {
    setOpenApiIndex(index);
    setSelectedOpenApiKeys(index.operations.map((operation) => operation.key));
    setOpenApiStatus(`Loaded ${index.operations.length} operations from ${sourceLabel}`);
    setShowOpenApiImportModal(false);
    setEndpointDisplayMode("all_documented");
    setShowUnrecognizedLive(false);
  };

  const loadOpenApiFromJson = (jsonText) => {
    try {
      const parsed = JSON.parse(jsonText);
      const index = buildOpenApiIndex(parsed);
      applyOpenApiIndex(index, "JSON");
      return true;
    } catch (error) {
      setOpenApiStatus(error instanceof Error ? error.message : "Failed to parse OpenAPI JSON");
      return false;
    }
  };

  const loadOpenApiFromUrl = async (url) => {
    if (!url) {
      setOpenApiStatus("OpenAPI URL is empty");
      return;
    }
    try {
      setOpenApiStatus("Loading OpenAPI from URL...");
      const response = await fetch(url, {
        headers: {
          Accept: "application/json"
        }
      });
      if (!response.ok) {
        throw new Error(`OpenAPI fetch failed: ${response.status}`);
      }
      const json = await response.json();
      const index = buildOpenApiIndex(json);
      applyOpenApiIndex(index, "URL");
    } catch (error) {
      setOpenApiStatus(error instanceof Error ? error.message : "Failed to load OpenAPI URL");
    }
  };

  useEffect(() => {
    if (!DEFAULT_OPENAPI_URL) return;
    loadOpenApiFromUrl(DEFAULT_OPENAPI_URL);
  }, []);
  useEffect(() => {
    if (DEFAULT_OPENAPI_URL) {
      setShowOpenApiImportModal(false);
    }
  }, []);

  useEffect(() => {
    if (!eventsConfigured) return undefined;

    let active = true;
    let source = null;
    let reconnectTimer = null;
    let reconnectDelay = 1000;

    const connect = () => {
      if (!active) return;
      try {
        setEventsStatus("connecting");
        source = new EventSource(EVENTS_URL);
      } catch (_error) {
        setEventsStatus("error");
        reconnectTimer = setTimeout(() => {
          reconnectDelay = Math.min(10000, reconnectDelay * 2);
          connect();
        }, reconnectDelay);
        return;
      }

      source.onopen = () => {
        if (!active) return;
        reconnectDelay = 1000;
        setEventsStatus("connected");
      };

      const handleRealtimeEvent = (event, forcedType = "") => {
        if (!active) return;
        try {
          const parsed = JSON.parse(event.data);
          const normalized = parseRealtimeResponseEvent(parsed, forcedType);
          if (!normalized) return;
          realtimeEventsRef.current.push(normalized);
          const cutoff = Date.now() / 1000 - Math.max(30, EVENTS_LOOKBACK_SECONDS * 10);
          while (
            realtimeEventsRef.current.length > EVENTS_MAX_BUFFER ||
            (realtimeEventsRef.current[0] && realtimeEventsRef.current[0].timestamp < cutoff)
          ) {
            realtimeEventsRef.current.shift();
          }
        } catch (_error) {
          // Ignore malformed event payloads to keep stream resilient.
        }
      };

      source.onmessage = (event) => handleRealtimeEvent(event);
      source.addEventListener("response_sent", (event) =>
        handleRealtimeEvent(event, "response_sent")
      );

      source.onerror = () => {
        if (!active) return;
        setEventsStatus("reconnecting");
        if (source) source.close();
        reconnectTimer = setTimeout(() => {
          reconnectDelay = Math.min(10000, reconnectDelay * 2);
          connect();
        }, reconnectDelay);
      };
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (source) source.close();
    };
  }, [eventsConfigured]);

  useEffect(() => {
    if (dataSourceMode === "events") return undefined;
    let alive = true;

    const refresh = async () => {
      try {
        const now = Math.floor(Date.now() / 1000);
        const start = now - PLAYBACK_WINDOW_MINUTES * 60;
        const [
          rpsResult,
          errorResult,
          p95Result,
          endpointFlowResult,
          endpointMethodStatusResult,
          endpointCountersResult,
          endpointFlowRangeResult,
          endpointMethodStatusRangeResult,
          topEndpointsResult
        ] = await Promise.all([
          queryInstant(QUERIES.requestsPerSecond),
          queryInstant(QUERIES.errorRate),
          queryInstant(QUERIES.p95Latency),
          queryInstant(QUERIES.endpointFlow),
          queryInstant(QUERIES.endpointFlowByMethodStatus),
          queryInstant(QUERIES.endpointCountersByMethodStatus),
          queryRange(QUERIES.endpointFlowRange, start, now, PLAYBACK_STEP_SECONDS),
          queryRange(QUERIES.endpointFlowByMethodStatusRange, start, now, PLAYBACK_STEP_SECONDS),
          queryInstant(QUERIES.topEndpoints)
        ]);

        if (!alive) return;

        const rpsValue = parseSingleValue(rpsResult, 0);
        const errorRateValue = parseSingleValue(errorResult, 0);
        const p95Value = parseSingleValue(p95Result, 0);
        const instantBase = parseLabelValuePairs(endpointFlowResult);
        const topFallback = parseLabelValuePairs(topEndpointsResult);
        const mergedInstant = mergeEndpointSeriesWithMethodStatus(
          instantBase.length ? instantBase : topFallback,
          endpointMethodStatusResult
        );
        const { pulseByEndpoint, deltaByEndpoint, nextMap } = computePulseCountsFromCounters(
          endpointCountersResult,
          prevCounterValuesRef.current
        );
        const realtimeDeltas = buildRealtimeDeltas(realtimeEventsRef.current, now, EVENTS_LOOKBACK_SECONDS);
        prevCounterValuesRef.current = nextMap;
        const mergedPulseByEndpoint =
          dataSourceMode === "hybrid"
            ? mergePulseMaps(pulseByEndpoint, realtimeDeltas.pulseByEndpoint)
            : pulseByEndpoint;
        const mergedDeltaByEndpoint =
          dataSourceMode === "hybrid"
            ? mergeDeltaMaps(deltaByEndpoint, realtimeDeltas.deltaByEndpoint)
            : deltaByEndpoint;
        const mergedWithPulses = mergeCounterDeltasIntoEndpoints(
          mergedInstant,
          mergedDeltaByEndpoint,
          mergedPulseByEndpoint,
          dataSourceMode === "hybrid" ? realtimeDeltas.traceByEndpoint : null,
          POLL_SECONDS
        );
        const heldEndpoints = applyFlowActivityHold(
          mergedWithPulses,
          latestEndpointsRef.current,
          activitySeenRef,
          now,
          FLOW_ACTIVITY_HOLD_SECONDS
        );
        const nextLatencyStats =
          dataSourceMode === "hybrid"
            ? buildEndpointLatencyStats(realtimeEventsRef.current, now, EVENTS_LOOKBACK_SECONDS)
            : {};

        const rangeFrames = buildPlaybackFrames(
          parseRangeLabelSeries(endpointFlowRangeResult),
          parseRangeLabelSeries(endpointMethodStatusRangeResult)
        );

        setRps(rpsValue);
        setErrorRate(errorRateValue);
        setP95(p95Value);
        setEndpointLatencyStats(nextLatencyStats);
        latestEndpointsRef.current = heldEndpoints;
        setLatestEndpoints(heldEndpoints);
        setStatus("Connected");
        setLastUpdated(new Date());

        setSnapshotFrames((prev) => {
          const frame = {
            timestamp: now,
            endpoints: heldEndpoints,
            totalRate: heldEndpoints.reduce((sum, endpoint) => sum + endpoint.value, 0)
          };
          const cutoff = now - PLAYBACK_WINDOW_MINUTES * 60;
          return [...prev, frame]
            .filter((item) => item.timestamp >= cutoff)
            .slice(-Math.max(80, Math.ceil((PLAYBACK_WINDOW_MINUTES * 60) / POLL_SECONDS)));
        });

        setPlaybackFrames(rangeFrames.length ? rangeFrames : []);
      } catch (error) {
        if (!alive) return;
        setStatus(error instanceof Error ? error.message : "Failed to fetch metrics");
      }
    };

    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [dataSourceMode]);

  useEffect(() => {
    if (dataSourceMode !== "events") return undefined;
    let alive = true;

    const refreshFromEvents = () => {
      if (!alive) return;
      const now = Math.floor(Date.now() / 1000);
      const windowSeconds = Math.max(0.5, EVENTS_LOOKBACK_SECONDS);
      const realtimeDeltas = buildRealtimeDeltas(realtimeEventsRef.current, now, windowSeconds);
      const endpoints = mergeCounterDeltasIntoEndpoints(
        [],
        realtimeDeltas.deltaByEndpoint,
        realtimeDeltas.pulseByEndpoint,
        realtimeDeltas.traceByEndpoint,
        windowSeconds
      );
      const heldEndpoints = applyFlowActivityHold(
        endpoints,
        latestEndpointsRef.current,
        activitySeenRef,
        now,
        FLOW_ACTIVITY_HOLD_SECONDS
      );

      const totalRequests = [...realtimeDeltas.deltaByEndpoint.values()].reduce(
        (sum, entry) => sum + (Number(entry?.total) || 0),
        0
      );
      const status5xx = [...realtimeDeltas.deltaByEndpoint.values()].reduce(
        (sum, entry) => sum + (Number(entry?.statuses?.["5xx"]) || 0),
        0
      );
      const cutoff = now - windowSeconds;
      const durations = realtimeEventsRef.current
        .filter((event) => event?.timestamp >= cutoff && event?.timestamp <= now + 1)
        .map((event) => event?.durationMs)
        .filter((value) => Number.isFinite(value));
      const nextLatencyStats = buildEndpointLatencyStats(
        realtimeEventsRef.current,
        now,
        windowSeconds
      );

      const nextRps = totalRequests / windowSeconds;
      const nextErrorRate = totalRequests > 0 ? (status5xx / totalRequests) * 100 : 0;
      const nextP95Ms = percentile(durations, 0.95);

      setRps(nextRps);
      setErrorRate(nextErrorRate);
      setP95(nextP95Ms / 1000);
      setEndpointLatencyStats(nextLatencyStats);
      latestEndpointsRef.current = heldEndpoints;
      setLatestEndpoints(heldEndpoints);
      setPlaybackFrames([]);
      setStatus(
        eventsStatus === "connected"
          ? "Connected (Realtime events)"
          : `Realtime stream: ${eventsStatus}`
      );
      setLastUpdated(new Date());

      setSnapshotFrames((prev) => {
        const frame = {
          timestamp: now,
          endpoints: heldEndpoints,
          totalRate: heldEndpoints.reduce((sum, endpoint) => sum + endpoint.value, 0)
        };
        const cutoffTimestamp = now - PLAYBACK_WINDOW_MINUTES * 60;
        return [...prev, frame]
          .filter((item) => item.timestamp >= cutoffTimestamp)
          .slice(-Math.max(80, Math.ceil((PLAYBACK_WINDOW_MINUTES * 60) / POLL_SECONDS)));
      });
    };

    refreshFromEvents();
    const timer = setInterval(refreshFromEvents, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [dataSourceMode, eventsStatus]);

  const timelineFrames = playbackFrames.length ? playbackFrames : snapshotFrames;
  const timelineActivity = useMemo(
    () => timelineFrames.map((frame) => frameTrafficScore(frame)),
    [timelineFrames]
  );

  useEffect(() => {
    if (!timelineFrames.length) return;
    if (!playbackInitialized) {
      setPlaybackInitialized(true);
      setPlaybackIndex(timelineFrames.length - 1);
    } else {
      setPlaybackIndex((prev) => Math.min(prev, timelineFrames.length - 1));
    }
    setHistory(timelineFrames.map((frame) => frame.totalRate).slice(-HISTORY_SIZE));
  }, [timelineFrames, playbackInitialized]);

  useEffect(() => {
    if (viewMode !== "timeline" || !isPlaying || timelineFrames.length < 2) return undefined;
    const timer = setInterval(() => {
      setPlaybackIndex((prev) => (prev + 1) % timelineFrames.length);
    }, PLAYBACK_TICK_MS);
    return () => clearInterval(timer);
  }, [viewMode, isPlaying, timelineFrames.length]);

  useEffect(() => {
    if (viewMode === "instant") setIsPlaying(false);
  }, [viewMode]);

  const currentFrame = timelineFrames[playbackIndex] || null;
  const instantTimestamp = lastUpdated ? Math.floor(lastUpdated.getTime() / 1000) : null;
  const rawDisplayEndpoints = useMemo(() => {
    if (viewMode === "timeline" && currentFrame?.endpoints?.length) {
      return [...currentFrame.endpoints].sort((a, b) => b.value - a.value);
    }
    return [...latestEndpoints].sort((a, b) => b.value - a.value);
  }, [viewMode, currentFrame, latestEndpoints]);
  const includeUnseenOpenApi = endpointDisplayMode === "all_documented";
  const openApiMerged = useMemo(
    () =>
      mapEndpointsWithOpenApi(
        rawDisplayEndpoints,
        openApiIndex,
        includeUnseenOpenApi,
        selectedOperationKeySet
      ),
    [rawDisplayEndpoints, openApiIndex, includeUnseenOpenApi, selectedOperationKeySet]
  );
  useEffect(() => {
    if (!keepSeenEndpointsVisible || endpointDisplayMode !== "active_only") {
      stickyEndpointsRef.current.clear();
    }
  }, [keepSeenEndpointsVisible, endpointDisplayMode]);
  const displayEndpoints = useMemo(() => {
    const baseEndpoints = openApiMerged.endpoints.filter(
      (endpoint) => showUnrecognizedLive || Boolean(endpoint.openApi)
    );
    if (endpointDisplayMode === "all_documented") return baseEndpoints;
    const activeEndpoints = baseEndpoints.filter((endpoint) => {
      if ((endpoint.value || 0) > 0) return true;
      const pulses = Object.values(endpoint.pulseMethods || {}).reduce((sum, value) => sum + value, 0);
      return pulses > 0;
    });
    if (!keepSeenEndpointsVisible) return activeEndpoints;

    const sticky = stickyEndpointsRef.current;
    const activeByKey = new Map(activeEndpoints.map((endpoint) => [endpointIdentityKey(endpoint), endpoint]));
    const availableKeys = new Set(baseEndpoints.map((endpoint) => endpointIdentityKey(endpoint)));

    activeByKey.forEach((endpoint, key) => {
      sticky.set(key, endpoint);
    });

    baseEndpoints.forEach((endpoint) => {
      const key = endpointIdentityKey(endpoint);
      if (sticky.has(key) && !activeByKey.has(key)) {
        sticky.set(key, endpoint);
      }
    });

    [...sticky.keys()].forEach((key) => {
      if (!availableKeys.has(key)) sticky.delete(key);
    });

    return [...sticky.values()].sort((a, b) => b.value - a.value);
  }, [openApiMerged, endpointDisplayMode, keepSeenEndpointsVisible, showUnrecognizedLive]);
  const flowLayout = useMemo(
    () =>
      clusterEndpointsForFlow(displayEndpoints, {
        enabled:
          flowClusteringEnabled &&
          !(keepSeenEndpointsVisible && endpointLayoutMode === "top_down_diagram"),
        maxPerGroup: clusterMaxPerGroup,
        maxTotal: clusterMaxNodes
      }),
    [
      displayEndpoints,
      flowClusteringEnabled,
      keepSeenEndpointsVisible,
      endpointLayoutMode,
      clusterMaxPerGroup,
      clusterMaxNodes
    ]
  );
  const flowEndpoints = flowLayout.endpoints;
  const collapsedEndpointCount = flowLayout.collapsedCount;
  const openApiCoverage = openApiMerged.coverage;
  const activeEndpoints = useMemo(
    () => displayEndpoints.filter((endpoint) => isEndpointActive(endpoint)).length,
    [displayEndpoints]
  );
  const formattedUpdatedAt = useMemo(
    () => (lastUpdated ? lastUpdated.toLocaleTimeString() : "never"),
    [lastUpdated]
  );

  const endpointMethodChips = useMemo(() => {
    const counts = { ALL: displayEndpoints.length };
    METHOD_ORDER.filter((method) => method !== "OTHER").forEach((method) => {
      counts[method] = displayEndpoints.filter((endpoint) => {
        if ((Number(endpoint.methods?.[method]) || 0) > 0) return true;
        return String(endpoint.openApi?.method || "").toUpperCase() === method;
      }).length;
    });
    return [
      { key: "ALL", label: "All", count: counts.ALL || 0 },
      ...METHOD_ORDER.filter((method) => method !== "OTHER").map((method) => ({
        key: method,
        label: METHOD_META[method].label,
        count: counts[method] || 0
      }))
    ];
  }, [displayEndpoints]);

  const filteredEndpoints = useMemo(() => {
    const searchTerm = endpointSearch.trim().toLowerCase();
    return displayEndpoints.filter((endpoint) => {
      if (endpointMethodFilter !== "ALL") {
        const methodRate = Number(endpoint.methods?.[endpointMethodFilter]) || 0;
        const openApiMethod = String(endpoint.openApi?.method || "").toUpperCase();
        if (methodRate <= 0 && openApiMethod !== endpointMethodFilter) return false;
      }
      if (!searchTerm) return true;
      const searchable = `${endpoint.label} ${endpoint.group} ${endpoint.openApi?.summary || ""}`.toLowerCase();
      return searchable.includes(searchTerm);
    });
  }, [displayEndpoints, endpointSearch, endpointMethodFilter]);

  const endpointRows = useMemo(
    () => filteredEndpoints.slice(0, endpointVisibleLimit),
    [filteredEndpoints, endpointVisibleLimit]
  );
  const hasMoreEndpointRows = endpointVisibleLimit < filteredEndpoints.length;

  useEffect(() => {
    setEndpointVisibleLimit(12);
  }, [endpointSearch, endpointMethodFilter]);

  const endpointByKey = useMemo(() => {
    const map = new Map();
    [...displayEndpoints, ...flowEndpoints].forEach((endpoint) => {
      map.set(endpointIdentityKey(endpoint), endpoint);
    });
    return map;
  }, [displayEndpoints, flowEndpoints]);
  const filteredKeys = useMemo(
    () => new Set(filteredEndpoints.map((endpoint) => endpointIdentityKey(endpoint))),
    [filteredEndpoints]
  );

  useEffect(() => {
    if (!filteredEndpoints.length) {
      if (!displayEndpoints.length && selectedEndpointKey) {
        setSelectedEndpointKey("");
      }
      return;
    }
    const hasActiveListFilter = endpointSearch.trim().length > 0 || endpointMethodFilter !== "ALL";
    if (!selectedEndpointKey || !endpointByKey.has(selectedEndpointKey)) {
      setSelectedEndpointKey(endpointIdentityKey(filteredEndpoints[0]));
      return;
    }
    if (hasActiveListFilter && !filteredKeys.has(selectedEndpointKey)) {
      setSelectedEndpointKey(endpointIdentityKey(filteredEndpoints[0]));
    }
  }, [
    filteredEndpoints,
    displayEndpoints.length,
    filteredKeys,
    selectedEndpointKey,
    endpointSearch,
    endpointMethodFilter,
    endpointByKey
  ]);

  const selectedEndpoint = useMemo(() => {
    if (!selectedEndpointKey) return null;
    return endpointByKey.get(selectedEndpointKey) || null;
  }, [endpointByKey, selectedEndpointKey]);
  const selectedEndpointIdentity = selectedEndpoint
    ? endpointIdentityKey(selectedEndpoint)
    : "";
  const selectedEndpointMethod = selectedEndpoint
    ? dominantKey(
        selectedEndpoint.methods,
        String(selectedEndpoint.openApi?.method || "GET").toUpperCase()
      )
    : "GET";
  const detailEndpointLabel = selectedEndpoint?.label || "/admin/plans";
  const detailErrorRows = COMING_SOON_TAB_MOCKS.errors.rows || [];
  const selectedEndpointStatuses = selectedEndpoint?.statuses || emptyStatuses();
  const selectedEndpointStatusTotal =
    (Number(selectedEndpointStatuses["2xx"]) || 0) +
    (Number(selectedEndpointStatuses["4xx"]) || 0) +
    (Number(selectedEndpointStatuses["5xx"]) || 0) +
    (Number(selectedEndpointStatuses.other) || 0);
  const selectedEndpointTraceUrl = buildTraceUrl(selectedEndpoint?.traceId || "");
  const selectedEndpointLatency = selectedEndpoint
    ? endpointLatencyStats[selectedEndpoint.label] || null
    : null;
  const selectedEndpointReqPerSecond = Number(selectedEndpoint?.value) || 0;
  const selectedEndpointEstimatedTotal = selectedEndpointReqPerSecond * PLAYBACK_WINDOW_MINUTES * 60;
  const selectedEndpointErrorRatio =
    selectedEndpointStatusTotal > 0
      ? ((Number(selectedEndpointStatuses["5xx"]) || 0) / selectedEndpointStatusTotal) * 100
      : 0;
  const activeEndpointRatio = displayEndpoints.length
    ? (activeEndpoints / displayEndpoints.length) * 100
    : 0;
  const clusterLabelCount = new Set(displayEndpoints.map((endpoint) => endpoint.group)).size;
  const railComingSoonHint = LEFT_RAIL_MODULES.find((item) => item.id === activeRailModule && !item.live);
  const detailTabMeta = DETAIL_TABS.find((tab) => tab.id === detailTab) || DETAIL_TABS[0];
  const detailTabMock = detailTabMeta.live ? null : COMING_SOON_TAB_MOCKS[detailTabMeta.id];

  const handleScrub = (value) => {
    setPlaybackIndex(value);
    setIsPlaying(false);
  };

  const renderComingSoonDetail = () => {
    if (!detailTabMock) return null;
    return (
      <div>
        <div className="mb-2 inline-flex rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-200">
          Coming soon
        </div>
        <p className="mb-3 text-xs text-slate-400">
          This tab is currently mock data only. Live wiring lands in a later release.
        </p>
        {detailTabMock.cards?.map((card) => (
          <div
            key={`mock-card-${detailTabMeta.id}-${card.label}`}
            className="mb-2 rounded-lg border border-slate-800/80 bg-slate-900/65 p-2 last:mb-0"
          >
            <p className="text-[11px] text-slate-400">{card.label}</p>
            <p className={`mt-1 text-sm font-semibold ${card.tone}`}>{card.value}</p>
            <p className="mt-1 text-[10px] text-slate-500">mock data</p>
          </div>
        ))}
        {detailTabMeta.id === "errors" && detailTabMock.rows?.length ? (
          <div className="mt-3 rounded-lg border border-slate-800/80 bg-slate-900/65 p-2">
            {detailTabMock.rows.map((row) => (
              <div
                key={`mock-error-${row.code}-${row.ago}`}
                className="mb-1 flex items-center justify-between text-xs last:mb-0"
              >
                <span className="text-rose-200">{row.code}</span>
                <span className="text-slate-300">{row.message}</span>
                <span className="text-slate-500">{row.ago}</span>
              </div>
            ))}
          </div>
        ) : null}
        {detailTabMeta.id === "raw_data" && detailTabMock.snippet ? (
          <pre className="mt-3 overflow-auto rounded-lg border border-slate-800/80 bg-slate-950/70 p-2 text-[11px] text-slate-300">
            {detailTabMock.snippet}
          </pre>
        ) : null}
      </div>
    );
  };

  return (
    <main className="min-h-screen bg-[#020817] text-slate-100">
      <header className="border-b border-slate-800/70 bg-[#031027]/95">
        <div className="mx-auto flex max-w-[1900px] flex-wrap items-center gap-3 px-4 py-2.5 xl:px-6">
          <div className="flex items-center gap-2 rounded-lg border border-slate-700/80 bg-[#07162e]/80 px-3 py-1.5">
            <span className="text-xl font-bold text-sky-300">zko</span>
          </div>
          <select className="min-w-[180px] rounded-lg border border-slate-700/80 bg-[#07162e]/80 px-3 py-1.5 text-sm text-slate-100">
            <option>Production API</option>
            <option>Staging API</option>
          </select>
          <div className="flex min-w-[340px] flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-300">
            <span className="inline-flex items-center gap-1.5 text-emerald-400">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              {eventsStatus === "connected" ? "Connected" : "Connecting"}
              <span className="text-slate-400">(Realtime events)</span>
            </span>
            <span className="text-slate-500">|</span>
            <span>Refresh: {POLL_SECONDS}s</span>
            <span className="text-slate-500">|</span>
            <span>Window: {PLAYBACK_WINDOW_MINUTES}m</span>
            <span className="text-slate-500">|</span>
            <span>Last update: {formattedUpdatedAt}</span>
            <span className="text-slate-500">|</span>
            <span>Events: {eventsStatus === "connected" ? "connected" : "connecting"}</span>
          </div>
          <div className="relative flex items-center gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700/80 bg-[#07162e]/80 px-3 py-1.5 text-sm text-slate-100"
            >
              <span aria-hidden className="text-slate-300">[]</span>
              Last {PLAYBACK_WINDOW_MINUTES} minutes
              <span aria-hidden className="text-slate-400">v</span>
            </button>
            <button
              type="button"
              title="Refresh"
              onClick={() => setLastUpdated(new Date())}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700/80 bg-[#07162e]/80 text-slate-200"
            >
              R
            </button>
            <button
              type="button"
              title="Controls"
              onClick={() => setShowAdvancedControls((prev) => !prev)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700/80 bg-[#07162e]/80 text-slate-200"
            >
              C
            </button>
            {showAdvancedControls ? (
              <div className="absolute right-0 top-11 z-40 w-[360px] rounded-xl border border-slate-700/80 bg-slate-900/95 p-3 shadow-2xl shadow-slate-950/70">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-sm font-semibold text-slate-100">Grouped Controls</p>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedControls(false)}
                    className="rounded border border-slate-700/80 px-2 py-0.5 text-xs text-slate-300"
                  >
                    Close
                  </button>
                </div>

                <div className="mb-3 rounded-lg border border-slate-800/80 bg-slate-950/55 p-2">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Data & Playback</p>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-slate-300">
                      Source
                      <select
                        value={dataSourceMode}
                        onChange={(event) =>
                          setDataSourceMode(normalizeDataSourceMode(event.target.value, dataSourceMode))
                        }
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      >
                        <option value="grafana">Grafana</option>
                        <option value="hybrid" disabled={!eventsConfigured}>
                          Hybrid
                        </option>
                        <option value="events" disabled={!eventsConfigured}>
                          Events
                        </option>
                      </select>
                    </label>
                    <label className="text-xs text-slate-300">
                      View
                      <select
                        value={viewMode}
                        onChange={(event) => setViewMode(event.target.value === "timeline" ? "timeline" : "instant")}
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      >
                        <option value="instant">Instant</option>
                        <option value="timeline">Timeline</option>
                      </select>
                    </label>
                  </div>
                </div>

                <div className="mb-3 rounded-lg border border-slate-800/80 bg-slate-950/55 p-2">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Declutter & Layout</p>
                  <label className="mb-1 flex items-center justify-between text-xs text-slate-300">
                    Compact labels
                    <input
                      type="checkbox"
                      checked={compactLabels}
                      onChange={(event) => setCompactLabels(event.target.checked)}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-slate-300">
                      Top N labels
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={labelTopN}
                        disabled={!compactLabels}
                        onChange={(event) => setLabelTopN(clamp(Number(event.target.value) || 1, 1, 100))}
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                    <label className="text-xs text-slate-300">
                      Labels / group
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={labelsPerGroup}
                        disabled={!compactLabels}
                        onChange={(event) => setLabelsPerGroup(clamp(Number(event.target.value) || 1, 1, 10))}
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                  </div>
                  <label className="mt-2 text-xs text-slate-300">
                    Layout
                    <select
                      value={endpointLayoutMode}
                      onChange={(event) => setEndpointLayoutMode(event.target.value)}
                      className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                    >
                      <option value="grouped_radial">Grouped radial</option>
                      <option value="top_down_diagram">Top-down diagram</option>
                      <option value="compact_ring">Compact ring</option>
                      <option value="grid">Grid</option>
                      <option value="method_lanes">Method lanes</option>
                      <option value="free_move">Free move</option>
                    </select>
                  </label>
                  <label className="mt-2 flex items-center justify-between text-xs text-slate-300">
                    Lock node positions
                    <input
                      type="checkbox"
                      checked={lockNodePositions}
                      onChange={(event) => setLockNodePositions(event.target.checked)}
                    />
                  </label>
                </div>

                <div className="mb-3 rounded-lg border border-slate-800/80 bg-slate-950/55 p-2">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Clustering</p>
                  <label className="mb-1 flex items-center justify-between text-xs text-slate-300">
                    Enabled
                    <input
                      type="checkbox"
                      checked={flowClusteringEnabled}
                      onChange={(event) => setFlowClusteringEnabled(event.target.checked)}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-slate-300">
                      Max / group
                      <input
                        type="number"
                        min={1}
                        max={50}
                        value={clusterMaxPerGroup}
                        disabled={!flowClusteringEnabled}
                        onChange={(event) => setClusterMaxPerGroup(clamp(Number(event.target.value) || 1, 1, 50))}
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                    <label className="text-xs text-slate-300">
                      Max nodes
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={clusterMaxNodes}
                        disabled={!flowClusteringEnabled}
                        onChange={(event) => setClusterMaxNodes(clamp(Number(event.target.value) || 1, 1, 200))}
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                  </div>
                </div>

                <div className="mb-3 rounded-lg border border-slate-800/80 bg-slate-950/55 p-2">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Motion & Pulse</p>
                  <label className="mb-1 flex items-center justify-between text-xs text-slate-300">
                    Pause motion
                    <input
                      type="checkbox"
                      checked={motionPaused}
                      onChange={(event) => setMotionPaused(event.target.checked)}
                    />
                  </label>
                  <label className="mb-1 flex items-center justify-between text-xs text-slate-300">
                    Show pulse badges
                    <input
                      type="checkbox"
                      checked={showPulseBadges}
                      onChange={(event) => setShowPulseBadges(event.target.checked)}
                    />
                  </label>
                  <label className="text-xs text-slate-300">
                    Pulse speed ({pulseSpeed.toFixed(1)}x)
                    <input
                      type="range"
                      min={0.5}
                      max={2}
                      step={0.1}
                      value={pulseSpeed}
                      onChange={(event) => setPulseSpeed(clamp(Number(event.target.value) || 1, 0.5, 2))}
                      className="mt-1 w-full"
                    />
                  </label>
                  <label className="mt-2 text-xs text-slate-300">
                    Cord brightness
                    <select
                      value={cordBrightness}
                      onChange={(event) => setCordBrightness(event.target.value === "subtle" ? "subtle" : "bright")}
                      className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                    >
                      <option value="bright">Bright</option>
                      <option value="subtle">Subtle</option>
                    </select>
                  </label>
                </div>

                <div className="rounded-lg border border-slate-800/80 bg-slate-950/55 p-2">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Avatars</p>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-slate-300">
                      Request avatar
                      <select
                        value={requestAvatarConfig.presetId}
                        onChange={(event) =>
                          setRequestAvatarConfig((prev) => ({
                            ...prev,
                            mode: "preset",
                            presetId: normalizePulseAvatar(event.target.value, REQUEST_AVATAR_DEFAULT_PRESET)
                          }))
                        }
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      >
                        {PULSE_AVATAR_OPTIONS.map((option) => (
                          <option key={`request-avatar-${option.id}`} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-xs text-slate-300">
                      Response avatar
                      <select
                        value={responseAvatarConfig.presetId}
                        onChange={(event) =>
                          setResponseAvatarConfig((prev) => ({
                            ...prev,
                            mode: "preset",
                            presetId: normalizePulseAvatar(event.target.value, RESPONSE_AVATAR_DEFAULT_PRESET)
                          }))
                        }
                        className="mt-1 w-full rounded border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-xs text-slate-100"
                      >
                        {PULSE_AVATAR_OPTIONS.map((option) => (
                          <option key={`response-avatar-${option.id}`} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="mt-2 text-[11px] text-slate-500">
                    {requestAvatarFeedback?.text || responseAvatarFeedback?.text || "Preset mode active."}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <div className="mx-auto flex min-h-[calc(100vh-54px)] max-w-[1900px] flex-col xl:flex-row">
        <nav className="hidden w-24 flex-col items-center border-r border-slate-800/70 bg-[#020b1a] px-3 py-4 xl:flex">
          <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-700/70 bg-slate-950/90 text-lg font-semibold text-sky-200">
            z
          </div>
          <div className="flex w-full flex-1 flex-col gap-2">
            {LEFT_RAIL_MODULES.map((module) => {
              const active = activeRailModule === module.id;
              return (
                <button
                  key={`rail-${module.id}`}
                  type="button"
                  onClick={() => setActiveRailModule(module.id)}
                  className={`rounded-xl border px-2 py-3 text-[11px] transition ${
                    active
                      ? "border-sky-300/50 bg-sky-400/18 text-sky-100"
                      : "border-slate-800/80 bg-slate-900/40 text-slate-300 hover:border-slate-700/80 hover:text-slate-100"
                  }`}
                >
                  <span className="mb-1 block text-base">
                    <RailIcon icon={module.icon} />
                  </span>
                  <span className="block">{module.label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setActiveRailModule("help")}
            className="mb-2 mt-3 h-8 w-8 rounded-full border border-slate-700/70 bg-slate-900/70 text-xs text-slate-300"
          >
            ?
          </button>
          <div className="h-8 w-8 rounded-full border border-slate-700/70 bg-slate-900/70" />
        </nav>

        <aside className="w-full border-b border-slate-800/70 bg-[#061225]/95 p-3 xl:w-[390px] xl:border-b-0 xl:border-r">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/70 px-1 pb-2">
            <div className="flex items-center gap-6">
              <div className="border-b-2 border-fuchsia-400 pb-1 text-sm font-semibold text-slate-100">
                Endpoints <span className="ml-1 text-slate-300">{displayEndpoints.length}</span>
              </div>
              <div className="pb-1 text-sm text-slate-400">Unmapped <span className="ml-1">{openApiCoverage.unmappedMetricEndpoints}</span></div>
            </div>
          </div>
          {railComingSoonHint ? (
            <div className="mb-3 rounded-xl border border-amber-300/30 bg-amber-500/10 p-3">
              <div className="mb-1 inline-flex rounded-full bg-amber-400/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                Coming soon
              </div>
              <p className="text-xs text-amber-100/85">{railComingSoonHint.hint}</p>
            </div>
          ) : null}
          <div className="mb-3">
            <input
              type="text"
              value={endpointSearch}
              onChange={(event) => setEndpointSearch(event.target.value)}
              placeholder="Search endpoints..."
              className="w-full rounded-xl border border-slate-700/70 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none"
            />
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            {endpointMethodChips.map((chip) => {
              const active = endpointMethodFilter === chip.key;
              const chipColor = chip.key === "ALL" ? "#8cb8ff" : METHOD_META[chip.key]?.request || "#9ca3af";
              return (
                <button
                  key={`chip-${chip.key}`}
                  type="button"
                  onClick={() => setEndpointMethodFilter(chip.key)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                    active
                      ? "border-sky-300/60 bg-sky-500/20 text-sky-100"
                      : "border-slate-700/70 bg-slate-900/65 text-slate-300 hover:border-slate-600 hover:text-slate-100"
                  }`}
                  style={!active ? { borderColor: `${chipColor}44` } : undefined}
                >
                  {chip.label} <span className="text-[10px] text-slate-400">{chip.count}</span>
                </button>
              );
            })}
          </div>
          <div className="max-h-[52vh] space-y-1.5 overflow-auto pr-1">
            {endpointRows.map((endpoint) => {
              const key = endpointIdentityKey(endpoint);
              const selected = selectedEndpointKey === key;
              const method = dominantKey(endpoint.methods, String(endpoint.openApi?.method || "GET").toUpperCase());
              const statusClass = dominantKey(endpoint.statuses, "2xx");
              return (
                <button
                  key={`endpoint-row-${key}`}
                  type="button"
                  onClick={() => {
                    setSelectedEndpointKey(key);
                    setDetailTab("overview");
                    setDetailPanelOpen(true);
                    setActiveRailModule("endpoints");
                  }}
                  className={`w-full rounded-xl border p-2 text-left transition ${
                    selected
                      ? "border-sky-300/55 bg-sky-500/10"
                      : "border-slate-800/80 bg-slate-950/45 hover:border-slate-700/80"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="rounded-md px-2 py-0.5 text-[10px] font-bold text-slate-950"
                      style={{ backgroundColor: METHOD_META[method]?.request || METHOD_META.OTHER.request }}
                    >
                      {method}
                    </span>
                    <span className="truncate text-sm font-medium text-slate-100">{endpoint.label}</span>
                    <span
                      className={`ml-auto inline-flex h-5 w-9 items-center rounded-full border ${
                        endpoint.value > 1 ? "border-pink-300/70 bg-pink-500/70" : "border-slate-600 bg-slate-700/60"
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full bg-white transition ${
                          endpoint.value > 1 ? "translate-x-4" : "translate-x-0.5"
                        }`}
                      />
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="truncate">{endpoint.group}</span>
                    <span style={{ color: STATUS_META[statusClass]?.response || STATUS_META.other.response }}>
                      {endpoint.value.toFixed(2)} req/s
                    </span>
                  </div>
                </button>
              );
            })}
            {!endpointRows.length ? (
              <div className="rounded-xl border border-slate-800/80 bg-slate-950/45 p-4 text-center text-sm text-slate-400">
                No endpoints match this filter.
              </div>
            ) : null}
          </div>
          {hasMoreEndpointRows ? (
            <button
              type="button"
              onClick={() => setEndpointVisibleLimit((prev) => prev + 12)}
              className="mt-3 w-full rounded-xl border border-slate-700/80 bg-slate-900/70 px-3 py-2 text-sm text-slate-200 hover:border-slate-600"
            >
              Load more endpoints
            </button>
          ) : null}
          <div className="mt-4 rounded-xl border border-slate-700/70 bg-slate-950/55 p-3">
            <p className="text-sm font-semibold text-slate-100">Coverage</p>
            <p className="mt-1 text-xs text-slate-400">
              {openApiCoverage.seenOperations}/{openApiCoverage.documentedOperations} documented operations
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800/80">
              <div
                className="h-full rounded-full bg-gradient-to-r from-pink-500 to-cyan-400"
                style={{
                  width: `${
                    openApiCoverage.documentedOperations > 0
                      ? (openApiCoverage.seenOperations / openApiCoverage.documentedOperations) * 100
                      : 0
                  }%`
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => setShowOpenApiImportModal(true)}
              className="mt-3 w-full rounded-lg border border-slate-700/80 bg-slate-900/70 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-slate-600"
            >
              Import / change OpenAPI
            </button>
          </div>
        </aside>

        <section
          className={`flex min-w-0 flex-1 flex-col border-b border-slate-800/70 bg-[#040f22]/90 xl:border-b-0${
            detailPanelOpen ? " xl:border-r" : ""
          }`}
        >
          <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-5">
            <article className="rounded-2xl border border-slate-700/70 bg-slate-950/45 p-3">
              <p className="text-xs uppercase tracking-[0.16em] text-slate-400">Requests / s</p>
              <p className="mt-1 text-3xl font-semibold text-slate-100">{rps.toFixed(2)}</p>
              <TinyTrend points={history} color="#4ade80" />
            </article>
            <article className="rounded-2xl border border-slate-700/70 bg-slate-950/45 p-3">
              <p className="text-xs uppercase tracking-[0.16em] text-slate-400">Active endpoints</p>
              <p className="mt-1 text-3xl font-semibold text-slate-100">
                {activeEndpoints} <span className="text-base text-slate-400">/ {displayEndpoints.length}</span>
              </p>
              <TinyTrend points={history.map((point) => (point > 0 ? activeEndpointRatio : 0))} color="#60a5fa" />
            </article>
            <article className="rounded-2xl border border-slate-700/70 bg-slate-950/45 p-3">
              <p className="text-xs uppercase tracking-[0.16em] text-slate-400">Error rate</p>
              <p className="mt-1 text-3xl font-semibold text-rose-200">{errorRate.toFixed(2)}%</p>
              <TinyTrend points={history.map((point) => Math.max(0, errorRate + (point - rps) * 0.45))} color="#f43f5e" />
            </article>
            <article className="rounded-2xl border border-slate-700/70 bg-slate-950/45 p-3">
              <p className="text-xs uppercase tracking-[0.16em] text-slate-400">Avg latency</p>
              <p className="mt-1 text-3xl font-semibold text-slate-100">{(p95 * 1000).toFixed(0)} ms</p>
              <TinyTrend points={history.map((point) => Math.max(1, p95 * 1000 + (point - rps) * 3.2))} color="#22d3ee" />
            </article>
            <article className="rounded-2xl border border-slate-700/70 bg-slate-950/45 p-3">
              <p className="text-xs uppercase tracking-[0.16em] text-slate-400">Clusters</p>
              <p className="mt-1 text-3xl font-semibold text-slate-100">{clusterLabelCount}</p>
              <TinyTrend points={history.map((point) => Math.max(1, clusterLabelCount + (point - rps) * 0.18))} color="#a78bfa" />
            </article>
          </div>
          <div className="px-4 pb-4">
            <FlowMap
              endpoints={flowEndpoints}
              p95Latency={p95}
              frameCount={viewMode === "timeline" ? timelineFrames.length : 1}
              frameIndex={viewMode === "timeline" ? playbackIndex : 0}
              playbackTimestamp={viewMode === "timeline" ? currentFrame?.timestamp || null : instantTimestamp}
              showTimelineControls={viewMode === "timeline"}
              compactLabels={compactLabels}
              labelTopN={labelTopN}
              labelsPerGroup={labelsPerGroup}
              collapsedEndpointCount={collapsedEndpointCount}
              layoutMode={endpointLayoutMode}
              pulseSpeed={pulseSpeed}
              motionPaused={motionPaused}
              cordBrightness={cordBrightness}
              requestAvatarSpec={requestAvatarSpec}
              responseAvatarSpec={responseAvatarSpec}
              selectedEndpointKey={selectedEndpointIdentity}
              onSelectEndpoint={(endpoint) => {
                setSelectedEndpointKey(endpointIdentityKey(endpoint));
                setDetailTab("overview");
                setDetailPanelOpen(true);
              }}
              isPlaying={isPlaying}
              showPulseBadges={showPulseBadges}
              timelineActivity={timelineActivity}
              lockNodePositions={lockNodePositions}
              onTogglePlay={() => {
                setMotionPaused((prev) => !prev);
                setIsPlaying((prev) => !prev);
              }}
              onScrub={handleScrub}
              onPulseSpeedChange={setPulseSpeed}
            />
          </div>
        </section>

        {detailPanelOpen ? (
        <aside className="w-full border-l border-slate-800/70 bg-[#061225]/95 p-3 xl:w-[380px]">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-2xl font-semibold text-slate-50">
              <span>{detailEndpointLabel}</span>
              <span
                className="rounded-md px-2 py-0.5 text-xs font-bold text-slate-950"
                style={{ backgroundColor: METHOD_META[selectedEndpointMethod]?.request || METHOD_META.OTHER.request }}
              >
                {selectedEndpointMethod}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDetailPanelOpen(false)}
              className="text-xl text-slate-400 hover:text-slate-200"
            >
              ×
            </button>
          </div>
          <div className="mb-3 flex border-b border-slate-800/80 text-sm">
            {DETAIL_TABS.map((tab) => (
              <button
                key={`detail-tab-${tab.id}`}
                type="button"
                onClick={() => setDetailTab(tab.id)}
                className={`mr-5 pb-2 ${
                  detailTab === tab.id
                    ? "border-b-2 border-fuchsia-400 text-fuchsia-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {detailTabMeta.live ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/45 p-3">
                <div className="mb-1 text-sm text-slate-400">Requests / s</div>
                <div className="mb-2 text-4xl font-semibold text-slate-100">{selectedEndpointReqPerSecond.toFixed(2)}</div>
                <TinyTrend points={history.map((point) => point * 0.08 + selectedEndpointReqPerSecond)} color="#2188ff" />
                <div className="mt-3 space-y-1 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Total requests</span>
                    <span className="text-slate-100">{formatLargeNumber(selectedEndpointEstimatedTotal)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Error rate (5xx)</span>
                    <span className="text-slate-100">{selectedEndpointErrorRatio.toFixed(2)}%</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Avg latency</span>
                    <span className="text-slate-100">{selectedEndpointLatency ? `${selectedEndpointLatency.avgMs.toFixed(0)} ms` : "N/A"}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">P95 latency</span>
                    <span className="text-slate-100">{selectedEndpointLatency ? `${selectedEndpointLatency.p95Ms.toFixed(0)} ms` : "N/A"}</span>
                  </div>
                </div>
              </div>
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/45 p-3">
                <p className="mb-2 text-lg font-semibold text-slate-100">Status codes</p>
                <div className="mb-2 h-3 overflow-hidden rounded-full bg-slate-800/90">
                  <div className="h-full rounded-l-full bg-emerald-400" style={{ width: `${Math.max(0, ((Number(selectedEndpointStatuses["2xx"]) || 0) / Math.max(selectedEndpointStatusTotal, 0.0001)) * 100)}%` }} />
                </div>
                {["2xx", "4xx", "5xx"].map((statusClass) => {
                  const value = Number(selectedEndpointStatuses[statusClass]) || 0;
                  const pct = selectedEndpointStatusTotal > 0 ? (value / selectedEndpointStatusTotal) * 100 : 0;
                  return (
                    <div key={`detail-status-${statusClass}`} className="mb-1 flex items-center justify-between text-sm last:mb-0">
                      <span className="inline-flex items-center gap-2 text-slate-300">
                        <i className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_META[statusClass].response }} />
                        {statusClass}
                      </span>
                      <span className="text-slate-300">{pct.toFixed(1)}%</span>
                      <span className="text-slate-100">{Math.round(value * 60)}</span>
                    </div>
                  );
                })}
              </div>
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/45 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-lg font-semibold text-slate-100">Recent errors (5xx)</p>
                  <button type="button" className="text-sm text-sky-300">
                    View all
                  </button>
                </div>
                <div className="space-y-1 text-sm">
                  {detailErrorRows.map((row) => (
                    <div key={`recent-error-${row.code}-${row.ago}`} className="flex items-center justify-between rounded-md border border-slate-800/70 px-2 py-1">
                      <span className="text-slate-400">{row.ago}</span>
                      <span className="text-slate-200">{row.code}</span>
                      <span className="text-slate-100">{row.message}</span>
                    </div>
                  ))}
                </div>
              </div>
              <button
                type="button"
                className="w-full rounded-xl border border-slate-700/80 bg-slate-900/70 px-3 py-3 text-sm font-semibold text-slate-100"
              >
                Focus on this node
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-700/70 bg-slate-950/45 p-3">{renderComingSoonDetail()}</div>
          )}
        </aside>
        ) : null}
      </div>

      {showOpenApiImportModal ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-slate-950/65 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-700/80 bg-slate-900/95 p-5 shadow-2xl shadow-slate-950/70">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-xl font-semibold text-slate-50">Import OpenAPI</h3>
                <p className="mt-1 text-sm text-slate-400">Choose URL or pasted JSON.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowOpenApiImportModal(false)}
                className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-2 py-1 text-xs text-slate-300"
              >
                Close
              </button>
            </div>
            <p className="mb-3 text-xs text-slate-400">{openApiStatus}</p>
            <div className="mb-3 flex gap-2">
              <button
                type="button"
                onClick={() => setOpenApiImportMode("url")}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                  openApiImportMode === "url"
                    ? "border-cyan-300/60 bg-cyan-500/20 text-cyan-100"
                    : "border-slate-700/80 bg-slate-900/70 text-slate-300"
                }`}
              >
                URL
              </button>
              <button
                type="button"
                onClick={() => setOpenApiImportMode("json")}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                  openApiImportMode === "json"
                    ? "border-cyan-300/60 bg-cyan-500/20 text-cyan-100"
                    : "border-slate-700/80 bg-slate-900/70 text-slate-300"
                }`}
              >
                Paste JSON
              </button>
            </div>
            {openApiImportMode === "url" ? (
              <div className="grid gap-2">
                <input
                  value={openApiUrl}
                  onChange={(event) => setOpenApiUrl(event.target.value)}
                  placeholder="https://api.example.com/openapi.json"
                  className="rounded-xl border border-slate-700/80 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
                />
                <button
                  type="button"
                  onClick={() => loadOpenApiFromUrl(openApiUrl)}
                  className="justify-self-start rounded-lg border border-slate-700/80 bg-slate-900/75 px-3 py-1.5 text-sm text-slate-100"
                >
                  Import URL
                </button>
              </div>
            ) : (
              <div className="grid gap-2">
                <textarea
                  value={openApiText}
                  onChange={(event) => setOpenApiText(event.target.value)}
                  placeholder='{"openapi":"3.0.0","paths":{...}}'
                  className="min-h-36 rounded-xl border border-slate-700/80 bg-slate-950/70 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                />
                <button
                  type="button"
                  onClick={() => loadOpenApiFromJson(openApiText)}
                  className="justify-self-start rounded-lg border border-slate-700/80 bg-slate-900/75 px-3 py-1.5 text-sm text-slate-100"
                >
                  Import JSON
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </main>
  );
}





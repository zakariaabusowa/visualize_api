const DATASOURCE_UID = import.meta.env.VITE_GRAFANA_DATASOURCE_UID || "";
const PROXY_PATH = (import.meta.env.VITE_GRAFANA_PROXY_PATH || "/grafana-proxy").replace(/\/$/, "");

function requireConfig() {
  const missing = [];
  if (!DATASOURCE_UID) missing.push("VITE_GRAFANA_DATASOURCE_UID");

  if (missing.length) {
    throw new Error(`Missing env vars: ${missing.join(", ")}`);
  }
}

function buildRelativeUrl(path, queryParams = {}) {
  const params = new URLSearchParams();
  Object.entries(queryParams).forEach(([key, value]) => {
    if (value !== undefined && value !== null) params.set(key, String(value));
  });
  const query = params.toString();
  return `${PROXY_PATH}${path}${query ? `?${query}` : ""}`;
}

async function grafanaFetch(path, queryParams = {}) {
  requireConfig();
  const response = await fetch(buildRelativeUrl(path, queryParams), {
    headers: {
      Accept: "application/json"
    }
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Grafana API error ${response.status}: ${text}`);
  }

  return response.json();
}

export async function queryInstant(expr, epochSeconds = Math.floor(Date.now() / 1000)) {
  const path = `/api/datasources/proxy/uid/${DATASOURCE_UID}/api/v1/query`;
  const data = await grafanaFetch(path, { query: expr, time: epochSeconds });
  return data?.data?.result || [];
}

export async function queryRange(expr, startEpochSeconds, endEpochSeconds, stepSeconds) {
  const path = `/api/datasources/proxy/uid/${DATASOURCE_UID}/api/v1/query_range`;
  const data = await grafanaFetch(path, {
    query: expr,
    start: startEpochSeconds,
    end: endEpochSeconds,
    step: stepSeconds
  });
  return data?.data?.result || [];
}

function extractLabel(metric = {}) {
  return metric.handler || metric.path || metric.route || metric.endpoint || metric.uri || "unknown";
}

export function parseSingleValue(result, fallback = 0) {
  if (!Array.isArray(result) || result.length === 0) return fallback;
  const value = Number(result?.[0]?.value?.[1]);
  return Number.isFinite(value) ? value : fallback;
}

export function parseLabelValuePairs(result) {
  if (!Array.isArray(result)) return [];

  return result.map((row) => {
    const metric = row?.metric || {};
    const label = extractLabel(metric);
    const value = Number(row?.value?.[1]);
    return {
      label,
      value: Number.isFinite(value) ? value : 0
    };
  });
}

export function parseRangeLabelSeries(result) {
  if (!Array.isArray(result)) return [];

  return result.map((row) => {
    const metric = row?.metric || {};
    const label = extractLabel(metric);
    const values = Array.isArray(row?.values)
      ? row.values.map((entry) => {
          const timestamp = Number(entry?.[0]);
          const value = Number(entry?.[1]);
          return {
            timestamp: Number.isFinite(timestamp) ? timestamp : 0,
            value: Number.isFinite(value) ? value : 0
          };
        })
      : [];

    return {
      label,
      metric,
      values
    };
  });
}

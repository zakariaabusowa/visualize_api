#!/usr/bin/env node

const argv = process.argv.slice(2);
const positionalArgs = argv.filter((item) => !item.startsWith("--"));
const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const DEFAULT_EXCLUDED_PATH_PATTERNS = [
  /^\/realtime\/events\/?$/i,
  /^\/metrics\/?$/i,
  /^\/docs\/?$/i,
  /^\/redoc\/?$/i,
  /^\/openapi\.json\/?$/i
];

function readArg(name, fallback) {
  const longEq = argv.find((item) => item.startsWith(`--${name}=`));
  if (longEq) return longEq.slice(name.length + 3);
  const index = argv.findIndex((item) => item === `--${name}`);
  if (index >= 0 && index < argv.length - 1) return argv[index + 1];
  return fallback;
}

function readNumberArg(name, fallback, min = Number.NEGATIVE_INFINITY) {
  const raw = readArg(name, fallback);
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

function readPositionalNumber(index, fallback, min = Number.NEGATIVE_INFINITY) {
  const raw = positionalArgs[index];
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

function hasFlag(name) {
  return argv.includes(`--${name}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomFrom(items, fallback = undefined) {
  if (!Array.isArray(items) || items.length === 0) return fallback;
  return items[randomInt(0, items.length - 1)];
}

function statusClass(status) {
  if (status >= 500) return "5xx";
  if (status >= 400) return "4xx";
  if (status >= 300) return "3xx";
  if (status >= 200) return "2xx";
  return "other";
}

function cleanBaseUrl(value) {
  return String(value || "http://localhost:8000").replace(/\/+$/, "");
}

function addCount(map, key, amount = 1) {
  map.set(key, (map.get(key) || 0) + amount);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function formatTop(map, top = 8) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, top);
}

function normalizeKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function parseGroupBias(raw) {
  const map = new Map();
  const text = String(raw || "").trim();
  if (!text) return map;
  const pairs = text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  for (const pair of pairs) {
    const [groupRaw, weightRaw] = pair.split(":");
    const group = normalizeKey(groupRaw);
    const weight = Number(weightRaw);
    if (!group || !Number.isFinite(weight) || weight <= 0) continue;
    map.set(group, weight);
  }
  return map;
}

function resolveGroupBias(group, groupBiasMap) {
  if (!groupBiasMap || groupBiasMap.size === 0) return 1;
  const key = normalizeKey(group);
  if (groupBiasMap.has(key)) return groupBiasMap.get(key);
  for (const [hint, weight] of groupBiasMap.entries()) {
    if (key.includes(hint)) return weight;
  }
  return 1;
}

const STYLE_PROFILES = {
  aurora: {
    waveMin: 0.45,
    waveAmp: 1.25,
    waveSpeed: 3,
    freshnessNew: 2.8,
    freshnessWarm: 1.45,
    spotlight: 2.2,
    nonGetLateBoost: 1.35,
    pulseBase: 0.7,
    pulseAmp: 1.15,
    pulseSpeed: 4,
    jitterBase: 0.75,
    jitterSpan: 1.05,
    breathBase: 0.88,
    breathAmp: 0.12,
    breathSpeed: 5
  },
  pulse: {
    waveMin: 0.55,
    waveAmp: 1.4,
    waveSpeed: 2.2,
    freshnessNew: 2.2,
    freshnessWarm: 1.3,
    spotlight: 2.9,
    nonGetLateBoost: 1.5,
    pulseBase: 0.65,
    pulseAmp: 1.5,
    pulseSpeed: 2.4,
    jitterBase: 0.8,
    jitterSpan: 0.85,
    breathBase: 0.84,
    breathAmp: 0.18,
    breathSpeed: 3.2
  },
  storm: {
    waveMin: 0.35,
    waveAmp: 1.65,
    waveSpeed: 1.7,
    freshnessNew: 2.0,
    freshnessWarm: 1.15,
    spotlight: 2.4,
    nonGetLateBoost: 1.8,
    pulseBase: 0.9,
    pulseAmp: 1.8,
    pulseSpeed: 1.8,
    jitterBase: 0.55,
    jitterSpan: 1.7,
    breathBase: 0.8,
    breathAmp: 0.26,
    breathSpeed: 2.5
  },
  spiral: {
    waveMin: 0.5,
    waveAmp: 1.1,
    waveSpeed: 4.8,
    freshnessNew: 3.2,
    freshnessWarm: 1.8,
    spotlight: 1.8,
    nonGetLateBoost: 1.2,
    pulseBase: 0.75,
    pulseAmp: 0.95,
    pulseSpeed: 5.6,
    jitterBase: 0.85,
    jitterSpan: 0.65,
    breathBase: 0.9,
    breathAmp: 0.08,
    breathSpeed: 7
  }
};

function slugFromPath(pathTemplate) {
  return String(pathTemplate)
    .replace(/[{}]/g, "")
    .split("/")
    .filter(Boolean)
    .slice(0, 2)
    .join("_") || "root";
}

function sampleValueFromSchema(schema, nameHint = "value", depth = 0) {
  if (!schema || depth > 3) return nameHint.includes("id") ? randomInt(1, 250) : `${nameHint}-${randomInt(1, 999)}`;

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return randomFrom(schema.enum, schema.enum[0]);
  }

  if (schema.anyOf?.length) return sampleValueFromSchema(schema.anyOf[0], nameHint, depth + 1);
  if (schema.oneOf?.length) return sampleValueFromSchema(schema.oneOf[0], nameHint, depth + 1);
  if (schema.allOf?.length) return sampleValueFromSchema(schema.allOf[0], nameHint, depth + 1);

  const type = schema.type || (schema.properties ? "object" : undefined);

  if (type === "integer" || type === "number") {
    const min = Number.isFinite(schema.minimum) ? Number(schema.minimum) : 1;
    const max = Number.isFinite(schema.maximum) ? Number(schema.maximum) : min + 250;
    if (type === "integer") return randomInt(min, Math.max(min, max));
    const span = Math.max(max - min, 1);
    return Number((min + Math.random() * span).toFixed(2));
  }

  if (type === "boolean") return Math.random() < 0.5;

  if (type === "array") {
    const itemSchema = schema.items || { type: "string" };
    const count = randomInt(1, 3);
    return Array.from({ length: count }, () => sampleValueFromSchema(itemSchema, `${nameHint}_item`, depth + 1));
  }

  if (type === "object") {
    const props = schema.properties || {};
    const required = new Set(schema.required || []);
    const entries = Object.entries(props).slice(0, 8);
    const obj = {};
    for (const [key, childSchema] of entries) {
      if (!required.has(key) && Math.random() < 0.45) continue;
      obj[key] = sampleValueFromSchema(childSchema, key, depth + 1);
    }
    if (Object.keys(obj).length === 0) {
      obj[nameHint] = `${nameHint}-${randomInt(1, 9999)}`;
    }
    return obj;
  }

  const lowerHint = String(nameHint).toLowerCase();
  if (schema.format === "uuid") {
    const part = () => Math.random().toString(16).slice(2, 6).padEnd(4, "0");
    return `${part()}${part()}-${part()}-${part()}-${part()}-${part()}${part()}${part()}`;
  }
  if (schema.format === "date-time") return new Date(Date.now() - randomInt(0, 86400000)).toISOString();
  if (schema.format === "email") return `viz.${randomInt(10, 9999)}@example.com`;
  if (lowerHint.includes("id")) return String(randomInt(1, 250));
  if (lowerHint.includes("phone")) return `09${randomInt(10000000, 99999999)}`;

  return `${lowerHint || "value"}-${randomInt(1, 9999)}`;
}

function buildQueryString(parameters) {
  const queryParams = parameters.filter((item) => item?.in === "query");
  if (!queryParams.length) return "";
  const usp = new URLSearchParams();
  for (const param of queryParams) {
    const required = !!param.required;
    if (!required && Math.random() < 0.6) continue;
    const value = sampleValueFromSchema(param.schema || {}, param.name || "q");
    if (Array.isArray(value)) {
      value.forEach((v) => usp.append(param.name, String(v)));
    } else {
      usp.set(param.name, String(value));
    }
  }
  const encoded = usp.toString();
  return encoded ? `?${encoded}` : "";
}

function fillPathParams(pathTemplate, parameters) {
  const pathParams = parameters.filter((item) => item?.in === "path");
  return pathTemplate.replace(/\{([^}]+)\}/g, (_, name) => {
    const param = pathParams.find((item) => item.name === name);
    const schema = param?.schema || {};
    return encodeURIComponent(String(sampleValueFromSchema(schema, name)));
  });
}

function extractBodySchema(operation = {}) {
  const body = operation.requestBody;
  const content = body?.content || {};
  if (content["application/json"]?.schema) return content["application/json"].schema;
  const first = Object.values(content).find((item) => item?.schema);
  return first?.schema;
}

function isStreamingOperation(pathTemplate, method, operation = {}) {
  const path = String(pathTemplate || "").toLowerCase();
  if (DEFAULT_EXCLUDED_PATH_PATTERNS.some((pattern) => pattern.test(path))) return true;
  if (String(method || "").toUpperCase() !== "GET") return false;
  const content = operation?.responses?.["200"]?.content || {};
  return Boolean(content["text/event-stream"]);
}

function createSchemaResolver(doc) {
  const schemas = doc?.components?.schemas || {};

  function pointerGet(pointer) {
    const parts = String(pointer || "")
      .replace(/^#\//, "")
      .split("/")
      .filter(Boolean)
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
    let cursor = doc;
    for (const part of parts) {
      if (!cursor || typeof cursor !== "object") return undefined;
      cursor = cursor[part];
    }
    return cursor;
  }

  function resolveSchema(schema, depth = 0) {
    if (!schema || typeof schema !== "object" || depth > 8) return schema;

    if (schema.$ref && typeof schema.$ref === "string") {
      const target = schema.$ref.startsWith("#/components/schemas/")
        ? schemas[schema.$ref.split("/").pop()]
        : pointerGet(schema.$ref);
      if (!target) return schema;
      const merged = { ...target, ...schema };
      delete merged.$ref;
      return resolveSchema(merged, depth + 1);
    }

    if (Array.isArray(schema.anyOf)) {
      return { ...schema, anyOf: schema.anyOf.map((item) => resolveSchema(item, depth + 1)) };
    }
    if (Array.isArray(schema.oneOf)) {
      return { ...schema, oneOf: schema.oneOf.map((item) => resolveSchema(item, depth + 1)) };
    }
    if (Array.isArray(schema.allOf)) {
      return { ...schema, allOf: schema.allOf.map((item) => resolveSchema(item, depth + 1)) };
    }

    if (schema.properties && typeof schema.properties === "object") {
      const nextProps = {};
      for (const [key, value] of Object.entries(schema.properties)) {
        nextProps[key] = resolveSchema(value, depth + 1);
      }
      return { ...schema, properties: nextProps };
    }

    if (schema.items && typeof schema.items === "object") {
      return { ...schema, items: resolveSchema(schema.items, depth + 1) };
    }

    return schema;
  }

  return resolveSchema;
}

function makeOperationFromOpenApi(pathTemplate, method, operation, index, resolveSchema) {
  const op = operation || {};
  const methodUpper = method.toUpperCase();
  const parameters = [...(op.parameters || [])].map((param) => ({
    ...param,
    schema: resolveSchema(param.schema || {})
  }));
  const bodySchema = resolveSchema(extractBodySchema(op));
  const group = op.tags?.[0] || slugFromPath(pathTemplate).split("_")[0] || "misc";

  const methodWeight = {
    GET: 2.4,
    POST: 1.9,
    PUT: 1.5,
    PATCH: 1.3,
    DELETE: 0.9,
    HEAD: 0.5,
    OPTIONS: 0.5
  };

  return {
    id: `${methodUpper} ${pathTemplate}`,
    method: methodUpper,
    pathTemplate,
    group,
    baseWeight: methodWeight[methodUpper] || 1,
    waveOffset: (index % 23) * 0.75,
    hits: 0,
    buildRequest() {
      const basePath = fillPathParams(pathTemplate, parameters);
      const query = buildQueryString(parameters);
      const request = {
        method: methodUpper,
        path: `${basePath}${query}`
      };
      if (bodySchema && ["POST", "PUT", "PATCH"].includes(methodUpper)) {
        request.body = sampleValueFromSchema(bodySchema, `${group}_payload`);
      }
      return request;
    }
  };
}

async function loadOpenApiOperations(url, timeoutMs, verbose) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("openapi-timeout"), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`OpenAPI fetch failed with status ${response.status}`);
    }
    const doc = await response.json();
    const paths = doc?.paths || {};
    const resolveSchema = createSchemaResolver(doc);
    const operations = [];
    let skippedStreaming = 0;
    let index = 0;
    for (const [pathTemplate, methods] of Object.entries(paths)) {
      for (const method of HTTP_METHODS) {
        if (!methods || !methods[method]) continue;
        if (isStreamingOperation(pathTemplate, method, methods[method])) {
          skippedStreaming += 1;
          continue;
        }
        operations.push(makeOperationFromOpenApi(pathTemplate, method, methods[method], index, resolveSchema));
        index += 1;
      }
    }
    if (verbose) {
      process.stdout.write(`OpenAPI source: ${url}\n`);
      process.stdout.write(`Discovered operations: ${operations.length}\n`);
      process.stdout.write(`Skipped streaming/infra operations: ${skippedStreaming}\n`);
    }
    return operations;
  } finally {
    clearTimeout(timeout);
  }
}

function buildFallbackOperations() {
  return [
    {
      id: "GET /",
      method: "GET",
      pathTemplate: "/",
      group: "root",
      baseWeight: 2.3,
      waveOffset: 0,
      hits: 0,
      buildRequest: () => ({ method: "GET", path: "/" })
    },
    {
      id: "GET /docs",
      method: "GET",
      pathTemplate: "/docs",
      group: "root",
      baseWeight: 1.5,
      waveOffset: 1,
      hits: 0,
      buildRequest: () => ({ method: "GET", path: "/docs" })
    },
    {
      id: "GET /plans/{id}",
      method: "GET",
      pathTemplate: "/plans/{id}",
      group: "plans",
      baseWeight: 1.8,
      waveOffset: 2,
      hits: 0,
      buildRequest: () => ({ method: "GET", path: `/plans/${randomInt(1, 60)}` })
    },
    {
      id: "POST /services/",
      method: "POST",
      pathTemplate: "/services/",
      group: "services",
      baseWeight: 1.6,
      waveOffset: 3,
      hits: 0,
      buildRequest: () => ({
        method: "POST",
        path: "/services/",
        body: {
          name: `viz-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        }
      })
    }
  ];
}

function pickOperation(operations, tick, totalTicks, coverageQueue, style, groupBiasMap) {
  if (coverageQueue.length > 0) {
    return coverageQueue.shift();
  }

  const phase = totalTicks > 0 ? tick / totalTicks : 0;
  const groupPulseIndex = operations.length > 0 ? tick % operations.length : 0;

  let weightedTotal = 0;
  const weighted = operations.map((op, index) => {
    const wave = style.waveMin + ((Math.sin(tick / style.waveSpeed + op.waveOffset) + 1) / 2) * style.waveAmp;
    const freshnessBoost = op.hits === 0 ? style.freshnessNew : op.hits < 3 ? style.freshnessWarm : 1;
    const phaseBoost = phase < 0.35 ? freshnessBoost : phase > 0.8 && op.method !== "GET" ? style.nonGetLateBoost : 1;
    const spotlightBoost = index === groupPulseIndex ? style.spotlight : 1;
    const groupBoost = resolveGroupBias(op.group, groupBiasMap);
    const value = Math.max(0.001, op.baseWeight * wave * phaseBoost * spotlightBoost * groupBoost);
    weightedTotal += value;
    return { op, value };
  });

  let cursor = Math.random() * weightedTotal;
  for (const item of weighted) {
    cursor -= item.value;
    if (cursor <= 0) return item.op;
  }
  return operations[operations.length - 1];
}

function requestsThisTick(baseRequestsPerTick, tick, style) {
  const pulse = style.pulseBase + ((Math.sin(tick / style.pulseSpeed) + 1) / 2) * style.pulseAmp;
  const jitter = style.jitterBase + Math.random() * style.jitterSpan;
  return Math.max(1, Math.round(baseRequestsPerTick * pulse * jitter));
}

const positionalBaseUrl = positionalArgs.find((item) => /^https?:\/\//i.test(item));
const baseUrl = cleanBaseUrl(
  readArg("base-url", process.env.TRAFFIC_BASE_URL || positionalBaseUrl || "http://localhost:8000")
);
const durationSec = readNumberArg(
  "duration",
  readPositionalNumber(0, Number(process.env.TRAFFIC_DURATION_SEC || 90), 1),
  1
);
const intervalMs = readNumberArg(
  "interval-ms",
  readPositionalNumber(1, Number(process.env.TRAFFIC_INTERVAL_MS || 500), 25),
  25
);
const requestsPerTick = readNumberArg(
  "requests-per-tick",
  readPositionalNumber(2, Number(process.env.TRAFFIC_REQUESTS_PER_TICK || 2), 1),
  1
);
const timeoutMs = readNumberArg("timeout-ms", Number(process.env.TRAFFIC_TIMEOUT_MS || 4000), 100);
const openApiUrl = readArg("openapi-url", process.env.TRAFFIC_OPENAPI_URL || `${baseUrl}/openapi.json`);
const openApiTimeoutMs = readNumberArg("openapi-timeout-ms", Number(process.env.TRAFFIC_OPENAPI_TIMEOUT_MS || 3500), 200);
const noOpenApi = hasFlag("no-openapi");
const trafficStyleName = normalizeKey(readArg("style", process.env.TRAFFIC_STYLE || "aurora"));
const trafficStyle = STYLE_PROFILES[trafficStyleName] || STYLE_PROFILES.aurora;
const groupBiasRaw = readArg("group-bias", process.env.TRAFFIC_GROUP_BIAS || "");
const groupBias = parseGroupBias(groupBiasRaw);
const authToken = readArg(
  "auth-token",
  process.env.TRAFFIC_AUTH_TOKEN ||
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ6a29hYnVzd2E3ODc4OThAZ21haWwuY29tIiwidXNlcl9pZCI6NCwicGhvbmUiOiIwOTQ1NDA3Nzk0IiwiZXhwIjoxNzc3MDU1Nzk1fQ.DYGIb-TntjB-xw6ku5BoFGuqyP8r3-uZtaGs7Fsbwb0"
);
const verbose = hasFlag("verbose");

const stats = {
  attempted: 0,
  completed: 0,
  failed: 0,
  byStatusClass: new Map(),
  byStatusCode: new Map(),
  byMethod: new Map(),
  byPath: new Map(),
  byOperation: new Map(),
  byGroup: new Map()
};

let stopRequested = false;
let sigintCount = 0;
const activeControllers = new Set();
process.on("SIGINT", () => {
  sigintCount += 1;
  if (sigintCount >= 2) {
    process.stdout.write("\nForce stopping immediately.\n");
    process.exit(130);
  }
  stopRequested = true;
  process.stdout.write("\nStopping traffic generator (press Ctrl+C again to force quit)...\n");
  for (const controller of activeControllers) {
    controller.abort("sigint");
  }
});

async function sendRequest(spec, operationId, group) {
  const url = `${baseUrl}${spec.path}`;
  const headers = {
    Accept: "application/json"
  };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (spec.body !== undefined) headers["Content-Type"] = "application/json";

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("timeout"), timeoutMs);
  activeControllers.add(controller);

  stats.attempted += 1;
  addCount(stats.byMethod, spec.method);
  addCount(stats.byPath, `${spec.method} ${spec.path}`);
  addCount(stats.byOperation, operationId || `${spec.method} ${spec.path}`);
  addCount(stats.byGroup, group || "misc");

  try {
    const response = await fetch(url, {
      method: spec.method,
      headers,
      body: spec.body !== undefined ? JSON.stringify(spec.body) : undefined,
      signal: controller.signal
    });
    clearTimeout(timeout);
    stats.completed += 1;
    addCount(stats.byStatusClass, statusClass(response.status));
    addCount(stats.byStatusCode, String(response.status));
    if (verbose) {
      process.stdout.write(`${spec.method} ${spec.path} -> ${response.status}\n`);
    }
    await response.arrayBuffer();
  } catch (error) {
    clearTimeout(timeout);
    stats.failed += 1;
    addCount(stats.byStatusClass, "network_error");
    if (verbose) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`${spec.method} ${spec.path} -> ERROR (${message})\n`);
    }
  } finally {
    activeControllers.delete(controller);
  }
}

function printSummary(startMs, endMs, operations) {
  const elapsedSec = Math.max((endMs - startMs) / 1000, 0.001);
  const rps = stats.completed / elapsedSec;
  const touched = operations.filter((op) => op.hits > 0).length;
  const coveragePct = operations.length ? ((touched / operations.length) * 100).toFixed(1) : "0.0";

  process.stdout.write("\nTraffic generation complete\n");
  process.stdout.write(`Duration: ${elapsedSec.toFixed(1)}s\n`);
  process.stdout.write(`Attempted: ${stats.attempted}\n`);
  process.stdout.write(`Completed: ${stats.completed}\n`);
  process.stdout.write(`Failed: ${stats.failed}\n`);
  process.stdout.write(`Observed completed req/s: ${rps.toFixed(2)}\n`);
  process.stdout.write(`Operation coverage: ${touched}/${operations.length} (${coveragePct}%)\n`);

  process.stdout.write("\nStatus classes:\n");
  formatTop(stats.byStatusClass, 10).forEach(([key, value]) => {
    process.stdout.write(`- ${key}: ${value}\n`);
  });

  process.stdout.write("\nStatus codes:\n");
  formatTop(stats.byStatusCode, 10).forEach(([key, value]) => {
    process.stdout.write(`- ${key}: ${value}\n`);
  });

  process.stdout.write("\nTop operations:\n");
  formatTop(stats.byOperation, 14).forEach(([key, value]) => {
    process.stdout.write(`- ${key}: ${value}\n`);
  });

  process.stdout.write("\nTop groups:\n");
  formatTop(stats.byGroup, 10).forEach(([key, value]) => {
    process.stdout.write(`- ${key}: ${value}\n`);
  });

  process.stdout.write("\nTop concrete paths:\n");
  formatTop(stats.byPath, 12).forEach(([key, value]) => {
    process.stdout.write(`- ${key}: ${value}\n`);
  });
}

async function main() {
  process.stdout.write("Starting traffic generator\n");
  process.stdout.write(`Base URL: ${baseUrl}\n`);
  process.stdout.write(`Duration: ${durationSec}s\n`);
  process.stdout.write(`Interval: ${intervalMs}ms\n`);
  process.stdout.write(`Requests per tick (base): ${requestsPerTick}\n`);
  process.stdout.write(`Timeout per request: ${timeoutMs}ms\n`);
  process.stdout.write(`Style: ${trafficStyleName in STYLE_PROFILES ? trafficStyleName : "aurora"}\n`);
  if (groupBias.size > 0) {
    const view = [...groupBias.entries()].map(([key, value]) => `${key}:${value}`).join(", ");
    process.stdout.write(`Group bias: ${view}\n`);
  }
  if (!noOpenApi) {
    process.stdout.write(`OpenAPI URL: ${openApiUrl}\n`);
  } else {
    process.stdout.write("OpenAPI URL: disabled (--no-openapi)\n");
  }
  if (authToken) {
    process.stdout.write("Auth token: provided\n");
  }
  if (verbose) {
    process.stdout.write("Verbose logging: enabled\n");
  }

  let operations = [];
  if (!noOpenApi) {
    try {
      operations = await loadOpenApiOperations(openApiUrl, openApiTimeoutMs, verbose);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`OpenAPI discovery failed: ${message}\n`);
    }
  }

  if (operations.length === 0) {
    operations = buildFallbackOperations();
    process.stdout.write("Using fallback endpoint palette\n");
  }

  const coverageQueue = [...operations].sort((a, b) => (b.baseWeight - a.baseWeight) || a.id.localeCompare(b.id));

  process.stdout.write(`Operation palette size: ${operations.length}\n`);

  const startedAt = Date.now();
  const endAt = startedAt + durationSec * 1000;
  const totalTicks = Math.max(1, Math.ceil((durationSec * 1000) / intervalMs));

  let tick = 0;
  while (Date.now() < endAt && !stopRequested) {
    const tickRequests = requestsThisTick(requestsPerTick, tick, trafficStyle);
    const batch = [];
    for (let i = 0; i < tickRequests; i += 1) {
      const op = pickOperation(operations, tick, totalTicks, coverageQueue, trafficStyle, groupBias);
      op.hits += 1;
      batch.push({ spec: op.buildRequest(), operationId: op.id, group: op.group });
    }

    await Promise.allSettled(batch.map((item) => sendRequest(item.spec, item.operationId, item.group)));

    tick += 1;
    if (Date.now() < endAt && !stopRequested) {
      const breath = trafficStyle.breathBase + Math.sin(tick / trafficStyle.breathSpeed) * trafficStyle.breathAmp;
      const delay = clamp(Math.round(intervalMs * breath), 20, intervalMs * 2);
      await sleep(delay);
    }
  }

  printSummary(startedAt, Date.now(), operations);
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  process.stderr.write(`Traffic generator failed: ${message}\n`);
  process.exitCode = 1;
});

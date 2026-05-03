const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "trace"]);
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

function normalizePath(path) {
  if (!path) return "/";
  const noQuery = String(path).split("?")[0];
  let next = noQuery.startsWith("/") ? noQuery : `/${noQuery}`;
  next = next.replace(/\/+/g, "/");
  if (next.length > 1 && next.endsWith("/")) next = next.slice(0, -1);
  return next;
}

function inferGroupFromPath(path) {
  const segments = normalizePath(path).split("/").filter(Boolean);
  const segment = segments.find((part, index) => {
    const lower = String(part || "").toLowerCase();
    const dynamicParam = part.startsWith("{") && part.endsWith("}");
    if (ROUTE_GROUP_IGNORED_SEGMENTS.has(lower)) return false;
    if (VERSION_SEGMENT_PATTERN.test(part)) return false;
    if (dynamicParam && index < segments.length - 1) return false;
    return true;
  });
  const fallback = segment || segments[0];
  return fallback ? `/${fallback}` : "/root";
}

function templateToRegex(pathTemplate) {
  const normalized = normalizePath(pathTemplate);
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dynamic = escaped.replace(/\\\{[^}]+\\\}/g, "[^/]+");
  return new RegExp(`^${dynamic}/?$`);
}

export function buildOpenApiIndex(spec) {
  if (!spec || typeof spec !== "object" || !spec.paths || typeof spec.paths !== "object") {
    throw new Error("Invalid OpenAPI document: missing `paths`.");
  }

  const operations = [];
  const exactByKey = new Map();
  const byMethod = new Map();

  Object.entries(spec.paths).forEach(([pathTemplate, pathItem]) => {
    if (!pathItem || typeof pathItem !== "object") return;

    Object.entries(pathItem).forEach(([methodRaw, operation]) => {
      const lowerMethod = String(methodRaw).toLowerCase();
      if (!HTTP_METHODS.has(lowerMethod)) return;

      const method = lowerMethod.toUpperCase();
      const normalizedPath = normalizePath(pathTemplate);
      const tags = Array.isArray(operation?.tags) ? operation.tags : [];
      const group = tags[0] || inferGroupFromPath(normalizedPath);
      const op = {
        key: `${method} ${normalizedPath}`,
        method,
        path: normalizedPath,
        regex: templateToRegex(normalizedPath),
        group,
        summary: operation?.summary || operation?.operationId || `${method} ${normalizedPath}`,
        operationId: operation?.operationId || null,
        tags
      };

      operations.push(op);
      exactByKey.set(op.key, op);
      if (!byMethod.has(method)) byMethod.set(method, []);
      byMethod.get(method).push(op);
    });
  });

  operations.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  byMethod.forEach((list) => list.sort((a, b) => a.path.localeCompare(b.path)));

  return {
    raw: spec,
    title: spec?.info?.title || "OpenAPI",
    version: spec?.info?.version || "",
    operations,
    exactByKey,
    byMethod
  };
}

export function matchOpenApiOperation(index, path, method) {
  if (!index) return null;
  const normalizedPath = normalizePath(path);
  const normalizedMethod = String(method || "").toUpperCase();
  const exact = index.exactByKey.get(`${normalizedMethod} ${normalizedPath}`);
  if (exact) return exact;

  const methodCandidates = index.byMethod.get(normalizedMethod) || [];
  return methodCandidates.find((op) => op.regex.test(normalizedPath)) || null;
}

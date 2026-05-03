import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const proxyPath = env.VITE_GRAFANA_PROXY_PATH || "/grafana-proxy";
  const grafanaTarget = (env.GRAFANA_URL || env.VITE_GRAFANA_URL || "http://localhost:3000").replace(
    /\/$/,
    ""
  );
  const grafanaToken = env.GRAFANA_TOKEN || env.VITE_GRAFANA_TOKEN || "";
  const backendTarget = (env.BACKEND_URL || env.VITE_BACKEND_URL || "http://localhost:8000").replace(
    /\/$/,
    ""
  );
  const eventsUrl = env.VITE_EVENTS_URL || "";
  const eventsProxyPath = eventsUrl.startsWith("/") ? eventsUrl : null;
  const openApiUrl = env.VITE_OPENAPI_URL || "";
  const openApiProxyPath = openApiUrl.startsWith("/") ? openApiUrl : null;

  const proxy = {
    [proxyPath]: {
      target: grafanaTarget,
      changeOrigin: true,
      rewrite: (path) => path.replace(new RegExp(`^${proxyPath}`), ""),
      headers: grafanaToken
        ? {
            Authorization: `Bearer ${grafanaToken}`
          }
        : undefined
    }
  };

  if (eventsProxyPath) {
    proxy[eventsProxyPath] = {
      target: backendTarget,
      changeOrigin: true
    };
  }

  if (openApiProxyPath) {
    proxy[openApiProxyPath] = {
      target: backendTarget,
      changeOrigin: true
    };
  }

  return {
    plugins: [react()],
    server: {
      proxy
    }
  };
});

import { defineConfig, loadEnv, type Plugin } from "vite";
import { readFileSync } from "node:fs";

const headers = Object.fromEntries((JSON.parse(readFileSync("vercel.json", "utf8")).headers[0].headers as { key: string; value: string }[]).map((h) => [h.key, h.value]));

// Local dev runs the same proxy code as Vercel, so the allowlist behaves the same.
const localApi = (): Plugin => ({
  name: "local-api",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const m = /^\/rpc(?:\/([^?]*))?(?:\?(.*))?$/.exec(req.url ?? "");
      if (!m) return next();
      req.url = `/api/rpc?p=${encodeURIComponent(m[1] ?? "")}${m[2] ? "&" + m[2] : ""}`;
      (await server.ssrLoadModule("/api/rpc.js")).default(req, res);
    });
  },
});

export default defineConfig(({ mode }) => {
  for (const [k, v] of Object.entries(loadEnv(mode, process.cwd(), ""))) process.env[k] ??= v;
  return {
    plugins: [localApi()],
    define: { global: "globalThis" },
    build: { target: "es2022" },
    esbuild: { target: "es2022" },
    optimizeDeps: { esbuildOptions: { target: "es2022" } },
    preview: { headers },
  };
});

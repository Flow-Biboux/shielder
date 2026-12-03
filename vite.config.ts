import { defineConfig, loadEnv } from "vite";
// Dev server: /rpc runs the same handler as Vercel (api/rpc.js), so the Helius key stays server-side
// and the method allowlist is exercised locally too. Put HELIUS_API_KEY=... in .env (gitignored).
// @ts-ignore plain JS handler shared with Vercel
import handler from "./api/rpc.js";
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  if (!process.env.HELIUS_API_KEY && env.HELIUS_API_KEY) process.env.HELIUS_API_KEY = env.HELIUS_API_KEY;
  return {
    define: { global: "globalThis" },
    build: { target: "es2022" },
    esbuild: { target: "es2022" },
    optimizeDeps: { esbuildOptions: { target: "es2022" } },
    plugins: [{
      name: "rpc-proxy",
      configureServer(server) { server.middlewares.use("/rpc", mw); },
      configurePreviewServer(server) { server.middlewares.use("/rpc", mw); },
    }],
  };
});
function mw(req: any, res: any) {
          const u = new URL(req.url, "http://x");
          req.url = "/api/rpc?p=" + encodeURIComponent(u.pathname.replace(/^\//, "")) + (u.search ? "&" + u.search.slice(1) : "");
          res.status = (c: number) => { res.statusCode = c; return res; };
          res.json = (o: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
          res.send = (b: any) => res.end(b);
          handler(req, res);
}

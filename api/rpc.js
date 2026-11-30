// Same-origin proxy. Adds the Helius key server-side so it never reaches the browser.
import { SHIELDED_POOL_PROGRAM_ID, USER_REGISTRY_PROGRAM_ID } from "@heliuslabs/spr/interface";
import { refusal, route } from "../lib/proxy-policy.js";

const MAX_BODY = 1_000_000;
const hits = new Map(); // best effort only: per server instance
function limited(ip) {
  const now = Date.now(), h = hits.get(ip);
  if (!h || now - h.t > 60_000) { if (hits.size > 5000) hits.clear(); hits.set(ip, { t: now, n: 1 }); return false; }
  return ++h.n > 300;
}
function reply(res, status, error) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ error }));
}

export default async function handler(req, res) {
  const key = process.env.HELIUS_API_KEY;
  if (!key) return reply(res, 500, "HELIUS_API_KEY is not set");
  // Stops other websites from using the proxy in a visitor's browser. A script can fake this header.
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return reply(res, 403, "wrong origin"); } catch { return reply(res, 403, "wrong origin"); } }
  if (limited(String(req.headers["x-forwarded-for"] ?? req.socket?.remoteAddress ?? "?").split(",")[0])) return reply(res, 429, "too many requests");

  const u = new URL(req.url, "http://x");
  const { network, path, open } = route((u.searchParams.get("p") ?? "").replace(/^\/+|\/+$/g, ""), process.env);
  u.searchParams.delete("p");
  if (!open) return reply(res, 403, "mainnet is off: set VITE_ALLOWLIST to the tester wallets");
  let body = Buffer.alloc(0); // raw bytes: prover requests are encrypted binary
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) return reply(res, 413, "body too large"); chunks.push(c); }
    body = Buffer.concat(chunks);
  }
  const why = refusal(path, req.method, path === "" ? body.toString("utf8") : "", [String(SHIELDED_POOL_PROGRAM_ID), String(USER_REGISTRY_PROGRAM_ID)]);
  if (why) return reply(res, 403, why);

  const target = new URL(`https://${network}.helius-rpc.com/${path}`);
  u.searchParams.forEach((v, k) => target.searchParams.set(k, v));
  target.searchParams.set("api-key", key);
  const headers = {};
  for (const name of ["content-type", "accept"]) if (req.headers[name]) headers[name] = req.headers[name];
  for (const [k, v] of Object.entries(req.headers)) if (k === "spr-tee" || k.startsWith("spr-tee-")) headers[k] = v;
  try {
    const r = await fetch(target, { method: req.method, headers, ...(body.length ? { body } : {}) });
    const buf = Buffer.from(await r.arrayBuffer());
    res.statusCode = r.status;
    r.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "content-length", "connection", "set-cookie"].includes(k)) res.setHeader(k, v); });
    res.setHeader("cache-control", "no-store");
    res.end(buf);
  } catch { reply(res, 502, "upstream RPC unreachable"); }
}

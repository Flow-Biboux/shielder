// Same-origin Helius proxy. The Helius key (env HELIUS_API_KEY) is added here, server-side, and never
// reaches the browser. Devnet only in this build. Only the RPC methods and indexer/prover paths the
// app uses are forwarded, so the endpoint cannot be used as a general Helius relay.
// The browser sends public data only: signed transactions, public keys, view tags, proof requests
// that the SDK encrypts to the attested Helius prover. Wallet keys and the derivation seed never leave the tab.
export const config = { api: { bodyParser: false } };
const UPSTREAM = "https://devnet.helius-rpc.com";
const METHODS = new Set(["getAccountInfo", "getMultipleAccounts", "getBalance", "getLatestBlockhash", "getSignatureStatuses",
  "sendTransaction", "simulateTransaction", "getSlot", "getTokenAccountsByOwner", "getMinimumBalanceForRentExemption",
  "getEncryptedUtxosByTags", "getShieldedTransactionsByNullifiers", "getShieldedTransactionsByTags"]);
// getProgramAccounts only for the SDK's SPL asset-registry scan (pool program, 48-byte accounts).
const POOL = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
const allowed = (m) => METHODS.has(m?.method) || (m?.method === "getProgramAccounts" && m.params?.[0] === POOL
  && (m.params?.[1]?.filters ?? []).some((f) => String(f?.dataSize) === "48"));
const PATH_OK = (p) => p === "/" || /^\/v1\/spr(\/[A-Za-z0-9_\/-]*)?$/.test(p);
const FWD = new Set(["content-type", "accept", "x-sync", "x-async"]);
const FWD_PREFIX = "spr-tee"; // HPKE envelope headers to the attested prover (ciphertext only)
const MAX = 2 * 1024 * 1024;
export default async function handler(req, res) {
  const key = process.env.HELIUS_API_KEY;
  if (!key) { res.status(500).json({ error: "HELIUS_API_KEY is not set on this Vercel project" }); return; }
  const u = new URL(req.url, "http://x");
  const path = "/" + (u.searchParams.get("p") || "").replace(/^\/+/, "");
  if (!PATH_OK(path)) { res.status(403).json({ error: "path not allowed: " + path }); return; }
  let body;
  if (req.method === "POST") {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > MAX) { res.status(413).json({ error: "body too large" }); return; } chunks.push(c); }
    body = Buffer.concat(chunks);
    if (path === "/" || !path.startsWith("/v1/spr/prove") && !path.startsWith("/v1/spr/attestation")) {
      let msgs; try { msgs = [JSON.parse(body.toString("utf8"))].flat(); } catch { res.status(400).json({ error: "bad json" }); return; }
      const bad = msgs.find((m) => !allowed(m));
      if (bad) { res.status(403).json({ error: "method not allowed: " + String(bad?.method) }); return; }
    }
  } else if (req.method !== "GET") { res.status(405).end(); return; }
  const target = new URL(UPSTREAM + path);
  u.searchParams.forEach((v, k) => { if (k !== "p" && k !== "api-key") target.searchParams.set(k, v); });
  target.searchParams.set("api-key", key);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if ((FWD.has(k) || k.startsWith(FWD_PREFIX)) && typeof v === "string") headers[k] = v;
  try {
    const r = await fetch(target, { method: req.method, headers, body });
    const buf = Buffer.from(await r.arrayBuffer());
    res.status(r.status);
    r.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "content-length", "connection", "set-cookie"].includes(k)) res.setHeader(k, v); });
    res.setHeader("cache-control", "no-store");
    res.send(buf);
  } catch (e) { res.status(502).json({ error: "upstream unreachable" }); }
}

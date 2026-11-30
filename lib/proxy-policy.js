// What the RPC proxy is willing to forward with our Helius key.
const METHODS = new Set([
  "getAccountInfo", "getMultipleAccounts", "getBalance", "getLatestBlockhash", "isBlockhashValid", "getSlot",
  "getBlockHeight", "getEpochInfo", "getGenesisHash", "getSignatureStatuses", "getSignaturesForAddress", "getTransaction",
  "getTokenAccountsByOwner", "getTokenSupply", "getMinimumBalanceForRentExemption", "getFeeForMessage",
  "simulateTransaction", "sendTransaction", "getProgramAccounts",
]);

/** "mainnet/v1/spr" -> mainnet + "v1/spr". Mainnet is refused unless the deployment opted in (allowlist or mainnet default). */
export function route(path, env) {
  const fallback = env.VITE_NETWORK === "mainnet" ? "mainnet" : "devnet";
  const m = /^(devnet|mainnet)(?:\/(.*))?$/.exec(path);
  const network = m ? m[1] : fallback;
  const open = network === "devnet" || fallback === "mainnet" || Boolean(env.VITE_ALLOWLIST?.trim());
  return { network, path: m ? m[2] ?? "" : path, open };
}

/** Returns null when allowed, otherwise the reason. `programs` limits getProgramAccounts (it is expensive). */
export function refusal(path, httpMethod, body, programs) {
  if (path.includes("..") || path.includes("\\") || path.includes("%")) return "bad path";
  if (path === "v1/spr" || path.startsWith("v1/spr/")) return httpMethod === "GET" || httpMethod === "POST" ? null : "bad HTTP method";
  if (path !== "") return "path not allowed";
  if (httpMethod !== "POST") return "bad HTTP method";
  let msg;
  try { msg = JSON.parse(body); } catch { return "body is not JSON"; }
  const calls = Array.isArray(msg) ? msg : [msg];
  if (calls.length === 0 || calls.length > 10) return "bad batch size";
  for (const c of calls) {
    if (!c || !METHODS.has(c.method)) return `RPC method not allowed: ${String(c?.method).slice(0, 40)}`;
    if (c.method === "getProgramAccounts" && !programs.includes(c.params?.[0])) return "getProgramAccounts not allowed for this program";
  }
  return null;
}

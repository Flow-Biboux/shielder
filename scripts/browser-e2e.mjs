// Real-browser test of the built page (npm run build, then `npx vite preview --port 4173` with HELIUS_API_KEY in the env).
// A test wallet is registered through Wallet Standard; it signs in Node via exposeFunction,
// so the devnet test secret (env DEVNET_TEST_SECRET) never enters the page. Devnet only.
// Flow: connect -> derivation signature -> balances -> shield (simulate, sign, land) -> transfer
// (simulate with real proof, sign, land) -> unshield (simulate, sign, land) -> negative checks.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // preinstalled globally
import { createKeyPairSignerFromPrivateKeyBytes, getBase58Encoder, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction } from "@solana/kit";
import { createPrivateKey, sign as edSign } from "node:crypto";
import { ed25519DerivationMessage } from "@heliuslabs/spr/keypair";

const URL_ = process.argv[2] || "http://localhost:4173/";
const secret = getBase58Encoder().encode(process.env.DEVNET_TEST_SECRET);
const seed = new Uint8Array(secret.slice(0, 32)), pub = new Uint8Array(secret.slice(32, 64));
const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
const pk = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: Buffer.from(seed).toString("base64url"), x: Buffer.from(pub).toString("base64url") }, format: "jwk" });
const results = []; const check = (n, ok, info = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n} ${info}`); };

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = []; page.on("response", async (r) => { if (r.status() >= 400) console.log("HTTP", r.status(), r.url().replace(/api-key=[^&]+/, "api-key=KEY").slice(0, 120), (await r.text().catch(() => "")).slice(0, 160)); }); page.on("pageerror", (e) => errors.push(String(e))); page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.exposeFunction("__signMsg", (b64) => Buffer.from(edSign(null, Buffer.from(b64, "base64"), pk)).toString("base64"));
// solana:signOffchainMessage, as Solflare/Jupiter expose it: returns the bytes it built (the SDK v0 message here) and the signature
await page.exposeFunction("__signOff", (text) => {
  if (text !== "TSPP/derive/v1") throw new Error("unexpected text");
  const m = ed25519DerivationMessage(pub);
  return [Buffer.from(m).toString("base64"), Buffer.from(edSign(null, Buffer.from(m), pk)).toString("base64")];
});
await page.exposeFunction("__signTx", async (b64) => {
  const tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
  return Buffer.from(getTransactionEncoder().encode(await partiallySignTransaction([signer.keyPair], tx))).toString("base64");
});
await page.addInitScript(({ address, pubArr }) => {
  const b = (u) => btoa(String.fromCharCode(...u)), u = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const account = { address, publicKey: new Uint8Array(pubArr), chains: ["solana:devnet"], features: [] };
  const wallet = { version: "1.0.0", name: "TestWallet", icon: "data:image/svg+xml;base64,PHN2Zy8+", chains: ["solana:devnet"], accounts: [account], features: {
    "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
    "solana:signMessage": { version: "1.0.0", signMessage: async ({ message }) => [{ signedMessage: message, signature: u(await window.__signMsg(b(message))) }] },
    "solana:signOffchainMessage": { version: "1.0.0", supportedMessageVersions: [1], signOffchainMessage: async ({ message }) => { const [m, g] = await window.__signOff(message); return [{ signedOffchainMessage: u(m), signature: u(g) }]; } },
    "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async ({ transaction }) => [{ signedTransaction: u(await window.__signTx(b(transaction))) }] },
  } };
  const reg = (api) => api.register(wallet);
  window.addEventListener("wallet-standard:app-ready", (e) => reg(e.detail));
  setTimeout(() => window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg })), 0);
}, { address: signer.address, pubArr: [...pub] });

const out = () => page.locator("#out").innerText();
const shielded = async () => { const t = await page.locator("#hold").innerText(); const m = t.match(/SOL\s+([\d.]+)/); return m ? Number(m[1]) : 0; };
const settle = () => page.waitForFunction(() => /Landed|bad/.test(document.querySelector("#out")?.innerHTML ?? ""), null, { timeout: 120000 });
async function act(kind, amt, to = "") {
  await page.selectOption("#act", kind); await page.fill("#amt", amt); if (kind !== "shield") await page.fill("#to", to);
  await page.evaluate(() => { document.querySelector("#out").innerHTML = ""; });
  await page.click("#sim");
  await page.waitForFunction(() => /PASSED|FAILED|Not simulated/.test(document.querySelector("#out")?.textContent ?? ""), null, { timeout: 120000 });
  return out();
}
try {
  await page.goto(URL_);
  await page.click("button[data-w]", { timeout: 15000 });
  await page.waitForSelector("#hold", { timeout: 30000 });
  await page.waitForFunction(() => !/syncing/.test(document.querySelector("#hold")?.textContent ?? "syncing"), null, { timeout: 90000 });
  check("connect opens the Shielder key by default", (await page.locator("#src").inputValue()) === "shielder");
  const k0 = await shielded();
  let k = await act("shield", "0.01");
  check("Shielder key: shield simulation passes", /PASSED/.test(k), k.split("\n")[0]);
  await page.click("#send"); await settle();
  const k1 = await shielded();
  check("Shielder key: shield landed", /Landed/.test(await out()) && Math.abs(k1 - k0 - 0.01) < 1e-9, `${k0} -> ${k1}`);
  k = await act("unshield", "0.005");
  check("Shielder key: unshield simulation passes (ring key co-signs)", /PASSED/.test(k), k.split("\n")[0]);
  await page.click("#send"); await settle();
  const k2 = await shielded();
  check("Shielder key: unshield landed", /Landed/.test(await out()) && Math.abs(k1 - k2 - 0.005) < 1e-6, `${k1} -> ${k2} ${(await out()).slice(0, 100)}`);
  // switch to the Privacy Rings standard key
  await page.selectOption("#src", "tspp");
  await page.waitForFunction(() => document.querySelector("#src")?.value === "tspp" && !/syncing/.test(document.querySelector("#hold")?.textContent ?? "syncing"), null, { timeout: 90000 });
  const s0 = await shielded();
  check("connect + derivation signature + balances shown", s0 > 0, `shielded SOL ${s0}`);
  const rows = await page.locator("#hold > table > tbody > tr").count();
  check("SPL token rows listed next to SOL (test mints from e2e-spl)", rows >= 3, `${rows - 1} asset rows`);
  check("registered wallet shown as registered", /Registered:/.test(await page.locator("#reg").innerText()));
  check("send disabled before simulation", await page.locator("#send").isDisabled());

  let t = await act("shield", "0.01");
  check("shield simulation passes", /PASSED/.test(t), t.split("\n")[0]);
  check("recipient field hidden for shield", await page.locator("#to-wrap").isHidden());
  check("send enabled after passing simulation", !(await page.locator("#send").isDisabled()));
  await page.fill("#amt", "0.011");
  check("editing the form disables send", await page.locator("#send").isDisabled());
  await act("shield", "0.01");
  await page.click("#send"); await settle();
  const s1 = await shielded();
  check("shield landed, balance updated", /Landed/.test(await out()) && Math.abs(s1 - s0 - 0.01) < 1e-9, `${s0} -> ${s1}`);

  t = await act("transfer", "0.003", signer.address);
  check("transfer simulation passes (registered Solana address, real proof)", /PASSED/.test(t), t.split("\n")[0]);
  await page.click("#send"); await settle();
  check("transfer landed", /Landed/.test(await out()), (await out()).slice(0, 120));

  await page.click("#refresh"); await page.waitForTimeout(5000);
  const s2 = await shielded();
  t = await act("unshield", "0.004");
  check("unshield simulation passes", /PASSED/.test(t), t.split("\n")[0]);
  await page.click("#send"); await settle();
  const s3 = await shielded();
  check("unshield landed, balance updated", /Landed/.test(await out()) && Math.abs(s2 - s3 - 0.004) < 1e-6, `${s2} -> ${s3}`);

  t = await act("unshield", "999");
  check("unshield above balance refused, nothing sent", /Not enough shielded/.test(t) && (await page.locator("#send").isDisabled()));
  t = await act("shield", "9999");
  check("shield above public balance fails simulation, send stays disabled", /FAILED/.test(t) && !/serialize/.test(t) && (await page.locator("#send").isDisabled()));
  await page.screenshot({ path: process.env.SHOT || "shielder.png", fullPage: true });
} catch (e) { check("browser flow", false, String(e).slice(0, 400)); await page.screenshot({ path: process.env.SHOT || "shielder.png", fullPage: true }).catch(() => {}); }
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | ").slice(0, 400));
await browser.close();
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);

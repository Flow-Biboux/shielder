// Headless devnet end-to-end test of src/core.ts (the same code the page runs).
// Wallet = the fixed devnet test key from env DEVNET_TEST_SECRET (never printed). Devnet only.
// The derivation signature is made exactly as a wallet would: Ed25519 over the canonical message bytes.
// Each step: build -> simulate UNSIGNED (must pass) -> sign -> send -> resync -> check balances.
import { createKeyPairSignerFromPrivateKeyBytes, getBase58Encoder, signTransaction, type Transaction } from "@solana/kit";
import { SigningKey, ShieldedKeypair } from "@heliuslabs/spr";
import { createPrivateKey, sign as edSign, randomBytes } from "node:crypto";
import * as C from "../src/core";

const key = process.env.HELIUS_API_KEY, secretB58 = process.env.DEVNET_TEST_SECRET;
if (!key || !secretB58) throw new Error("need HELIUS_API_KEY and DEVNET_TEST_SECRET");
const scrub = (s: unknown) => String(s).split(key).join("KEY");
const j = (o: unknown) => scrub(JSON.stringify(o, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

// record every RPC method / path the app uses (feeds the proxy allowlist)
const seen = new Set<string>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const u = new URL(typeof input === "string" ? input : input.url ?? String(input));
  try { const b = JSON.parse(String(init?.body ?? "")); for (const m of [b].flat()) seen.add(`${u.pathname} ${m.method}`); } catch { seen.add(`${u.pathname} (non-json)`); }
  return realFetch(input, init);
}) as any;

const secret = getBase58Encoder().encode(secretB58);
const seed32 = new Uint8Array(secret.slice(0, 32)), pub32 = new Uint8Array(secret.slice(32, 64));
const payer = await createKeyPairSignerFromPrivateKeyBytes(seed32);
const client: any = await C.makeClient(`https://devnet.helius-rpc.com/?api-key=${key}`);

// "wallet.signMessage(derivationMessage)"
const msg = C.derivationMessage(payer.address);
const pk = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: Buffer.from(seed32).toString("base64url"), x: Buffer.from(pub32).toString("base64url") }, format: "jwk" });
const seed = new Uint8Array(edSign(null, Buffer.from(msg), pk));
const sdkSeed = SigningKey.fromEd25519Bytes(seed32 as any).derivationSeed();
const results: { step: string; pass: boolean; info?: unknown }[] = [];
const check = (step: string, pass: boolean, info?: unknown) => { results.push({ step, pass, info }); console.log(`${pass ? "PASS" : "FAIL"} ${step} ${info !== undefined ? j(info) : ""}`); };
check("wallet-style signature == SDK canonical derivation seed", Buffer.from(seed).equals(Buffer.from(sdkSeed)));

let bad = false;
try { C.openWallet(client, payer.address, new Uint8Array(randomBytes(64))); } catch { bad = true; }
check("a wrong signature is rejected before any key is derived", bad);

const c = C.openWallet(client, payer.address, seed);
const signSend = async (tx: Transaction) => C.sendSigned(c, (await signTransaction([payer.keyPair], tx)) as any);
const pub = async () => (await client.solanaRpc.getBalance(payer.address).send()).value as bigint;
await C.sync(c);
const sh = () => C.shieldedOf(c, C.SOL);
console.log("start", j({ owner: payer.address, public: C.fmt(await pub(), 9), shielded: C.fmt(sh(), 9), holdings: (await C.holdings(c)).map((h) => ({ mint: h.mint, amount: C.fmt(h.amount, h.decimals), notes: h.notes.filter((n) => !n.spent).length, ring: h.ring })) }));

async function step(name: string, build: () => Promise<C.Built>, expect: (before: bigint, after: bigint) => boolean) {
  try {
    const b = await build();
    const s = await C.simulate(c, b.tx);
    check(`${name}: simulate unsigned`, s.ok, { cu: s.cu, err: s.err, pubBefore: C.fmt(s.pubBefore, 9), pubAfter: s.pubAfter != null ? C.fmt(s.pubAfter, 9) : null });
    if (!s.ok) return;
    const before = sh();
    const sig = await signSend(b.tx);
    const after = sh();
    check(`${name}: landed, shielded ${C.fmt(before, 9)} -> ${C.fmt(after, 9)} (predicted ${C.fmt(b.shAfter, 9)})`, expect(before, after) && after === b.shAfter, { sig });
  } catch (e: any) { check(`${name}`, false, scrub(e?.message ?? e)); }
}

await step("shield 0.02 SOL", () => C.buildShield(c, C.SOL, 20_000_000n), (a, b) => b - a === 20_000_000n);
await step("shield 0.01 SOL", () => C.buildShield(c, C.SOL, 10_000_000n), (a, b) => b - a === 10_000_000n);
// register (one-time, devnet rent): lets others pay this wallet by its Solana address. Simulated before sending.
try {
  const r = await C.buildRegister(c);
  if (!r) check("register: already registered", true);
  else {
    const s = await C.simulate(c, r.tx);
    check("register: simulate unsigned", s.ok, { cu: s.cu, err: s.err });
    if (s.ok) check("register: landed", !!(await signSend(r.tx)));
  }
} catch (e: any) { check("register", false, scrub(e.message)); }
const other = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(new Uint8Array(randomBytes(32)) as any));
const otherHex = C.toHex((other.shieldedAddress() as any).toBytes());
await step("private transfer 0.005 SOL to a shielded address (hex)", () => C.buildTransfer(c, C.SOL, 5_000_000n, otherHex), (a, b) => a - b === 5_000_000n);
await step("unshield 0.005 SOL to own wallet", () => C.buildUnshield(c, C.SOL, 5_000_000n), (a, b) => a - b === 5_000_000n);

// negative cases: nothing must be sent
let threw = "";
try { await C.buildUnshield(c, C.SOL, sh() + 1n); } catch (e: any) { threw = e.message; }
check("unshield above shielded balance is refused before building", /Not enough shielded/.test(threw), threw);
try {
  const big = await C.buildShield(c, C.SOL, (await pub()) + 1_000_000_000n);
  const s = await C.simulate(c, big.tx);
  check("shield above public balance fails in simulation", !s.ok, { err: s.err });
} catch (e: any) { check("shield above public balance refused at build", true, scrub(e.message)); }
threw = "";
try { await C.buildTransfer(c, C.SOL, 1n, (await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(randomBytes(32)))).address); } catch (e: any) { threw = e.message; }
check("transfer to an unregistered Solana address is refused", /not registered/.test(threw), threw);
console.log("rpc methods used:", [...seen].sort().join(" | "));
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

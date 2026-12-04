// Local recovery: find and unshield Privacy Rings balances WITHOUT a browser wallet, on your own machine.
// It needs the account's keypair (Solana CLI JSON file). The keypair is read here and never sent anywhere:
// only signed transactions go to the RPC, like any wallet. Never paste a seed phrase or key into a website.
//
//   HELIUS_API_KEY=... npx tsx scripts/recover.ts --keypair ~/my-account.json [--source tspp] [--cluster devnet]
//   ... add --unshield-all to move every shielded balance back to the account's own public address.
//
// --source: an id from src/derivations.ts (tspp = Privacy Rings standard, e.g. Solflare Private Mode / Jupiter;
//           shielder; ptxsim). Default tspp. --cluster devnet (default) or mainnet (explicit, real funds).
// From a seed phrase (Solflare accounts use path m/44'/501'/0'/0'):
//   solana-keygen recover 'prompt://?key=0/0' -o ~/my-account.json     (then delete the file when done)
import { createKeyPairSignerFromPrivateKeyBytes, getBase58Encoder, partiallySignTransaction, type Transaction } from "@solana/kit";
import { createPrivateKey, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import * as C from "../src/core";
import * as D from "../src/derivations";

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const flag = (k: string) => args.includes(k);
const cluster = (opt("--cluster") ?? "devnet") as "devnet" | "mainnet";
const source = opt("--source") ?? "tspp";
const key = process.env.HELIUS_API_KEY;
if (!key) throw new Error("set HELIUS_API_KEY");
if (!["devnet", "mainnet"].includes(cluster)) throw new Error("--cluster devnet|mainnet");
const d = D.DERIVATIONS.find((x) => x.id === source);
if (!d) throw new Error(`--source must be one of: ${D.DERIVATIONS.map((x) => x.id).join(", ")}`);
if (d.devnetOnly && cluster !== "devnet") throw new Error(`${d.id} exists on devnet only`);
if (d.id === "shielder" && cluster !== "devnet") throw new Error("the Shielder text in this build is the devnet one");

// keypair: --keypair <Solana CLI JSON file>, or --keypair-env <VAR holding a base58 secret> (tests)
let secret: Uint8Array;
if (opt("--keypair")) secret = Uint8Array.from(JSON.parse(readFileSync(opt("--keypair")!, "utf8")));
else if (opt("--keypair-env")) secret = new Uint8Array(getBase58Encoder().encode(process.env[opt("--keypair-env")!] ?? ""));
else throw new Error("--keypair <file.json> required");
if (secret.length !== 64) throw new Error("expected a 64-byte Solana keypair");
const seed32 = secret.slice(0, 32), pub32 = secret.slice(32, 64);
const payer = await createKeyPairSignerFromPrivateKeyBytes(seed32);
const pk = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: Buffer.from(seed32).toString("base64url"), x: Buffer.from(pub32).toString("base64url") }, format: "jwk" });
const edsign = (m: Uint8Array) => new Uint8Array(edSign(null, Buffer.from(m), pk));
const scrub = (s: unknown) => String(s).split(key).join("KEY");

const client: any = await C.makeClient(`https://${cluster}.helius-rpc.com/?api-key=${key}`, {}, cluster);
const c = d.how === "tspp"
  ? C.openWallet(client, payer.address, edsign(C.derivationMessage(payer.address)))
  : await C.openTextKey(client, payer.address, edsign(new TextEncoder().encode(d.text!)), d.id);
console.log(`account ${payer.address}  source: ${d.label}  cluster: ${cluster}`);
await C.sync(c);
const pub = (await client.solanaRpc.getBalance(c.owner).send()).value as bigint;
const hold = (await C.holdings(c)).filter((h) => !h.ring || h.amount > 0n);
console.log(`public SOL ${C.fmt(pub, 9)}`);
if (!hold.length) console.log("no shielded balance under this key");
for (const h of hold) {
  const live = h.notes.filter((n) => !n.spent);
  console.log(`  ${h.mint === C.SOL ? "SOL" : h.mint}  shielded ${C.fmt(h.amount, h.decimals)}  (${live.length} unspent notes${h.ring ? `, ring-bound ${h.ring}: not spendable here` : ""})`);
}
if (!flag("--unshield-all")) process.exit(0);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const confirm = async (q: string) => (flag("--yes") && cluster === "devnet") || (await rl.question(`${q} Type yes to sign and send: `)).trim() === "yes";
for (const h of hold.filter((x) => !x.ring)) {
  // whole balance first; if the SDK cannot cover it in one transaction, fall back to the largest note, and repeat
  for (let guard = 0; guard < 50 && C.shieldedOf(c, h.mint) > 0n; guard++) {
    const left = C.shieldedOf(c, h.mint);
    let b: C.Built;
    try { b = await C.buildUnshield(c, h.mint, left); }
    catch (e: any) {
      let why = String(e?.message ?? e); for (let x = e?.cause; x; x = x.cause) why += " < " + (x.code ?? x.message);
      const biggest = h.notes.filter((n) => !n.spent).reduce((m, n) => (n.amount > m ? n.amount : m), 0n);
      if (!/TOO_MANY_INPUTS|INSUFFICIENT/.test(why) || biggest === 0n || biggest >= left) { console.log(`  cannot build unshield: ${scrub(why)}`); break; }
      b = await C.buildUnshield(c, h.mint, biggest);
    }
    const s = await C.simulate(c, b.tx);
    console.log(`  simulate unshield ${C.fmt(b.amount, h.decimals)} ${h.mint === C.SOL ? "SOL" : h.mint} -> ${payer.address}: ${s.ok ? "PASSED" : "FAILED " + JSON.stringify(s.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))} (${s.cu} CU, public SOL ${C.fmt(s.pubBefore, 9)} -> ${s.pubAfter != null ? C.fmt(s.pubAfter, 9) : "?"})`);
    if (!s.ok || !(await confirm(`  unshield ${C.fmt(b.amount, h.decimals)}?`))) break;
    const signed = await partiallySignTransaction([payer.keyPair], b.tx as Transaction);
    const sig = await C.sendSigned(c, signed as any);
    console.log(`  landed ${sig}  shielded left ${C.fmt(C.shieldedOf(c, h.mint), h.decimals)}`);
    await C.holdings(c).then((x) => { const n = x.find((y) => y.mint === h.mint); if (n) h.notes = n.notes; });
  }
}
rl.close();

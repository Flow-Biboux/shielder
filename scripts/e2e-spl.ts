// Devnet SPL test of src/core.ts: creates a throwaway test mint (devnet test wallet as authority),
// mints 1000 tokens to the wallet, then shield 100 -> unshield 40 -> private transfer 10 to a fresh
// shielded address. Each step is simulated unsigned before signing. Devnet only; env DEVNET_TEST_SECRET.
import {
  appendTransactionMessageInstructions, createKeyPairSignerFromPrivateKeyBytes, createTransactionMessage, generateKeyPairSigner,
  getBase58Encoder, pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransaction, signTransactionMessageWithSigners, type Transaction,
} from "@solana/kit";
import { getCreateAccountInstruction } from "@solana-program/system";
import {
  TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstructionAsync, getInitializeMint2Instruction, getMintToInstruction,
} from "@solana-program/token";
import { SigningKey, ShieldedKeypair } from "@heliuslabs/spr";
import { randomBytes } from "node:crypto";
import * as C from "../src/core";

const key = process.env.HELIUS_API_KEY!;
const scrub = (s: unknown) => String(s).split(key).join("KEY");
const secret = getBase58Encoder().encode(process.env.DEVNET_TEST_SECRET!);
const seed32 = new Uint8Array(secret.slice(0, 32));
const payer = await createKeyPairSignerFromPrivateKeyBytes(seed32);
const client: any = await C.makeClient(`https://devnet.helius-rpc.com/?api-key=${key}`);
const c = C.openWallet(client, payer.address, SigningKey.fromEd25519Bytes(seed32 as any).derivationSeed());
const results: boolean[] = [];
const check = (n: string, ok: boolean, info: unknown = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n} ${scrub(typeof info === "string" ? info : JSON.stringify(info, (_, v) => (typeof v === "bigint" ? v.toString() : v)))}`); };

// 1. test mint (6 decimals) + 1000 tokens to the wallet's ATA
const mint = await generateKeyPairSigner();
const [ata] = await findAssociatedTokenPda({ owner: payer.address, mint: mint.address, tokenProgram: TOKEN_PROGRAM_ADDRESS });
const rent = await client.solanaRpc.getMinimumBalanceForRentExemption(82n).send();
const { value: bh } = await client.solanaRpc.getLatestBlockhash().send();
const setup = await signTransactionMessageWithSigners(pipe(
  createTransactionMessage({ version: 0 }),
  (m) => setTransactionMessageFeePayerSigner(payer, m),
  (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
  (m) => appendTransactionMessageInstructions([
    getCreateAccountInstruction({ payer, newAccount: mint, lamports: rent, space: 82, programAddress: TOKEN_PROGRAM_ADDRESS }),
    getInitializeMint2Instruction({ mint: mint.address, decimals: 6, mintAuthority: payer.address }),
  ], m),
));
await C.sendSigned(c, setup as any);
const { value: bh2 } = await client.solanaRpc.getLatestBlockhash().send();
const ataIx = await getCreateAssociatedTokenIdempotentInstructionAsync({ payer, owner: payer.address, mint: mint.address });
const fund = await signTransactionMessageWithSigners(pipe(
  createTransactionMessage({ version: 0 }),
  (m) => setTransactionMessageFeePayerSigner(payer, m),
  (m) => setTransactionMessageLifetimeUsingBlockhash(bh2, m),
  (m) => appendTransactionMessageInstructions([
    ataIx,
    getMintToInstruction({ mint: mint.address, token: ata, mintAuthority: payer, amount: 1_000_000_000n }),
  ], m),
));
await C.sendSigned(c, fund as any);
const tokBal = async () => BigInt((await client.solanaRpc.getTokenAccountBalance(ata).send()).value.amount);
check("test mint created, 1000 tokens in the wallet", (await tokBal()) === 1_000_000_000n, { mint: mint.address });
check("decimals read from chain", (await C.decimalsOf(client, mint.address)) === 6);

const signSend = async (tx: Transaction) => C.sendSigned(c, (await signTransaction([payer.keyPair], tx)) as any);
async function step(name: string, build: () => Promise<C.Built>, pubDelta: bigint) {
  try {
    const b = await build();
    const s = await C.simulate(c, b.tx);
    check(`${name}: simulate unsigned`, s.ok, { cu: s.cu, err: s.err });
    if (!s.ok) return;
    const t0 = await tokBal(), sh0 = C.shieldedOf(c, mint.address);
    await signSend(b.tx);
    const t1 = await tokBal(), sh1 = C.shieldedOf(c, mint.address);
    check(`${name}: landed, public ${C.fmt(t0, 6)} -> ${C.fmt(t1, 6)}, shielded ${C.fmt(sh0, 6)} -> ${C.fmt(sh1, 6)}`, t1 - t0 === pubDelta && sh1 === b.shAfter);
  } catch (e: any) { let m = String(e?.message ?? e); for (let x = e?.cause; x; x = x.cause) m += " < " + (x.code ?? x.message); check(name, false, m); }
}
await step("shield 100 tokens", () => C.buildShield(c, mint.address, 100_000_000n), -100_000_000n);
await step("unshield 40 tokens to own wallet", () => C.buildUnshield(c, mint.address, 40_000_000n), 40_000_000n);
const other = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(new Uint8Array(randomBytes(32)) as any));
await step("private transfer 10 tokens to a shielded address", () => C.buildTransfer(c, mint.address, 10_000_000n, C.toHex((other.shieldedAddress() as any).toBytes())), 0n);
const h = (await C.holdings(c)).find((x) => x.mint === mint.address);
check("holdings list the token with its shielded amount", !!h && C.fmt(h.amount, h.decimals) === "50", h ? { amount: C.fmt(h.amount, h.decimals), notes: h.notes.filter((n) => !n.spent).length } : "missing");
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);

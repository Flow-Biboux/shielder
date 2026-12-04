// Shielder core: everything except the DOM. The browser UI (main.ts) and the headless devnet test
// (scripts/e2e-devnet.ts) both run this file, so the test covers the same code the page runs.
//
// Keys: the wallet signs the canonical Solana Privacy Rings derivation message
// (off-chain message v0, payload "TSPP/derive/v1"). That signature is the derivation seed:
// the same seed any wallet or app that follows the SDK standard derives, so notes shielded
// elsewhere under this wallet's canonical identity show up here. The seed stays in this tab.
import {
  getBase64EncodedWireTransaction, getSignatureFromTransaction, address, type Address, type Transaction,
  createKeyPairSignerFromPrivateKeyBytes, partiallySignTransaction, type KeyPairSigner,
} from "@solana/kit";
import {
  LocalKeys, SOL_MINT, Wallet, ShieldedKeypair, SigningKey, buildDepositTransaction, buildTransferTransaction,
  buildWithdrawalTransaction, createSprClient, fetchAssetMetadata, initializePoseidon, syncWallet,
} from "@heliuslabs/spr";
import { buildRegistrationTransaction, resolveRegisteredAddress } from "@heliuslabs/spr/wallet";
import { SignedTeePolicy } from "@heliuslabs/spr/client";
import { ShieldedAddress, ed25519DerivationMessage } from "@heliuslabs/spr/keypair";

// This build is devnet only. Mainnet needs a separate, reviewed change (see README).
export const CLUSTER = "devnet" as const;
export const SOL = SOL_MINT as string;

/** owner = the connected wallet (pays fees). ring = the derived key that owns the notes, for sha256-text sources only. */
export interface Ctx { client: any; owner: Address; keys: LocalKeys; wallet: Wallet; lastSlot: bigint | null; source: string; ring?: KeyPairSigner }

/** `network` other than CLUSTER is only for the local recovery command (scripts/recover.ts), never the web app. */
export async function makeClient(solanaRpcUrl: string, extra: Record<string, unknown> = {}, network: "devnet" | "mainnet" = CLUSTER) {
  await initializePoseidon();
  return createSprClient({ solanaRpcUrl, proverTee: SignedTeePolicy.forNetwork(network), ...extra } as any);
}

/** The exact bytes the wallet must sign. */
/** The payload of the derivation message, for wallets that build the off-chain envelope themselves. */
export const DERIVATION_TEXT = "TSPP/derive/v1";
export const derivationMessage = (owner: string) => ed25519DerivationMessage(bs58ToBytes(owner) as any);

/** Throws if `seed` is not the wallet's signature over the derivation message (the SDK verifies it). */
export function openWallet(client: any, owner: string, seed: Uint8Array): Ctx {
  const keys = LocalKeys.fromDerivationSeed({ solanaPublicKey: address(owner), derivationSeed: seed }, client.proofService);
  return { client, owner: address(owner), keys, wallet: new Wallet({ identity: keys.address() }), lastSlot: null, source: "tspp" };
}

/** sha256-text sources (see derivations.ts): seed = SHA-256(signature over the text). */
export async function openTextKey(client: any, owner: string, sig: Uint8Array, source: string): Promise<Ctx> {
  const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", sig as BufferSource));
  try {
    const kp = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed as any));
    const ring = await createKeyPairSignerFromPrivateKeyBytes(seed);
    const keys = LocalKeys.fromKeypair(kp, client.proofService);
    return { client, owner: address(owner), keys, wallet: new Wallet({ identity: keys.address() }), lastSlot: null, source, ring };
  } finally { seed.fill(0); }
}

/** Adds the ring key's signature when the transaction needs it (spends from a sha256-text source). */
export async function cosign(c: Ctx, tx: Transaction): Promise<Transaction> {
  const sigs = (tx as any).signatures ?? {};
  if (c.ring && c.ring.address in sigs && !sigs[c.ring.address]) return (await partiallySignTransaction([c.ring.keyPair], tx)) as any;
  return tx;
}

export async function sync(c: Ctx) {
  releaseLeases(c.wallet);
  await syncWallet({ client: c.client, wallet: c.wallet, keys: c.keys, ...(c.lastSlot ? { config: { requireSlot: c.lastSlot } } : {}) } as any);
}

// ---- holdings
export interface NoteRow { leaf: string; amount: bigint; spent: boolean; reserved: boolean }
export interface Holding { mint: string; amount: bigint; decimals: number; notes: NoteRow[]; ring?: string }
const decCache = new Map<string, number>([[SOL, 9]]);
export async function decimalsOf(client: any, mint: string): Promise<number> {
  if (!decCache.has(mint)) {
    try { decCache.set(mint, (await fetchAssetMetadata(client, address(mint))).decimals); } catch { decCache.set(mint, 0); }
  }
  return decCache.get(mint)!;
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function holdings(c: Ctx): Promise<Holding[]> {
  const w = c.wallet as any;
  let reserved = new Set<string>();
  try { reserved = new Set(w._reservedUtxoKeys(BigInt(Date.now()))); } catch { /* ignore */ }
  const byMint = new Map<string, NoteRow[]>();
  for (const e of c.wallet.utxos() as any[]) {
    const mint = String(e.utxo.asset);
    if (!byMint.has(mint)) byMint.set(mint, []);
    byMint.get(mint)!.push({ leaf: String(e.outputContext.leafIndex), amount: e.utxo.amount as bigint, spent: !!e.spent, reserved: reserved.has(hex(e.outputContext.hash)) });
  }
  const out: Holding[] = [];
  for (const b of c.wallet.balances()) {
    const mint = String(b.mint);
    out.push({ mint, amount: b.amount, decimals: await decimalsOf(c.client, mint), notes: byMint.get(mint) ?? [] });
    byMint.delete(mint);
  }
  // mints that only have spent notes left
  for (const [mint, notes] of byMint) out.push({ mint, amount: 0n, decimals: await decimalsOf(c.client, mint), notes });
  // notes bound to a ring program: shown, never spent by the default path
  for (const r of c.wallet.ringBalances()) for (const a of r.assets) out.push({ mint: String(a.mint), amount: a.amount, decimals: await decimalsOf(c.client, String(a.mint)), notes: [], ring: String(r.ringProgramId) });
  out.sort((a, b) => (a.mint === SOL ? -1 : b.mint === SOL ? 1 : 0));
  return out;
}
/** Spendable shielded amount; 0 for a mint this wallet has never held (the SDK throws TRANSACTION_UNKNOWN_MINT). */
export function shieldedOf(c: Ctx, mint: string): bigint {
  try { return c.wallet.balance(address(mint)).amount; }
  catch (e: any) { if (/UNKNOWN_MINT/.test(String(e?.code ?? e?.message))) return 0n; throw e; }
}

// ---- amounts
export function toUnits(s: string, decimals: number): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`not an amount: "${s}"`);
  const [i, f = ""] = t.split(".");
  if (f.length > decimals) throw new Error(`too many decimals (max ${decimals})`);
  const v = BigInt(i) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (v <= 0n) throw new Error("amount must be above zero");
  return v;
}
export function fmt(v: bigint, decimals: number): string {
  const neg = v < 0n, a = neg ? -v : v, d = 10n ** BigInt(decimals);
  const f = decimals ? "." + (a % d).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return (neg ? "-" : "") + (a / d).toString() + (f === "." ? "" : f);
}

// ---- builders. Each releases the SDK's 2-minute note reservation: a simulation must not lock notes.
export type Kind = "shield" | "unshield" | "transfer" | "register";
export interface Built { kind: Kind; tx: Transaction; mint: string; amount: bigint; shBefore: bigint; shAfter: bigint; note?: string }

async function parseRecipient(c: Ctx, to: string): Promise<any> {
  const t = to.trim();
  if (/^[0-9a-f]{128,}$/i.test(t)) return ShieldedAddress.fromBytes(unhex(t));
  const a = address(t);
  const r = await resolveRegisteredAddress({ rpc: c.client, owner: a });
  if (!r) throw new Error("That Solana address has not registered Privacy Rings keys. Ask its owner to press Register in this app (or in their wallet), or paste their shielded address (hex).");
  return a;
}
function need(c: Ctx, mint: string, amount: bigint) {
  const have = shieldedOf(c, mint);
  if (have < amount) throw new Error(`Not enough shielded balance: ${have} units available, ${amount} requested.`);
  return have;
}
export async function buildShield(c: Ctx, mint: string, amount: bigint): Promise<Built> {
  await sync(c);
  const shBefore = shieldedOf(c, mint);
  const tx = await buildDepositTransaction({ client: c.client, feePayer: c.owner, depositor: c.owner, recipient: c.keys.address(), amount, ...(mint === SOL ? {} : { asset: address(mint) }) });
  return { kind: "shield", tx, mint, amount, shBefore, shAfter: shBefore + amount };
}
export async function buildUnshield(c: Ctx, mint: string, amount: bigint, dest?: string): Promise<Built> {
  await sync(c);
  const shBefore = need(c, mint, amount);
  try {
    const tx = await buildWithdrawalTransaction({ client: c.client, wallet: c.wallet, keys: c.keys, feePayer: c.owner, recipient: address(dest?.trim() || c.owner), amount, ...(mint === SOL ? {} : { asset: address(mint) }) });
    return { kind: "unshield", tx, mint, amount, shBefore, shAfter: shBefore - amount, note: `to ${dest?.trim() || c.owner}` };
  } finally { releaseLeases(c.wallet); }
}
export async function buildTransfer(c: Ctx, mint: string, amount: bigint, to: string): Promise<Built> {
  await sync(c);
  const shBefore = need(c, mint, amount);
  const recipient = await parseRecipient(c, to);
  try {
    const tx = await buildTransferTransaction({ client: c.client, wallet: c.wallet, keys: c.keys, feePayer: c.owner, recipient, amount, ...(mint === SOL ? {} : { asset: address(mint) }) });
    return { kind: "transfer", tx, mint, amount, shBefore, shAfter: shBefore - amount, note: `to ${to.trim()}` };
  } finally { releaseLeases(c.wallet); }
}
export async function buildRegister(c: Ctx): Promise<Built | null> {
  const tx = await buildRegistrationTransaction({ client: c.client, owner: c.owner, address: c.keys.address(), payer: c.owner });
  return tx ? { kind: "register", tx, mint: SOL, amount: 0n, shBefore: 0n, shAfter: 0n } : null;
}

// ---- simulation: the exact built transaction on live chain state, before any signature.
export interface Sim { ok: boolean; err: unknown; cu: number | null; logs: string[]; pubBefore: bigint; pubAfter: bigint | null }
export async function simulate(c: Ctx, tx: Transaction): Promise<Sim> {
  const pubBefore = (await c.client.solanaRpc.getBalance(c.owner).send()).value as bigint;
  const r = (await c.client.solanaRpc.simulateTransaction(getBase64EncodedWireTransaction(tx), {
    encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [c.owner] },
  }).send()).value as any;
  const post = r.accounts?.[0]?.lamports;
  return { ok: !r.err, err: r.err ?? null, cu: r.unitsConsumed != null ? Number(r.unitsConsumed) : null, logs: r.logs ?? [], pubBefore, pubAfter: post != null ? BigInt(post) : null };
}

/** Sends an already signed transaction, waits for confirmation, resyncs. Returns the signature. */
export async function sendSigned(c: Ctx, signed: Transaction): Promise<string> {
  signed = await cosign(c, signed);
  await c.client.solanaRpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  const sig = getSignatureFromTransaction(signed);
  const slot = await c.client.confirmTransaction(sig);
  c.lastSlot = BigInt(slot as any);
  await sync(c);
  return sig;
}

export function releaseLeases(wallet: Wallet) {
  const w = wallet as any;
  try { for (const r of w._activeReservations(BigInt(Date.now()))) w._releaseReservation(r.id); } catch { /* best effort */ }
}

export const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
export const toHex = hex;
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function bs58ToBytes(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) throw new Error("bad base58"); n = n * 58n + BigInt(i); }
  const out: number[] = [];
  while (n > 0n) { out.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch === "1") out.unshift(0); else break; }
  return Uint8Array.from(out);
}

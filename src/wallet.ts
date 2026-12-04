// Minimal Wallet Standard client (no dependency): discover wallets, connect, signMessage, signTransaction.
import { CLUSTER as CHAIN } from "./core";
export interface WsWallet { name: string; icon?: string; features: Record<string, any>; accounts: any[]; }
const found: WsWallet[] = [];
const api = { register: (...ws: WsWallet[]) => { for (const w of ws) if (!found.includes(w)) found.push(w); return () => {}; } };
export function discover(): WsWallet[] {
  window.addEventListener("wallet-standard:register-wallet", (e: any) => { try { e.detail(api); } catch {} });
  try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api })); } catch {}
  return found;
}
export const wallets = () => found.filter((w) => w.features["solana:signTransaction"] && w.features["solana:signMessage"] && w.features["standard:connect"]);
export interface Connected { wallet: WsWallet; account: any; publicKey: Uint8Array; }
export async function connect(w: WsWallet): Promise<Connected> {
  const r = await w.features["standard:connect"].connect();
  const account = (r.accounts ?? w.accounts)[0];
  if (!account) throw new Error("wallet returned no account");
  return { wallet: w, account, publicKey: new Uint8Array(account.publicKey) };
}
export async function signMessage(c: Connected, message: Uint8Array): Promise<Uint8Array> {
  const [o] = await c.wallet.features["solana:signMessage"].signMessage({ account: c.account, message });
  return new Uint8Array(o.signature);
}
export async function signTransaction(c: Connected, transaction: Uint8Array): Promise<Uint8Array> {
  const [o] = await c.wallet.features["solana:signTransaction"].signTransaction({ account: c.account, transaction, chain: `solana:${CHAIN}` });
  return new Uint8Array(o.signedTransaction);
}
/** Wallet Standard `solana:signOffchainMessage`: the wallet builds the off-chain envelope itself and returns the exact bytes it signed. */
export const hasOffchain = (c: Connected) => !!c.wallet.features["solana:signOffchainMessage"];
export async function signOffchain(c: Connected, text: string): Promise<{ signed: Uint8Array; signature: Uint8Array }> {
  const f = c.wallet.features["solana:signOffchainMessage"];
  const [o] = await f.signOffchainMessage({ messageVersion: 1, account: c.account, message: text, requiredSigners: [c.account.publicKey] });
  return { signed: new Uint8Array(o.signedOffchainMessage), signature: new Uint8Array(o.signature) };
}

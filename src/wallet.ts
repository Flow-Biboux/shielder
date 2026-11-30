// Minimal Wallet Standard client.
export interface WsWallet { name: string; features: Record<string, any>; accounts: any[] }
const found: WsWallet[] = [];
const api = { register: (...ws: WsWallet[]) => { for (const w of ws) if (!found.includes(w)) found.push(w); return () => {}; } };
export function discover(onChange: () => void) {
  window.addEventListener("wallet-standard:register-wallet", (e: any) => { try { e.detail(api); onChange(); } catch { /* ignore */ } });
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
}
export const wallets = () => found.filter((w) => w.features["solana:signTransaction"] && w.features["solana:signMessage"] && w.features["standard:connect"]);
export interface Connected { wallet: WsWallet; account: any }
export async function connect(wallet: WsWallet): Promise<Connected> {
  const r = await wallet.features["standard:connect"].connect();
  const account = (r.accounts ?? wallet.accounts)[0];
  if (!account) throw new Error("wallet returned no account");
  return { wallet, account };
}
export async function disconnect(c: Connected): Promise<void> {
  await c.wallet.features["standard:disconnect"]?.disconnect();
}
export async function signMessage(c: Connected, message: Uint8Array): Promise<Uint8Array> {
  const [o] = await c.wallet.features["solana:signMessage"].signMessage({ account: c.account, message });
  return new Uint8Array(o.signature);
}
/** One approval for several transactions (Wallet Standard accepts several inputs). */
export async function signTransactions(c: Connected, transactions: Uint8Array[], network: string): Promise<Uint8Array[]> {
  const o = await c.wallet.features["solana:signTransaction"].signTransaction(...transactions.map((transaction) => ({ account: c.account, transaction, chain: `solana:${network}` })));
  if (o.length !== transactions.length) throw new Error(`the wallet signed ${o.length} of ${transactions.length} transactions. Nothing was sent`);
  return o.map((x: any) => new Uint8Array(x.signedTransaction));
}
export async function signTransaction(c: Connected, transaction: Uint8Array, network: string): Promise<Uint8Array> {
  const [o] = await c.wallet.features["solana:signTransaction"].signTransaction({ account: c.account, transaction, chain: `solana:${network}` });
  return new Uint8Array(o.signedTransaction);
}

// Pure helpers, covered by test/lib.test.ts.
export type Network = "devnet" | "mainnet";

/** "0.05" -> base units. No floats. */
export function toUnits(text: string, decimals: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new Error(`not a positive amount: "${text}"`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`too many decimals (max ${decimals})`);
  const v = BigInt(m[1]! + frac.padEnd(decimals, "0"));
  if (v <= 0n) throw new Error("amount must be above zero");
  return v;
}
export function fromUnits(v: bigint, decimals: number): string {
  const neg = v < 0n, s = (neg ? -v : v).toString().padStart(decimals + 1, "0");
  const i = s.slice(0, s.length - decimals), f = s.slice(s.length - decimals).replace(/0+$/, "");
  return (neg ? "-" : "") + i + (f ? "." + f : "");
}
/** Beta cap. Getting funds back to your own wallet is never capped. */
export function assertWithinCap(kind: "shield" | "transfer" | "unshield", amount: bigint, cap: bigint, toSelf: boolean) {
  if (kind === "unshield" && toSelf) return;
  if (amount > cap) throw new Error(`above the beta cap for ${kind}`);
}
/** Devnet is open. Mainnet only for listed wallets, nobody if the list is empty. A UI gate only: the on-chain program is permissionless. */
export function isAllowed(list: string, wallet: string, network: Network): boolean {
  const l = list.split(",").map((s) => s.trim()).filter(Boolean);
  return network === "devnet" || l.includes(wallet);
}
/**
 * The private balance is derived from the signature over this text.
 * NEVER change it once real funds exist: a different text gives a different, empty balance.
 */
export function unlockMessage(network: Network): string {
  return `Shielder private balance v1 (${network})\n\nWARNING: whoever gets this signature can spend your Shielder private balance.\nOnly sign this on the Shielder site. This is not a transaction.`;
}

/** "ptxsim" reopens balances made with the old devnet Private Tx Simulator. Withdraw only. */
export type Preset = "shielder" | "ptxsim";
/** Must stay byte for byte what the old app asked wallets to sign. */
const PTXSIM_MESSAGE = "Private Tx Simulator (devnet)\n\nSign to unlock your private balance in this tab.\nThis is not a transaction and costs nothing.";
export function presetMessage(preset: Preset, network: Network): string {
  if (preset === "shielder") return unlockMessage(network);
  if (network !== "devnet") throw new Error("the old simulator balance exists on devnet only");
  return PTXSIM_MESSAGE;
}

/** A sign text typed by the tester, to search another app's balance. Withdraw only, devnet only. */
export function customText(raw: string, network: Network): string {
  if (network !== "devnet") throw new Error("extra sign texts are devnet only");
  const text = raw.replace(/\\n/g, "\n"); // a typed \n means a new line
  if (!text.trim()) throw new Error("empty sign text");
  if (/TSPP\s*\/\s*derive/i.test(text)) throw new Error("that is the standard wallet derivation: a website must not ask for it. Use the local tool");
  if (/^\s*Shielder private balance/i.test(text)) throw new Error("that is a Shielder unlock text: connect normally instead");
  return text;
}

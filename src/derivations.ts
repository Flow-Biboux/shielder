// Registry: how wallets and apps derive the Privacy Rings key that owns their shielded notes.
// A note can only be found and spent with the key it was made for, so to recover a balance we must
// re-derive that exact key: same account, same message, same derivation. Add an entry when an app is
// identified; NEVER edit an existing text (a different text is a different, empty balance).
//
// how:
//  - "tspp":        the Helius SDK standard. Seed = Ed25519 signature over the off-chain message v0
//                   with payload "TSPP/derive/v1" (ed25519DerivationMessage), verified by
//                   LocalKeys.fromDerivationSeed. The wallet account itself owns the notes.
//  - "sha256-text": seed = SHA-256(signature over `text` as UTF-8 bytes); the seed is an Ed25519 key
//                   ("ring key") that owns the notes and co-signs spends. Any wallet can sign plain text.
export interface Derivation {
  id: string;
  label: string;
  how: "tspp" | "sha256-text";
  text?: string;
  /** Where these notes come from, and which wallets can produce the key in a browser. */
  note: string;
  devnetOnly?: boolean;
}

export const SHIELDER_TEXT = "Shielder private balance v1 (devnet)\n\nWARNING: whoever gets this signature can spend your Shielder private balance.\nOnly sign this on the Shielder site. This is not a transaction.";

export const DERIVATIONS: Derivation[] = [
  {
    id: "shielder", label: "Shielder", how: "sha256-text", text: SHIELDER_TEXT,
    note: "Balances shielded with Shielder. Works with every wallet (plain text signature).",
  },
  {
    id: "tspp", label: "Privacy Rings standard (Solflare Private Mode, Jupiter)", how: "tspp",
    note: "The Helius SDK standard key. Solflare blocks it on other sites (12-04, 'Private balance request blocked'); Phantom refuses its format; Jupiter Wallet signs it. Without the wallet: scripts/recover.ts with your own keypair file, on your machine.",
  },
  {
    id: "ptxsim", label: "Private Tx Simulator (old devnet beta)", how: "sha256-text", devnetOnly: true,
    text: "Private Tx Simulator (devnet)\n\nSign to unlock your private balance in this tab.\nThis is not a transaction and costs nothing.",
    note: "Balances made with the earlier Private Tx Simulator web app. Devnet only.",
  },
];
export const derivation = (id: string) => DERIVATIONS.find((d) => d.id === id)!;

# shielder

Shield, unshield and privately send on Solana Privacy Rings (Helius). See every shielded balance and note
your wallet owns, including ones shielded in other apps that use the standard key. **Unaudited beta, devnet only.**

`main` is production. Work happens on branches, which Vercel deploys as previews.

## How it works
- **Connect** a Wallet Standard wallet, then sign one message: the canonical Privacy Rings derivation
  message (Solana off-chain message v0, payload `TSPP/derive/v1`). That signature is the key the Helius
  SDK standard defines (`LocalKeys.fromDerivationSeed`), so any wallet or app that follows it derives the
  same private identity. The SDK verifies the signature before deriving anything. The seed stays in the tab.
- **Balances**: syncs only this wallet's notes from the indexer (by view tag) and decrypts them in the
  browser: one row per mint, with its notes. Ring-bound notes are listed as view only.
- **Shield / Unshield / Private transfer** (SOL and SPL tokens): build, then **simulate the exact
  transaction** on live devnet state (`simulateTransaction`). "Sign and send" is enabled only after a
  passing simulation, and is disabled again on any form change or after 60 s. Transfers and unshields
  get their zero-knowledge proof from the attested Helius prover; the SDK checks the attestation first.
- **Register** (optional, one transaction): lets people pay you privately at your Solana address.

## Keys
- Wallet keys never leave the wallet. The derivation seed never leaves the tab.
- The Helius API key lives only in the server env (`HELIUS_API_KEY`). `api/rpc.js` adds it server-side
  and forwards only the RPC methods and indexer/prover paths the app uses.

## Run locally
```sh
npm install
HELIUS_API_KEY=... npm run dev      # http://localhost:5173 (the dev server runs the same api/rpc.js)
```

## Tests (devnet, real transactions)
Need `HELIUS_API_KEY` and `DEVNET_TEST_SECRET` (a funded devnet key) in the env.
```sh
npm run e2e                                   # SOL: shield, transfer, unshield, refusals
npx tsx scripts/e2e-spl.ts                    # SPL: new test mint, shield, unshield, transfer
npm run build && npx vite preview --port 4173 # then, in another shell:
node scripts/browser-e2e.mjs                  # the built page in Chromium with a Wallet Standard test wallet
```

## Deploy
Vercel project `shielder` (framework Vite). Env: `HELIUS_API_KEY` (devnet key). Mainnet is not supported
in this build: it needs a reviewed change to `src/core.ts` (`CLUSTER`) and `api/rpc.js` (`UPSTREAM`).

## Not done yet
- Merge (recombine notes): needs the owner to opt in with a set-merge-encryption transaction first.
- Not tested with real Solflare, Phantom, Backpack or Jupiter wallets (see the PR for the test status).

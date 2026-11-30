# shielder

Shield, unshield and privately send on Solana Privacy Rings. **Unaudited beta.**

## Branches
- `preview`: work here. Vercel builds a preview. Network: devnet.
- `main`: production. Merge only after the devnet checklist passes.

## Local
    cp .env.example .env     # add HELIUS_API_KEY
    npm install
    npm run dev              # http://localhost:5173
    npm test && npm run typecheck && npm run build

## Vercel environment variables
| name | Preview | Production (later) |
|---|---|---|
| HELIUS_API_KEY | key | a separate key |
| VITE_NETWORK | devnet | mainnet |
| VITE_ALLOWLIST | wallets allowed on mainnet (empty = mainnet off) | tester wallets |
| VITE_MAX_SOL / VITE_MAX_TOKEN | default | default |

`VITE_*` values are baked in at build time: redeploy after changing them.

## Devnet checklist (not done yet)
- [ ] connect  - [ ] shield SOL  - [ ] send to a second wallet's receiving address
- [ ] unshield  - [ ] same with one SPL token  - [ ] Unshield everything
- [ ] close the tab mid-send, reconnect, balance is correct

## Know before mainnet
- The private key is derived from a signature over a fixed text. A phishing site that gets the same signature can spend the balance.
- Never change that text (`src/lib.ts`) or the SDK derivation once funds exist.
- This balance is separate from Solflare / Jupiter private balances.
- Receive with the long receiving address. There is deliberately no "register my wallet" button.
- Simulation: public SOL comes from `simulateTransaction`; private amounts are computed from the request, not decrypted.
- Allowlist and cap are UI limits, not security: the on-chain program is open to anyone.
- Proxy rate limit and origin check are best effort.

## Withdraw everything
After connecting, "Search and simulate" looks at the Shielder balance and, on devnet, the old Private Tx Simulator and any
extra sign texts you paste. It then withdraws all of it to your own wallet: one transaction per asset, one wallet approval.
Extra texts only match apps that derive keys as SHA-256(signature). The standard TSPP/derive/v1 text is refused.
Not yet run against a real balance, and not all wallets may sign several transactions at once.

## Network switch
The page has a devnet / mainnet selector. VITE_NETWORK is only the default. Devnet is open. Mainnet needs the wallet in
VITE_ALLOWLIST, and the proxy refuses mainnet while that list is empty (unless VITE_NETWORK=mainnet). Mainnet is untested.

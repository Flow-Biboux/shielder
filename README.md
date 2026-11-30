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
| VITE_ALLOWLIST | empty | tester wallets (empty blocks everyone) |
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

## Recovering an old simulator balance (devnet)
The first screen on devnet has a second set of wallet buttons. It signs the old Private Tx Simulator message and only allows
withdrawal to your own wallet. It does not cover that app's throwaway-key button, or Solflare / standard-derivation balances.
Not yet run against a real balance.

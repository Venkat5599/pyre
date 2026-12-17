# Pyre web app

A console over Pyre's contracts: an overview of every ceremony, contributing from a browser tab with a passkey,
each ceremony's steps, the registry of sealed keys, and a checker for any deployed Groth16 verifier.
Everything on it is read from Stellar as you look. Live on testnet: https://pyre-ceremony.vercel.app.

Pages are hash routes: `#/` overview, `#/contribute`, `#/ceremonies` and `#/ceremonies/<id>`, `#/registry`, `#/check?q=<contract, key hash>`.
The old addresses `/check?q=…` and `/?c=<id>` still work.

## How a contribution works

1. The page reads the ceremony from the chain, downloads the current key, and checks its SHA-256 against the on-chain head, and the circuit and stage-one files against the hashes recorded at `open`.
2. A dedicated worker (`public/contribute-worker.js`) runs `snarkjs zkey verify` on the current key, creates 64 random bytes, mixes them (plus anything the person typed) into a new key, and closes. The randomness never leaves the worker.
3. The new key is stored under its content address (`/api/upload`, Vercel Blob).
4. `/api/prepare` builds the `contribute` call with the person's passkey account as contributor and returns the auth entry. The page checks that the entry authorizes exactly this contribution (`src/entry.js`) before the passkey signs its payload.
5. `/api/submit` attaches the WebAuthn signature and sends the transaction, paid by the sponsor. The account contract checks the signature on chain.

The first contribution from a passkey also calls `/api/account`, which deploys that passkey's `pyre-account` contract.

## Run it

```sh
npm ci
npm test                 # unit tests (needs ../rehearsal keys and ../contracts build)
npm run build && node server/dev.js 8799
```

Environment (Vercel project settings, or `.env.local` for `server/dev.js`):

| Variable | |
| --- | --- |
| `PYRE_NETWORK` | `testnet` or `mainnet` |
| `PYRE_CEREMONY`, `PYRE_REGISTRY` | contract ids |
| `PYRE_CEREMONY_ID` | the ceremony this deployment takes contributions for |
| `PYRE_ACCOUNT_WASM` | uploaded `pyre-account` WASM hash |
| `PYRE_BLOB_BASE`, `BLOB_READ_WRITE_TOKEN` | key file storage |
| `PYRE_K0_CID` | content address of the ceremony's first key |
| `PYRE_SPONSOR_SECRET` | the fee sponsor's secret key; server only |
| `PYRE_VERIFIERS` | optional JSON list of `{label, id}` examples for the checker |

`scripts/put-key.mjs <file>` stores a file under its content address.

## Built with

React, Tailwind CSS, recharts and zustand; UI components from the shadcnstore dashboard template
(`src/components/ui/`, MIT, licence in `src/components/ui/LICENSE-shadcnstore`) on Base UI; Geist and Geist Mono
(SIL Open Font License); `@stellar/stellar-sdk`; snarkjs in the contribution worker.

## Limits

- Uploads go through a function with a 4 MB body limit; larger keys need direct-to-storage uploads.
- The sponsor deploys an account for any passkey and pays for any valid contribution. Mainnet needs rate limits.

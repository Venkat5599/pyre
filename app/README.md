# Pyre web app

A console over Pyre's contracts: an overview of every ceremony, contributing from a browser tab with a passkey,
each ceremony's steps, the registry of sealed keys, and a checker for any deployed Groth16 verifier.
Everything on it is read from Stellar as you look. Live on testnet: https://pyre-ceremony.vercel.app.

Pages are hash routes: `#/` overview, `#/contribute`, `#/ceremonies` and `#/ceremonies/<id>`, `#/registry`, `#/check?q=<contract, key hash>`.
The old addresses `/check?q=…` and `/?c=<id>` still work.

## How a contribution works

1. The page reads the ceremony from the chain, downloads the current key, and checks its SHA-256 against the on-chain head, and the circuit and stage-one files against the hashes recorded at `open`.
2. A dedicated worker (`public/contribute-worker.js`) runs `snarkjs zkey verify` on the current key, creates 64 random bytes, mixes them (plus anything the person typed) into a new key, and closes. The randomness never leaves the worker.
3. The new key goes straight from the browser to storage under its content address, with a token `/api/blob` issues for exactly that path and size, and is read back to check its hash.
4. `/api/prepare` builds the `contribute` call with the person's passkey account as contributor and returns the auth entry. The page checks that the entry authorizes exactly this contribution (`src/entry.js`) before the passkey signs its payload.
5. `/api/submit` attaches the WebAuthn signature and sends the transaction, paid by the sponsor. The account contract checks the signature on chain.

The first contribution from a passkey also calls `/api/account`, which deploys that passkey's `pyre-account` contract once the browser shows a proof-of-work stamp for it (`src/stamp.js`).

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
| `PYRE_SPONSOR_FLOOR_XLM` | stop paying below this balance (default 50) |
| `PYRE_MAX_ACCOUNTS_PER_HOUR`, `PYRE_MAX_CONTRIBUTIONS_PER_HOUR` | hourly caps (defaults 60 and 120) |

`scripts/put-key.mjs <file>` stores a file under its content address.

## Seal status API

Public, read-only, no key needed. Both read `registry.lookup` on the configured network at request time (CORS `*`, 60 s cache) and report the ledger they read at.

| Request | Returns |
| --- | --- |
| `GET /api/seal?vk=<64 hex>&min=N` | JSON: `registered`, `sealed` (attestations ≥ `min`, default 1), `ceremony_id`, `contributors`, `attestations`, `beacon_ledger`, `beacon_hash`, `final_hash`, `final_url`, `registered_ledger`, `read_at_ledger` |
| `GET /api/badge?vk=<64 hex>&min=N` | SVG badge: green "sealed", amber when attestations are short of `min`, red "not registered" |

```sh
curl -s "https://pyre-ceremony.vercel.app/api/seal?vk=74d5f68e0167f2b236685d5524883340c965bf409456dc3d910df53bd1b7f85e&min=2" | jq .sealed
```

A CI step can fail a release whose verifying key is not sealed. The badge is a status display; a contract should still gate on `is_sealed` on chain.

## Built with

React, Tailwind CSS, recharts and zustand; UI components from the shadcnstore dashboard template
(`src/components/ui/`, MIT, licence in `src/components/ui/LICENSE-shadcnstore`) on Base UI; Geist and Geist Mono
(SIL Open Font License); `@stellar/stellar-sdk`; snarkjs in the contribution worker.

## Limits

- The relay's limits (`server/limits.js`) are global hourly caps read from Stellar, so a flood of new passkeys can exhaust an hour's budget for everyone. A per-person limit would need accounts or a database.
- Key files live in one Vercel Blob store. Pinning on two independent providers is still to do.

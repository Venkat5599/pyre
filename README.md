<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/pyre-logo-light.svg">
  <img src="brand/pyre-logo.svg" alt="Pyre" width="220">
</picture>

# PYRE

### Private apps on Stellar get their master key from many people at once, so no single laptop can ever fake a proof.

[![Status](https://img.shields.io/badge/status-full%20flow%20on%20testnet-f59e0b)](#live-status)
[![tests](https://github.com/Venkat5599/pyre/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/Venkat5599/pyre/actions/workflows/tests.yml)
[![App](https://img.shields.io/badge/app-pyre--ceremony.vercel.app-2e0404)](https://pyre-ceremony.vercel.app)
[![Network](https://img.shields.io/badge/Stellar-Soroban-000000)](https://developers.stellar.org)
[![Proofs](https://img.shields.io/badge/Groth16-BN254%20·%20BLS12--381-7C3AED)](docs/PITCH.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow)](LICENSE)
![Stack](https://img.shields.io/badge/Soroban%20·%20Rust%20·%20snarkjs%20·%20passkeys-14151a)

**[ The pitch ↓ ](#the-20-second-pitch)** · **[ How it works ↓ ](#how-pyre-works)** · **[ Full technical pitch ↗ ](docs/PITCH.md)** · **[ Developer guide ↗ ](docs/GUIDE.md)** · **[ Every figure, sourced ↗ ](docs/EVIDENCE.md)**

</div>

> **Status: the whole flow runs on Stellar testnet; nothing is on mainnet yet.** **Deliverable 1 is done:** a team can run its own ceremony from the console, start to finish, and the [developer guide](docs/GUIDE.md) is out ([what was accepted](#deliverables)). Contribute from a browser with a passkey at **https://pyre-ceremony.vercel.app**, audit any ceremony from your own browser on its page, and check any deployed verifier at **https://pyre-ceremony.vercel.app/#/check**. The testnet record, every transaction linked: [`rehearsal/TESTNET.md`](rehearsal/TESTNET.md). Every row in [Live status](#live-status) says what exists today; [Updates](#updates) lists what changed, newest first.

Almost every private app on Stellar proves things with Groth16, because today it is the only proof system on Stellar that is both cheap to check on-chain and actually hides the private inputs. Groth16 has one catch: each app needs a one-time key setup, and whoever runs that setup alone holds a secret that lets them fake any proof the app will ever accept. A privacy pool built that way could be drained by its own developer, and nobody on-chain could tell.

We scanned 374 public Stellar ZK repositories. 189 use Groth16, which needs a setup for every circuit. 77 of those ship a key file we could read, and **in 74 of them (96%) every key was made by one person.** 9 ship a key anyone can forge proofs against: 6 skipped the setup step entirely and 3 used only a public beacon, which anyone can recompute. Stellar's own ZK docs say production apps need "a real multi-party ceremony, not a single-contributor dev setup", and no tool for doing that exists on Stellar.

This is not theoretical. The first two exploits of live ZK apps anywhere were Groth16 keys with a skipped setup step. We reproduced that forgery against Stellar's own BN254 pairing check, and showed one honest contribution stops it ([`experiments/forgery-demo/`](experiments/forgery-demo/)).

Pyre is the safety seal for those keys: the public makes the key together, every step is recorded on Stellar, and anyone can check the result.

```
ONE LAPTOP  ->  one person can fake every proof
PYRE        ->  everyone who joins must collude to fake one proof
                (and you can always join yourself)
```

## Updates

Newest first. Each line links to where it can be checked.

- **2026-12-31 · CI check for sealed keys.** A GitHub Action, `Venkat5599/pyre/check-seal@main`: give it your key's hash or its `.zkey`/`verification_key.json`, and the job fails unless the key came out of a finished ceremony with enough attestations. It runs daily here against the testnet registry, with a sealed key that must pass and two that must fail. [`check-seal/`](check-seal/), [`seal-check.yml`](.github/workflows/seal-check.yml)
- **2026-12-18 · Copy invite link on every open ceremony.** Each open ceremony's page has a "Copy invite link" button (`#/contribute?c=<id>`), so anyone, not just the opener, can share it; it falls back to a selected-text copy where the clipboard API is blocked. [`app/src/pages/actions.tsx`](app/src/pages/actions.tsx)
- **2026-12-18 · Deliverable 1 done.** Both parts are live and checked: teams run their own ceremony from the console (open, invite, close, finalize, attest, all with a passkey; ceremony 9 went through every step on testnet), and the developer guide shows how to gate a verifier on `is_sealed`, with its code deployed on testnet. [Deliverables](#deliverables)
- **2026-12-18 · A team can run its own ceremony from the console, start to finish.** New page **Start a ceremony**: upload a circom `.r1cs`; the browser checks it (BN254, up to 2^16), fetches the matching public stage-one file from PSE and checks its hash, makes the first key in a worker, stores the circuit and key under their content addresses, and opens the ceremony signed by a passkey (Pyre pays). The result is an invite link. Each ceremony page now has a **Next step** panel: the opener closes it with a beacon, then verifies the whole transcript in the browser and finalizes (registered in the same request); anyone can verify and attest. Run on testnet with a new circuit, every step from a browser: ceremony 9 opened, contributed to by a second passkey, closed (beacon ledger 6,313,716), finalized (vk `e2e5b161…`) and attested by a third; `is_sealed(vk, 1)` is `true`, and the key rebuilds from public data with [`rehearsal/reproduce.mjs`](rehearsal/reproduce.mjs). [`app/src/pages/open.tsx`](app/src/pages/open.tsx), [`app/src/pages/actions.tsx`](app/src/pages/actions.tsx), [`app/server/core.js`](app/server/core.js) `openPrepare` `actPrepare`
- **2026-12-18 · Developer guide.** From a ceremony to a verifier whose constructor refuses any key that is not sealed, plus checking keys from CI. The Rust in it compiles as written and was deployed on testnet: accepted with ceremony 4's key at `min_attestations 2`, refused with `Error(Contract, #1)` at 3 and for a key with no ceremony. [`docs/GUIDE.md`](docs/GUIDE.md)
- **2026-12-18 · The app follows the newest open ceremony.** Ceremony 4 sealed, and the app was pinned to it, so there was nothing left to do. Now the console and the relay pick the newest open ceremony from the same opener for the same circuit; ceremony 6 opened on chain and took its first contribution with no redeploy. [`app/server/core.js`](app/server/core.js) `contributable`, [`app/src/lib/pyre.ts`](app/src/lib/pyre.ts) `liveCeremony`
- **2026-12-18 · Landing points to the app.** The waitlist is gone: every sign-up button on https://pyre-gray.vercel.app opens the console, and the header and footer each have one "Open the app" next to GitHub.
- **2026-12-18 · Seal status API and README badge.** `GET /api/seal?vk=<hash>&min=N` returns the registry record as JSON, and `GET /api/badge?vk=…` returns the same answer as an SVG badge, both read from the registry contract on every request (open CORS, 60 s cache). Each key in the console's registry has a "Copy badge markdown" button. Ceremony 4's key, live: [![pyre key](https://pyre-ceremony.vercel.app/api/badge?vk=74d5f68e0167f2b236685d5524883340c965bf409456dc3d910df53bd1b7f85e&min=2)](https://pyre-ceremony.vercel.app/#/check?q=74d5f68e0167f2b236685d5524883340c965bf409456dc3d910df53bd1b7f85e) [`app/server/seal.js`](app/server/seal.js)
- **2026-12-17 · Ceremony 4 sealed: a second key, made through the live app.** 6 contributions (a phone, a laptop and browsers), beacon ledger 6,297,690 (hash `6aed67bb…`), final key `e28f780f…`, vk `74d5f68e0167f2b2…`, 2 attestations; `is_sealed(vk, 2)` is `true`. Reproduced from public data on this Mac and on a fresh GitHub runner; the final key is on both hosts. [`rehearsal/seal-when-ready.sh`](rehearsal/seal-when-ready.sh)
- **2026-12-17 · A second machine reproduces every sealed key.** A fresh GitHub runner (Linux x64, AMD EPYC) rebuilt ceremony 1's final key `db205c39…` byte for byte from public data; it re-runs on every push and daily. [`rehearsal/reproduce.mjs`](rehearsal/reproduce.mjs), [`.github/workflows/reproduce.yml`](.github/workflows/reproduce.yml)
- **2026-12-17 · Key files on a second host.** Every file the contract names (16 of 16) is also a [release asset](https://github.com/Venkat5599/pyre/releases/tag/zkeys), named by content address and kept in sync by CI; ceremony 1 was reproduced from the mirror alone with the primary store unreachable. [`rehearsal/mirror.mjs`](rehearsal/mirror.mjs)
- **2026-12-17 · One deploy script for testnet and mainnet.** Mainnet needs `--plan` and then `--yes-spend`; the plan checks balances and records each WASM's SHA-256. Rehearsed end to end on testnet. [`rehearsal/deploy.py`](rehearsal/deploy.py)
- **2026-12-17 · Ceremony 4 closed.** 6 contributions, two of them from physical devices (a phone, step 4, and a laptop, step 6, ledger 6,296,920); beacon ledger 6,297,690 committed in [`4de5b1d5…`](https://stellar.expert/explorer/testnet/tx/4de5b1d51d48a9c8abaa75784271600f700d63fd208e83554a947456e732079e). Finalize and attestations follow once that ledger closes.
- **2026-12-17 · Audit any ceremony in your browser.** Each ceremony page re-runs the whole transcript from public data (14 checks for a sealed ceremony, about 4 s) and shows every value it compared. Ceremony 1 passes all of them; ceremony 2, which holds a corrupt key, fails at `zkey verify`. [`app/src/lib/audit.ts`](app/src/lib/audit.ts)
- **2026-12-17 · Passkey signatures checked before they are sent.** The page runs the account contract's own checks (UP and UV flags, challenge, P-256 signature) with WebCrypto and names the failing one. [`app/src/passkey.js`](app/src/passkey.js) `checkAssertion`
- **2026-12-17 · CI.** Contract tests, the 55-mutant check, app tests, type check and build on every push. [`.github/workflows/tests.yml`](.github/workflows/tests.yml)
- **2026-12-17 · Relay limits and large keys.** The fee sponsor pays only within limits read from Stellar; key files upload straight to storage, up to 512 MB. [`app/server/limits.js`](app/server/limits.js)
- **2026-12-17 · First contribution from a physical device.** Ceremony 4, step 4, ledger 6,296,385.
- **2026-12-17 · Console.** Overview, contribute, ceremonies, registry and checker in one app, every figure read from Stellar. https://pyre-ceremony.vercel.app
- **2026-12-17 · Full flow on testnet.** 5 passkey contributions, beacon, `finalize`, `register`, 2 attestations; forged proof accepted by a no-phase-2 verifier and refused by the sealed one. [`rehearsal/TESTNET.md`](rehearsal/TESTNET.md)

## Live status

| Surface | Status | The evidence |
| --- | --- | --- |
| Design + mechanism | Done | [`docs/PITCH.md`](docs/PITCH.md) |
| Protocol spec: MPC, passkey auth, randomness, host functions | Done | [`docs/PROTOCOL.md`](docs/PROTOCOL.md) |
| Trust model, threat model, mainnet prerequisites, recovery | Done | [`docs/SECURITY.md`](docs/SECURITY.md) |
| Field measurement (374 repos scanned; 74 of 77 readable Groth16 keys made by one person; 9 forgeable by anyone) | Done | [`docs/EVIDENCE.md`](docs/EVIDENCE.md), [`experiments/full-scan/`](experiments/full-scan/) |
| Browser contribution, 129,250-constraint circuit | Done: 62.9 s in one Chrome tab | [`experiments/README.md`](experiments/README.md) |
| Real passkey signature verified in a Soroban contract | Done: 5 of 5 tests pass | [`experiments/passkey-on-soroban/`](experiments/passkey-on-soroban/) |
| Verifying keys read from a live mainnet contract | Done | [`experiments/read-keys/mainnet-vk-sample.json`](experiments/read-keys/mainnet-vk-sample.json) |
| **Forgery demonstration on Stellar's own BN254 pairing check: the maker of a one-person key forges a proof of a false statement; a key with no phase 2 is forgeable by anyone; one honest contribution stops both** | Done: 4 of 4 tests pass | [`experiments/forgery-demo/`](experiments/forgery-demo/) |
| Ceremony contract (Soroban): `open`, `contribute`, `commit_beacon`, `fork`, `finalize` with on-chain key checks | Done on testnet | [`contracts/ceremony/`](contracts/ceremony/) |
| Passkey account (`pyre-account`): WebAuthn P-256 checked in `__check_auth` | Done on testnet: a contribution signed through Soroban's real auth path in tests (no mocks), and 8 on testnet from browser passkeys | [`contracts/account/`](contracts/account/) |
| Browser contribution app: passkey, contribution in a worker, fee sponsor, content-addressed key files | Done on testnet: three sealed keys. Ceremony 1 (5 contributions), ceremony 4 (6, two of them from physical devices: a phone and a laptop) and ceremony 9 (a team ceremony run entirely from the console) | https://pyre-ceremony.vercel.app, [`app/`](app/) |
| Transcript audit in the browser | Done: hash chain, `zkey verify`, beacon, final key, verifying-key hash and registry record, re-derived from public data | any ceremony page, [`app/src/lib/audit.ts`](app/src/lib/audit.ts) |
| Console: overview, contribute, start a ceremony, ceremonies, registry, checker | Done; every figure read from Stellar as you look | https://pyre-ceremony.vercel.app |
| A team's own ceremony, run from the browser | Done on testnet: upload a circuit, open with a passkey, invite link, close, verify and finalize, attest; ceremony 9 (a new circuit) went through every step from browsers | https://pyre-ceremony.vercel.app/#/open, [`app/src/open.js`](app/src/open.js) |
| Developer guide | Done: `is_sealed` in a verifier's constructor, snippet deployed on testnet | [`docs/GUIDE.md`](docs/GUIDE.md) |
| CI seal check | Done: GitHub Action, tested daily against the testnet registry | [`check-seal/`](check-seal/) |
| Relay limits | Done: sponsor balance floor, hourly caps read from the sponsor's own Horizon history, no repeat contributor in a ceremony's last 10 steps, proof of work before a new passkey account | [`app/server/limits.js`](app/server/limits.js) |
| Large keys | Done: key files go from the browser straight to storage under their content address, up to 512 MB; a 6 MB file checked against live storage | [`app/server/core.js`](app/server/core.js) `uploadRules` |
| Registry, attestations, checker | Done on testnet: ceremony 1 finalized, registered, 2 attestations; checker reads deployed verifiers | https://pyre-ceremony.vercel.app/check, [`contracts/registry/`](contracts/registry/) |
| Forgery demonstration on testnet | Done: forged proof accepted by a verifier holding a no-phase-2 key, refused by one holding the sealed key; a registry-gated verifier refuses the unsealed key | [`rehearsal/TESTNET.md`](rehearsal/TESTNET.md) |
| Second-machine reproduction | Done: ceremony 1's, 4's and 9's final keys rebuilt byte for byte on a GitHub runner (Linux x64) and on the Mac they were made on; runs on every push and daily | [`.github/workflows/reproduce.yml`](.github/workflows/reproduce.yml) |
| Seal status API and badge | Done: JSON and SVG answers read from the registry on every request | `https://pyre-ceremony.vercel.app/api/seal?vk=<hash>`, [`app/server/seal.js`](app/server/seal.js) |
| Second storage host | Done: 26 of 26 key and circuit files mirrored as release assets, synced by CI. Browsers still read the primary store (GitHub release downloads send no CORS header) | [release `zkeys`](https://github.com/Venkat5599/pyre/releases/tag/zkeys) |
| Tests | 51 contract tests, 18 app tests; each of 55 checks broken on purpose is caught (`scripts/mutate-contracts.py`); all run in CI on every push | [`.github/workflows/tests.yml`](.github/workflows/tests.yml) |
| Mainnet deploy + Pyre's first public ceremony | Ready to deploy: `deploy.py --network mainnet --plan` passes every check except funding (opener about 60 XLM, sponsor about 100). Nothing is on mainnet | [`rehearsal/deploy.py`](rehearsal/deploy.py), [`docs/SECURITY.md`](docs/SECURITY.md#6-mainnet-prerequisites) |

## The 20-second pitch

A private app on Stellar is locked with a master key. Today one developer makes that key alone, so that one person could fake transactions forever. **Pyre lets many people make the key together, each from a browser tab.** Each person mixes in their own randomness and throws it away. As long as one of them was honest, nobody can ever fake a proof. Every step is written to Stellar and signed with the contributor's passkey, so anyone can check that an app's key was made safely, and any contract can refuse a key that was not.

If you don't trust anyone in the list, add your own contribution. Then the key is safe as long as you are.

## Table of contents

- [Updates](#updates)
- [Live status](#live-status)
- [The 20-second pitch](#the-20-second-pitch)
- [What Pyre is NOT](#what-pyre-is-not)
- [The problem I set out to solve](#the-problem-i-set-out-to-solve)
- [How Pyre works](#how-pyre-works)
- [Technical deep dive](#technical-deep-dive)
- [Architecture](#architecture)
- [Where the guarantee is enforced](#where-the-guarantee-is-enforced)
- [Attack → test](#attack--test)
- [Why Stellar is load-bearing](#why-stellar-is-load-bearing)
- [Who uses it](#who-uses-it)
- [Deliverables](#deliverables)
- [Roadmap and acceptance criteria](#roadmap-and-acceptance-criteria)
- [Tech stack](#tech-stack)
- [Documentation](#documentation)
- [License](#license)

## What Pyre is NOT

- **Not a new proof system.** Multi-party key setups are a known practice in cryptography. What Pyre adds is doing it natively on Stellar: an on-chain contribution log, passkey-signed contributors, a key registry other contracts can check, and a checker for verifiers already deployed.
- **Not a privacy app itself.** Pyre holds no funds and sees no user data. It is the seal that makes the private apps people already build safe to trust.
- **Not new cryptography.** The ceremony is the published Groth16 phase-2 protocol (BGM17) run with snarkjs. Pyre adds the on-chain record, passkey authorization, the registry and the checks. Exact protocol: [`docs/PROTOCOL.md`](docs/PROTOCOL.md).
- **Not an auditor of circuits.** A safe key does not make a buggy circuit correct. Pyre answers one question, who could forge a proof, and answers it with a record anyone can re-check.

## The problem I set out to solve

- Groth16 keys come from two stages. Stage one is shared and public. Stage two is per-circuit, and whoever contributes to it alone knows the secret ("toxic waste") that forges proofs.
- Stellar's ZK docs walk builders through a single-contributor setup and then tell them to replace it with a real ceremony before production. There is no Stellar tool to do that, so the walkthrough is what ships.
- We read the contribution list inside every key file the scanned Groth16 repositories ship. 74 of 77 were made by one person, 9 can be forged by anyone (6 skipped the per-circuit step, 3 used only a public beacon), and 67 repositories generated stage one themselves instead of reusing the public files.
- Live contracts often let an admin replace the verifying key later, which undoes any ceremony. The checker flags that too. Method and figures: [`docs/EVIDENCE.md`](docs/EVIDENCE.md).
- The apps at risk are the ones that matter most: privacy pools holding deposits, proof-of-reserve contracts, KYC and eligibility proofs.

## How Pyre works

1. **Open a ceremony.** A team uploads its compiled circuit. Pyre starts from the public stage-one files and writes the circuit hash and the opening key hash to the ceremony contract on Stellar.
2. **Contribute from a browser.** Each contributor's tab downloads the latest key, mixes in fresh randomness in a web worker, and uploads the new key. The randomness is wiped when the tab closes.
3. **Sign it with a passkey.** Each contributor has a passkey smart account. The contract calls `require_auth` on it for the exact previous and new key hashes; the account checks the device's WebAuthn signature with Stellar's native secp256r1 host function. The contract only accepts a contribution that builds on the current head.
4. **Seal it with a Stellar ledger.** Closing the ceremony and naming a future ledger N happen in one call. After N closes, its header hash is applied with `snarkjs zkey beacon` (2¹⁰ iterated hashes) as the final step. Anyone can reproduce it byte for byte.
5. **Register and attest.** `finalize` checks the key's points and computes the key hash on chain; the registry copies that record from the ceremony contract. Anyone who re-runs the transcript verification can attest to it on-chain. Any app contract can refuse a key that is not registered or not attested.
6. **Check any deployed app.** Paste a contract ID into the checker. It reads the contract's verifying key from the chain and says whether a Pyre ceremony produced it, with how many contributors, whether stage one was public, whether phase 2 was skipped entirely (delta = gamma, the exploited mistake), and whether an admin can still swap the key.

## Technical deep dive

### One contribution, end to end

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser tab
    participant W as Worker (snarkjs)
    participant R as Relay (fee sponsor)
    participant S as Blob storage
    participant C as pyre-ceremony
    participant A as pyre-account
    B->>C: simulate ceremony(id): head, circuit_hash, ptau_hash
    B->>S: GET zkeys/cid(head).zkey, circuit.r1cs, stage1.ptau
    B->>B: SHA-256 of each file == the hash on chain, else stop
    B->>W: prev key, r1cs, ptau, typed text
    W->>W: zkey verify prev, 64 random bytes, zkey contribute, zero the bytes
    W-->>B: new key (the randomness never leaves)
    B->>R: /api/blob: token for zkeys/cid(new).zkey, exact size, no overwrite
    B->>S: PUT the new key, read it back, hash must match
    B->>R: /api/prepare (account, prevHash, newHash, cid)
    R->>S: GET the stored file, SHA-256 == newHash, starts with "zkey"
    R->>C: simulate contribute(id, account, prev, new, cid)
    R-->>B: the single auth entry, expiring in 60 ledgers
    B->>B: assert the entry authorizes exactly this call, payload = SHA-256(HashIdPreimage)
    B->>B: passkey signs with challenge = payload, run __check_auth's checks locally
    B->>R: /api/submit (entry, WebAuthn signature)
    R->>C: invokeHostFunction, paid and signed by the sponsor only
    C->>A: require_auth_for_args(id, prev, new, cid) → __check_auth
    A->>A: UP and UV flags, challenge == payload, secp256r1_verify
    C->>C: prev == head, open, new != prev → append step, head = new
```

### What the chain stores

| Record | Fields | Written by |
| --- | --- | --- |
| `Ceremony` | `opener, circuit_hash, ptau_hash, curve, min_contributors, delay, head, count, parent, base, beacon_ledger, opened_ledger` | `open`, `fork`, `contribute`, `commit_beacon` |
| `Step` (per index) | `contributor, prev_hash, new_hash, file_cid, ledger` | `contribute` |
| `Final` | `vk_hash, final_hash, final_cid, beacon_hash, ledger` | `finalize` (opener, once, after the beacon ledger) |
| `Record` (registry) | the ceremony's fields copied from the ceremony contract, plus `contributors, attestations, registered_ledger` | `register` (anyone), `attest` (each attester once) |

A fork stores only its own steps: `step(id, i)` and `hash_at(id, i)` walk to the parent for `i <= base`, so one hash chain runs from the first key to the head across forks. There is no admin key and no upgrade path in any contract.

### What a passkey signs

The contract calls `contributor.require_auth_for_args((id, prev_hash, new_hash, file_cid))`. Soroban turns that into an authorization entry, and the 32 bytes the passkey signs are

```
payload = SHA-256( HashIdPreimage::SorobanAuthorization {
            network_id = SHA-256(network passphrase),
            nonce, signature_expiration_ledger,
            invocation = contribute(id, account, prev_hash, new_hash, file_cid) } )
```

The browser rebuilds this payload itself from the entry the relay returns, after checking the entry names this ceremony contract, this function, these exact arguments and no sub-invocations. The payload is the WebAuthn challenge, so a signature for one key cannot authorize another, and the host's nonce stops replays. `pyre-account.__check_auth` then requires the UP and UV flag bits in `authenticatorData[32]`, exactly one `"type":"webauthn.get"` and exactly one `"challenge":"<base64url(payload)>"` in `clientDataJSON`, and `secp256r1_verify(pk, SHA-256(authenticatorData ‖ SHA-256(clientDataJSON)), r‖s)` with `s` in low form.

### Why delta = gamma means anyone can forge

Groth16 accepts a proof (A, B, C) for public input x when

```
e(A, B) = e(α, β) · e(L(x), γ) · e(C, δ)        L(x) = IC₀ + Σ xᵢ·ICᵢ
```

A key straight out of `snarkjs groth16 setup`, before any phase-2 contribution, has γ = δ = g₂, the G2 generator (checked on the rehearsal's `k0.zkey`). Then for any x and any scalar b:

```
A = α,   B = β + b·g₂,   C = b·α − L(x)
e(α, β + b·g₂) = e(α, β)·e(b·α, g₂) = e(α, β)·e(L(x) + C, g₂)   ✓
```

That is a valid proof of a false statement, built from the public key alone. One phase-2 contribution replaces δ with δ·s for a secret s that nobody keeps, and the identity no longer closes. The checker flags δ = γ; [`experiments/forgery-demo/`](experiments/forgery-demo/) runs this against Stellar's BN254 pairing check, and the testnet run sent it as real transactions ([`rehearsal/TESTNET.md`](rehearsal/TESTNET.md)).

### Formats

- **Key file names.** `zkeys/<cid>.zkey` where `cid` is the CIDv1 of the file's SHA-256: bytes `0x01 0x55 0x12 0x20 ‖ digest` (version 1, raw codec, sha2-256, 32 bytes), base32 lowercase with multibase prefix `b`, so every name starts `bafkrei`. The contract stores the CID; storage can be swapped for any content-addressed host without changing a record.
- **Verifying key bytes** (what `vk_hash` hashes): `α` G1 ‖ `β` ‖ `γ` ‖ `δ` G2 ‖ `IC₀…ICₙ` G1, big-endian field elements, G1 = x‖y (64 bytes on BN254), G2 = x.c1‖x.c0‖y.c1‖y.c0 (128 bytes). `finalize` checks the layout, refuses zero points and δ = γ, checks every G1 point on the curve (BLS12-381: G1 and G2 on curve and in the subgroup), and computes `vk_hash = SHA-256(bytes)` itself.
- **Beacon.** `snarkjs zkey beacon <head> <final> "stellar ledger <N>" <header hash of N> 10`: 2¹⁰ iterations of SHA-256 seeded by a ledger hash nobody knew when the last contribution was fixed (`commit_beacon` requires N ≥ current + `delay`).

### What the relay will pay for

The sponsor signs only as the transaction source. It deploys a `pyre-account` at an address derived from its own key and `SHA-256("pyre-account:" ‖ credential id)` after a 22-bit proof-of-work stamp, and relays only `contribute` on the configured ceremony with an auth entry for exactly the submitted arguments. It refuses below an XLM floor, above hourly caps it counts from its own Horizon history, and for an account already in the ceremony's last 10 steps. Upload tokens cover one path, one size, no overwrite, 10 minutes. ([`app/server/core.js`](app/server/core.js), [`app/server/limits.js`](app/server/limits.js))

### Auditing a ceremony

Every ceremony page has **Verify it yourself**, the same procedure as `node rehearsal/ceremony.mjs check <id>`, run in the visitor's browser:

1. `ceremony(id)` and `final_of(id)` from the contract
2. circuit and stage-one files hash to `circuit_hash` and `ptau_hash`
3. the first key hashes to `hash_at(0)`
4. for each step: `prev_hash` is the previous key, `file_cid` is the content address of `new_hash`, and the stored file hashes to `new_hash`
5. the last step is `head`
6. `snarkjs zkey verify` on the head, which re-checks every contribution in the key's history against the circuit and stage one
7. ledger N's header hash from Horizon equals the recorded `beacon_hash`
8. head + beacon = the final key, byte for byte equal to `final_hash` and to the stored final file
9. the exported verifying key, encoded as above, hashes to `vk_hash`
10. the registry record matches

## Architecture

| Component | What it does |
| --- | --- |
| `pyre-ceremony` (Soroban) | Ordered, append-only contribution log per ceremony. Authorizes contributors through their passkey accounts (`require_auth_for_args`), enforces the previous-hash chain, the close window, the committed beacon ledger, `fork` for recovery, and `finalize` with on-chain key checks. |
| `pyre-account` (Soroban) | One passkey per account: `__check_auth` verifies the WebAuthn assertion with `secp256r1_verify`. Deployed by the relay at a deterministic address. |
| `pyre-registry` (Soroban) | Fixed at deploy to one ceremony contract. Copies a finalized key's record from it (the ceremony contract already checked the points and computed the key hash), stores the attesters, and answers `is_sealed(vk_hash, min)` for any contract that gates on it. |
| Console (web) | Overview, contribute, ceremonies, registry and checker, read live from Stellar. Verifies the previous step, runs the stage-two contribution in a worker, uploads the key under its content address, signs with the passkey; audits any ceremony in the visitor's browser. |
| Relay (Vercel functions) | Pays fees only: deploys passkey accounts and submits checked `contribute` calls, within limits read from Stellar. |
| Transcript verification | `snarkjs zkey verify` plus the beacon step, re-run by anyone from the public files and the on-chain log. Pyre does not reimplement it. |
| Checker (web) | Reads a deployed verifier's key over Stellar RPC and matches it against the registry. |

**What runs where.** The chain enforces order, signatures, no backdating and the beacon. The heavy math (checking each key really extends the last one) is re-run by anyone with snarkjs and recorded as on-chain attestations, because it is far too large for a contract. Trust and threat model: [`docs/SECURITY.md`](docs/SECURITY.md). Both halves are public, so neither has to be trusted.

## Where the guarantee is enforced

| Guarantee | Enforced by | Test |
| --- | --- | --- |
| A contribution must build on the previous one | `pyre-ceremony` previous-hash check | `a_stale_previous_hash_is_refused`; refused on testnet |
| Each contribution is authorized by the device that made it | `require_auth` on the contributor's passkey smart account (secp256r1) | contract side: `a_contribution_without_the_contributors_authorization_is_refused`, `an_authorization_for_one_key_cannot_be_used_for_another`; account: `a_passkey_account_contributes_to_a_real_ceremony_without_mocked_auth`, `a_different_device_is_refused`, `an_assertion_without_user_verification_is_refused` |
| Nothing can be added after the ceremony closes | `pyre-ceremony` window check | `a_contribution_after_commit_beacon_is_refused`; refused on testnet |
| The final beacon was unknowable at close | beacon ledger committed before close | `commit_beacon_with_a_ledger_too_soon_is_refused` |
| Every key extends the last one correctly | client check before each contribution + public `snarkjs zkey verify` + attestations | on testnet: a corrupt key recorded on chain was refused by the browser and by `ceremony.mjs check` |
| The registered key is the one submitted | key points checked and key hash computed on chain by `finalize`; the registry copies every field from the ceremony contract | `finalize_records_a_real_bn254_key_and_computes_its_hash_on_chain`, `a_finalized_key_registers_with_every_field_read_from_the_ceremony` |
| A contract can refuse an unregistered key | `pyre-registry` `is_sealed(vk_hash, min_attestations)` | `an_app_gated_on_the_registry_refuses_a_key_with_no_seal`; refused on testnet |

## Attack → test

| The abuse | What answers it |
| --- | --- |
| Insert a contribution that skips the previous key | previous-hash check refuses it (`a_stale_previous_hash_is_refused`) |
| Replay one passkey signature on a different key | the signature covers the key hashes and file, so it fails (`an_authorization_for_one_key_cannot_be_used_for_another`) |
| Slip in a contribution after closing | window check refuses it (`a_contribution_after_commit_beacon_is_refused`) |
| Pick the beacon after seeing the final key | beacon ledger must be committed before close, at least `delay` ledgers ahead (`commit_beacon_with_a_ledger_too_soon_is_refused`) |
| Register a key that the ceremony did not produce | only the opener can `finalize`, only after the beacon ledger; the registry takes the key only from the ceremony contract; attesters re-run the transcript and refuse to attest on a mismatch (`ceremony.mjs attest`) |
| One person poses as many contributors | does not break safety: one honest contributor is enough, and anyone can add their own (documented, by design) |
| Coordinator censors a contributor or withholds a file | `contribute` is permissionless through any RPC; files are content-addressed; `fork` continues from the last valid step (`fork_from_a_past_index_continues_from_that_key`) |
| Key with no phase-2 step (delta = gamma) used to forge a proof | `forged_proof_of_a_false_statement_passes_on_a_key_with_no_phase_2` shows the attack passes Stellar's pairing check; `the_same_forgery_fails_after_one_honest_contribution` shows one honest contribution stops it; the checker flags delta = gamma |

## Why Stellar is load-bearing

| Stellar feature | Host function / mechanism | Protocol | What it does for Pyre |
| --- | --- | --- | --- |
| Passkeys checked in contracts | `verify_sig_ecdsa_secp256r1` inside the passkey account's `__check_auth` | 21 | contributors sign with a fingerprint, no wallet or seed phrase |
| Built-in authorization | `require_auth_for_args`, host-managed nonces | base | each signature covers the exact hashes and cannot be replayed |
| Ledger order | `get_ledger_sequence` | base | no contribution can be backdated; the beacon ledger is fixed ahead of time |
| Key validation on-chain | `bls12_381_g1_is_on_curve`, `bls12_381_g2_is_on_curve`, subgroup checks; `bn254_g1_is_on_curve` | 22; 26 | the registry rejects malformed keys |
| Hashing | `compute_hash_sha256` | base | the registry computes the key hash itself |
| The proofs the seal protects | `bls12_381_multi_pairing_check` / `bn254_multi_pairing_check`, `bn254_g1_add`, `bn254_g1_mul`, Poseidon/Poseidon2 | 22 / 25 (BN254 MSM and field ops: 26) | apps verify with Stellar's own host functions; Pyre writes no verifier |

A Soroban app can call the registry at setup and refuse a key that one person made. A transcript on a website cannot be read by a contract. Full mapping: [`docs/PROTOCOL.md`](docs/PROTOCOL.md#8-stellar-host-functions-used).

## Who uses it

- Every Groth16 team on Stellar: privacy pools, private payments, proof of reserves, age, KYC and eligibility proofs. Two public Stellar ZK build fields alone held 225 Circom projects with public code.
- Teams heading to mainnet, who need a ceremony before real money arrives.
- Users and reviewers who want to check an app before trusting it: the checker answers in one paste.

The first sealed key is Pyre's own public ceremony, open to anyone, so the launch depends on no other team. Ceremonies for live apps follow it.

## Deliverables

The next 15 days, from what is built now. Each is done only when its evidence is public.

| # | Days | Ships | Status | Evidence |
| --- | --- | --- | --- | --- |
| 1 | 1–4 | A team opens and runs its own ceremony from the console with a passkey; developer guide for `is_sealed` in Rust | **Done** (2026-12-18) | Ceremony 9, a new circuit, opened, contributed to, closed, finalized and attested from browsers on testnet; `is_sealed(vk e2e5b161…, 1)` is `true`; final key reproduced on 2 machines. Guide code deployed on testnet: accepted for a sealed key, refused for an unsealed one. [`app/src/pages/open.tsx`](app/src/pages/open.tsx), [`docs/GUIDE.md`](docs/GUIDE.md) |
| 2 | 5–8 | A real-size circuit (about 65,000 constraints), contribution times measured on a phone and a laptop | Next | |
| 3 | 9–11 | Mainnet deploy and Pyre's first public ceremony | Planned; needs about 160 XLM of funding | [`rehearsal/deploy.py`](rehearsal/deploy.py) |
| 4 | 12–15 | Real users: first on my own Stellar projects, then 2+ outside ZK teams and 15+ contributors who aren't me | Planned | |

## Roadmap and acceptance criteria

Each week is done only when every criterion below is met and its evidence is public.

| Week | Ships | Accepted when |
| --- | --- | --- |
| 1 | `pyre-ceremony` contract | `cargo test` passes for: in-order accept, stale `prev_hash` refused, contribution without the contributor's authorization refused, contribution after `commit_beacon` refused, `commit_beacon` before `min_contributors` or with `N < current + delay` refused, `fork` from a past index; contract on testnet with 3 contributions visible in an explorer |
| 2 | Browser contribution app | 5 testnet contributions from at least 2 device types with platform passkeys; the client refuses to build on a tampered previous key; a network-capture test shows the contribution secret never leaves the worker; `snarkjs zkey verify` passes on the resulting chain |
| 3 | `pyre-registry`, attestations, check page | check page flags delta = gamma; registry rejects an off-curve key point and stores an on-chain-computed key hash; `attest` requires the attester's authorization; check page returns "sealed, N contributors, A attestations" for the rehearsal key and "no seal" for a single-person key |
| 4 | Mainnet + first public ceremony | every prerequisite in [`docs/SECURITY.md`](docs/SECURITY.md#6-mainnet-prerequisites) met; immutable contracts deployed; ceremony closed with a committed beacon ledger; final key reproduced byte-for-byte on 2 independent machines; at least 2 attestations; check page shows the seal |

## Tech stack

Soroban (Rust) for the ceremony, registry and account contracts · snarkjs for stage-two contributions, the beacon and transcript checks · React, Tailwind and Base UI for the console (on the shadcnstore dashboard template) · Vercel functions and Blob for the relay and key files · a passkey account contract (`pyre-account`, one WebAuthn signer) verified with Stellar's native secp256r1 host function · a fee sponsor that pays for account deploys and contributions · Stellar RPC for reads · content-addressed storage for key files · a static web client.

## Documentation

| Doc | Read it for |
| --- | --- |
| [`docs/PITCH.md`](docs/PITCH.md) | The full technical pitch: mechanism, demo, risks |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | The exact MPC, passkey authorization, randomness and Stellar host functions |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Guarantee, assumptions, trust and threat models, coordinator limits, mainnet prerequisites, recovery |
| [`docs/EVIDENCE.md`](docs/EVIDENCE.md) | Every figure in this README with its source and how to re-derive it |
| [`experiments/README.md`](experiments/README.md) | The three day-one checks and their real outputs |
| [`scripts/scan-setups.py`](scripts/scan-setups.py) | Repo scan for setup scripts and key files |

## License

MIT, see [`LICENSE`](LICENSE).

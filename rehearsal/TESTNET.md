# Testnet run 2: the whole product

Everything below ran on Stellar testnet (protocol 30) on 2026-12-17, with real key files, real passkey signatures and real transactions. `evidence-testnet.json` lists every transaction, read back from Horizon by `collect_evidence.py`.

| Contract | Address |
| --- | --- |
| `pyre-ceremony` | [`CDGE3H…VVXGU5`](https://stellar.expert/explorer/testnet/contract/CDGE3HXYSWTETIAV4B5LQQERWGGUWCAJHTXVGK7H3MPYYNKIO3VVXGU5) |
| `pyre-registry` (fixed to that ceremony contract) | [`CBSAUR…3W7ZVO`](https://stellar.expert/explorer/testnet/contract/CBSAURTOGT3VASQGYBJOMZHXTCCFQCRVKCBQTASGR52HYZK3LP3W7ZVO) |
| `pyre-account` WASM (deployed once per passkey) | `c58d7d0a1f52d2c9…` |
| Demo verifier, sealed key, gated on 2 attestations | [`CCJNOS…5UF4GR`](https://stellar.expert/explorer/testnet/contract/CCJNOSBMNMK2FN3PYO27UJXKDA3PCRZ7AT7KCPRQLPB3R34IWR5UF4GR) |
| Demo verifier, key with no phase 2 | [`CCRC6F…R67P73`](https://stellar.expert/explorer/testnet/contract/CCRC6FBNJMTHN3OWRRAXTUKDKKMSVQVIGRKRNPFVMJBTOI7PNZR67P73) |

Web app: https://pyre-ceremony.vercel.app (contribute) and https://pyre-ceremony.vercel.app/check (checker). Sponsor account (pays fees and account deploys): `GCYK6YJXDUNY4JA7O2AANUUH44W32NETLSSHWEVAMC5JXNSAV7DD4LX5`.

## Ceremony 1: five passkey contributions, sealed and attested

Five contributions from the web app, each from a new passkey on a Chrome virtual authenticator (three platform, two roaming/USB). Each passkey got its own `pyre-account` contract; the sponsor paid every fee. The contributor recorded on chain is the passkey account, and the account holds the browser's P-256 key.

| Step | Transaction |
| --- | --- |
| contribution 1 | [`2b8e3436…`](https://stellar.expert/explorer/testnet/tx/2b8e343607e1970edc13b50a03fa2fd8a1f0df1e9009e7ed9637cdf70347dff8) |
| contribution 2 | [`cf8f0d31…`](https://stellar.expert/explorer/testnet/tx/cf8f0d31437a091bca11a8767c2e9c1547f6a84304fb095c1b53bc62ecd0dc11) |
| contribution 3 | [`da5658e2…`](https://stellar.expert/explorer/testnet/tx/da5658e29c2068373de5f56c69bf74460d8b72bec801c0cf38024a65a72a818d) |
| contribution 4 | [`26feb731…`](https://stellar.expert/explorer/testnet/tx/26feb731328ef26dfa1ffca62b459e029e21721708c090c08cda0ba2cf34c366) |
| contribution 5 | [`2d3f3707…`](https://stellar.expert/explorer/testnet/tx/2d3f37071932cc6abcded5951dc1a3e45502166f2410fb5d823d988d742eee7f) |
| `commit_beacon` at ledger 6295855 (70 ledgers ahead) | [`cf26facb…`](https://stellar.expert/explorer/testnet/tx/cf26facbac9b8c314a2104d853d1119f0425dd40b331b834b613f5a458247e96) |
| `finalize`: key points checked on chain, vk hash `f7e5eb66…` computed on chain | [`95066ca5…`](https://stellar.expert/explorer/testnet/tx/95066ca56ffd54ef5a0a95bccaeeb9aa58d8bf482b1f4321fef1b5086675d257) |
| `register` in the registry | [`f9112174…`](https://stellar.expert/explorer/testnet/tx/f9112174355ca4979d0ef7dbc50197cafb23c2b8253151a6e71b2e965c75fafe) |
| attestation 1 (re-ran everything from a fresh download) | [`43597a4a…`](https://stellar.expert/explorer/testnet/tx/43597a4aeac0c58d5b9f1e3415c9b92cfb299bc4a279d1870f02dba0cffbb49d) |
| attestation 2 (same, again from scratch) | [`09037151…`](https://stellar.expert/explorer/testnet/tx/09037151e5336f68d1ececd22aef4560bf3f8bb8c9037e4b684ef33092c8517a) |

`node ceremony.mjs finalize 1` and each `attest` run download every key file, check each against its on-chain hash and the previous step, run `snarkjs zkey verify` on the chain, fetch ledger 6295855's hash from Horizon (`b9e5816c…`), apply it as the beacon (2¹⁰ iterations) and verify the final key. All three runs produced the same final key (`db205c39…`) byte for byte. `is_sealed(f7e5eb66…, 2)` now returns `true`.

## The forgery demonstration on chain

| Call | Result | Transaction |
| --- | --- | --- |
| honest proof (3² = 9) on the sealed key | `true` | [`d4c35d7e…`](https://stellar.expert/explorer/testnet/tx/d4c35d7eea47720e9f7605474baf7608a4c46eed85ee2be1c590b78ce7d6220b) |
| forged proof that 5 has a square root, on the key with no phase 2 | `true`: the attack works | [`aac2cd13…`](https://stellar.expert/explorer/testnet/tx/aac2cd13ad9fe673a978d74e5effc5b7d2dce868e8c2a0ad5640746777cad14d) |
| the same forgery recipe on the sealed key | `false` | [`1f0753ff…`](https://stellar.expert/explorer/testnet/tx/1f0753ff5768427b72a4524d80178e3ac3c0a7cde48a50c53b10b1157e91c2d3) |
| deploying the registry-gated verifier with the no-phase-2 key | refused by its constructor, `Error(Contract, #1)` | none: refused in simulation |

## Refusals and recovery

| What was tried | What happened |
| --- | --- |
| The page was served a modified copy of the current key | refused at the first stage: "the downloaded key does not match the head recorded on Stellar"; nothing uploaded or signed |
| Ceremony 2: a corrupt key file whose hash *was* recorded on chain ([`4c4a6da2…`](https://stellar.expert/explorer/testnet/tx/4c4a6da25a013c001090ee1c17e0e6f206daf56c17b10bd870e710cd1cb6f88d); the contract cannot check key contents) | the browser downloaded it, the hash matched, and the worker's `zkey verify` refused to build on it; `ceremony.mjs check 2` also fails |
| Recovery: `fork(2, 0)` by a different account | ceremony 3 opened from the last good key [`6959cbb1…`](https://stellar.expert/explorer/testnet/tx/6959cbb1a8011bac3a49af4d77bb50276144dc7db53a7da8b79fe7a3f33eed1b); a passkey contribution on it succeeded [`7080f96d…`](https://stellar.expert/explorer/testnet/tx/7080f96d8b97296db9751414d05dbdfb9fc4cddc2a29169f00c5f731c7eb6cc5) |
| Same `attest` twice from one account | refused (`AlreadyAttested`) |

## What the page sends

Every contribution ran with a recorder wrapping `fetch`, `XMLHttpRequest`, `sendBeacon` and `WebSocket`. In every run the page sent RPC only read calls (`simulateTransaction`, `getLatestLedger`), uploaded exactly the new key file (its SHA-256 equals the new key hash), and sent the API only the passkey's public key and credential id, the contribution's hashes and CID, the auth entry and the WebAuthn signature. The randomness is created inside the worker and never posted out of it.

## Live ceremony

Ceremony 4 is open on the deployed app (minimum 3 contributions, beacon delay 720 ledgers). Two contributions so far went through the deployed Vercel functions: [`1dbfc165…`](https://stellar.expert/explorer/testnet/tx/1dbfc1650fea572f641df3499587073ae2c4b9f61f697d0f06be72fd87f84153), [`a9035293…`](https://stellar.expert/explorer/testnet/tx/a9035293c45e48e07a8d770cd645b029ded0b055fd487fbe700f6ddfcf87165e).

## Since run 2

- **Ceremony 4 sealed.** Beacon ledger 6,297,690 (hash `6aed67bbc4ad…`); final key `e28f780f4976…`; vk_hash `74d5f68e0167f2b236685d5524883340c965bf409456dc3d910df53bd1b7f85e`; attested by alice and bob (bob: [`e33b63ba…`](https://stellar.expert/explorer/testnet/tx/e33b63ba19a5c04c871dcb105c318c60a3b8be1a0de9f0f0df871486a6f3e65e)). `seal-when-ready.sh` waited for the ledger and ran finalize, register and both attestations unattended; each step re-checked all 6 key files and `zkey verify` first.
- **Real devices.** Every passkey in ceremony 1 was a Chrome virtual authenticator. Ceremony 4 has two from physical devices: a phone (step 4, account `CCLMX2…MMOQI`, ledger 6,296,385) and a laptop (step 6, account `CBM3LC…LJ2VQ`, ledger 6,296,920). The laptop's first attempt stopped at signing with no trace, which is why the page now checks a signature before sending it and the relay logs refusals.
- **Independent machines.** Done: ceremonies 1 and 4 are reproduced byte for byte by `rehearsal/reproduce.mjs` on a fresh GitHub runner (Linux x64) on every push and daily, as well as on the Mac that made them.
- **Storage.** Done: every key file the contract names is in the Vercel Blob store and in the GitHub release `zkeys`, both named by content address; CI fails if the mirror misses one.

## Not covered yet

- **Mainnet.** `rehearsal/deploy.py --network mainnet --plan` passes every check except funding. Nothing is deployed on mainnet.
- **Relay limits** (added after this run): a balance floor, hourly caps, no repeat contributor within a ceremony's last 10 steps, and proof of work per new passkey. The caps are global, so a flood of new passkeys can use up an hour's budget for everyone; that is the trade for needing no database.
- **Key size** (added after this run): uploads now go from the browser straight to storage, up to 512 MB, so larger circuits fit. This run still used the 1-constraint circuit.

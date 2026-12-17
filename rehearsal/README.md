# Testnet rehearsal: ceremony contract

> Run 1, the ceremony contract on its own (first contract version). The full product on testnet, with passkeys, the web app, the registry and the forgery on chain, is [`TESTNET.md`](TESTNET.md).

The first run of `pyre-ceremony` on Stellar testnet, with real key files. Every hash below is the SHA-256 of a real snarkjs `.zkey`, and every key file is in [`keys/`](keys/), so anyone can re-check the whole chain.

| | |
| --- | --- |
| Contract | [`CBHSOUT44TWB2ID5LSHZ3H33YBNYGYDYMM3K7FXJONF4Y2JNHASNLX2G`](https://stellar.expert/explorer/testnet/contract/CBHSOUT44TWB2ID5LSHZ3H33YBNYGYDYMM3K7FXJONF4Y2JNHASNLX2G) |
| Ceremony | id 1, BN254, `min_contributors` 3, `delay` 12 ledgers |
| Circuit | [`circuit.circom`](circuit.circom), the 1-constraint circuit from the forgery demonstration |
| Stage one | public perpetual powers of tau `ppot_0080_08.ptau`, sha256 `5c411c13…48f6` |
| Run record | [`run.json`](run.json) |

## What happened on chain

| Step | Result | Transaction |
| --- | --- | --- |
| Upload WASM | ok | [`87300c49…`](https://stellar.expert/explorer/testnet/tx/87300c49d376dd11b8091ac861bbe1d8e50d88311df24e610a02478033b32a3c) |
| Deploy (no admin, no upgrade function) | ok | [`ca079b27…`](https://stellar.expert/explorer/testnet/tx/ca079b27cb89189c1e3f3a3118e471c9f4079a1584fd1584d897c985e615257b) |
| `open` at k0 `1974d336…fe8c` | ceremony 1 | [`b18c922c…`](https://stellar.expert/explorer/testnet/tx/b18c922cc0bc79f2c8680e7c829efd69f3f760aaffb2e89b2e7f80e1334005cd) |
| `contribute` 1 (alice): k0 → `d1417636…086a` | index 1 | [`461469b5…`](https://stellar.expert/explorer/testnet/tx/461469b5ab3711f5c347e3dca77096b0bdfa997642c0d0be9fc96d7eef49b6a4) |
| `contribute` 2 (bob): → `7fd08f1b…1b52` | index 2 | [`1ab042d9…`](https://stellar.expert/explorer/testnet/tx/1ab042d97f98544bb1a0cd0dd12d6b2a807b9572f84a971a1445d5f2c5c35927) |
| `contribute` 3 (carol): → `774cf99f…4ceb` | index 3 | [`2c2ec9b9…`](https://stellar.expert/explorer/testnet/tx/2c2ec9b925b511392f1dfd7c1fcee897c95b1bc308e6397fced1d30c178c143a) |
| A contribution built on k0 after step 3 | refused, `StaleHead` (#3) | none: refused in simulation against the live contract |
| `commit_beacon` at ledger 6295210 | closed | [`8ac42703…`](https://stellar.expert/explorer/testnet/tx/8ac427034c807a58fea885462095c58c0adc302b52caf4f0a59ce4dd31e91ec4) |
| A contribution after the close | refused, `Closed` (#2) | none: refused in simulation |

## After the close (off chain, reproducible)

- Ledger 6295210's header hash, read from Horizon: `dd0135efb26fb7c0d7c706a530302ff11ef8a87878a49a4b121fcc119d41469f`.
- `snarkjs zkey beacon` with that hash and 2¹⁰ iterations on k3 gives `keys/final.zkey`, sha256 `f6d08631…6286`. Running it a second time gave the same bytes.
- `snarkjs zkey verify` on the whole chain (public ptau → k0 → 3 contributions → beacon): `ZKey Ok!`.

## What this run does not cover yet

- The contributors are plain testnet accounts. Passkey smart accounts and browser contributions are the next phase.
- Key files are named by a raw CIDv1 of their bytes but are not pinned to IPFS yet; they live in this folder.
- `finalize`, the registry and attestations come later. The contract records the beacon ledger; the final key is checked off chain, as `docs/PROTOCOL.md` §6 describes.

## Re-run it

```sh
cd ../contracts && cargo test && stellar contract build
cd ../rehearsal && npm ci
curl -sO https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/ppot_0080_08.ptau
for n in opener alice bob carol; do stellar keys generate pyre-$n --network testnet --fund; done
python3 run.py
```

To check this run without re-running it: `node keys.mjs verify` re-verifies the committed key files, and `stellar contract invoke --network testnet --id <contract> --source <any> --send no -- step --id 1 --index 2` reads any step back from chain.

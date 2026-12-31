# Developer guide: get a sealed key, and make your verifier refuse any other

Pyre's registry contract answers one question for any Groth16 verifying key: did this key come out of a finished Pyre ceremony, and how many people have independently re-run that ceremony and attested to it?

```rust
fn is_sealed(env: Env, vk_hash: BytesN<32>, min_attestations: u32) -> bool
```

This guide covers the three steps: run a ceremony for your circuit, gate your verifier on `is_sealed`, and check it from CI. Everything here runs on Stellar testnet today. The verifier code below is the contract in [`contracts/verifier/`](../contracts/verifier/), which is deployed and tested on testnet.

| | Testnet |
| --- | --- |
| Ceremony contract | `CDGE3HXYSWTETIAV4B5LQQERWGGUWCAJHTXVGK7H3MPYYNKIO3VVXGU5` |
| Registry contract | `CBSAURTOGT3VASQGYBJOMZHXTCCFQCRVKCBQTASGR52HYZK3LP3W7ZVO` |
| Console | https://pyre-ceremony.vercel.app |

## 1. Run a ceremony for your circuit

1. Compile your circuit with circom: `circom circuit.circom --r1cs`. Pyre's contracts verify BN254 (circom's default `bn128`), and the console accepts circuits up to 2^16 constraints for now.
2. Open **Start a ceremony** in the console and choose your `.r1cs`. Your browser reads the circuit, downloads the matching public stage-one file from the PSE perpetual powers-of-tau series (checked against its hash), and makes the first key in a worker. The first key holds no secret.
3. Set the minimum number of contributions and the beacon delay, then open. A passkey on your device becomes the ceremony's opener; Pyre pays the fee. The circuit and first key are stored under their content addresses, and the contract records their hashes.
4. Share the invite link (`/#/contribute?c=<id>`). Each contribution takes about 20 seconds in a browser and makes the key safer: it is secure if any one contributor was honest.
5. When enough people have contributed, press **Close with a beacon** on the ceremony's page. The contract fixes a ledger at least `delay` ledgers ahead, so nobody knows its hash when the last contribution lands.
6. After that ledger closes, press **Verify and finalize**. Your browser re-runs every step, applies the ledger's hash as the beacon, stores the final key, and records it; the registry entry is added in the same step. You get the key's hash, `vk_hash`.
7. Ask people outside your team to open the ceremony's page and press **Verify and attest**. Each attestation is a passkey account saying "I re-ran this ceremony and got this key", recorded once per account.

Export the final key for your prover with snarkjs as usual (`snarkjs zkey export verificationkey final.zkey vk.json`). The final `.zkey` is linked from the ceremony's page.

## 2. Gate your verifier on the registry

Hash your verifying key exactly the way the ceremony contract does: `alpha` (G1) ‖ `beta` ‖ `gamma` ‖ `delta` (G2) ‖ `IC[0..n]` (G1), each point in Soroban's big-endian encoding, then SHA-256. Check it once, in the constructor, and never allow the key to change afterwards.

```rust
use soroban_sdk::{contract, contractclient, contracterror, contractimpl, contracttype,
    panic_with_error, symbol_short, Address, Bytes, BytesN, Env, Vec};

#[contracttype]
#[derive(Clone)]
pub struct VerificationKey {
    pub alpha: BytesN<64>,
    pub beta: BytesN<128>,
    pub gamma: BytesN<128>,
    pub delta: BytesN<128>,
    pub ic: Vec<BytesN<64>>,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    UnsealedKey = 1,
}

#[contractclient(name = "RegistryClient")]
pub trait Registry {
    fn is_sealed(env: Env, vk_hash: BytesN<32>, min_attestations: u32) -> bool;
}

/// The key's bytes as pyre-ceremony hashes them: alpha|beta|gamma|delta|ic...
pub fn key_bytes(env: &Env, vk: &VerificationKey) -> Bytes {
    let mut b = Bytes::new(env);
    b.append(&vk.alpha.clone().into());
    b.append(&vk.beta.clone().into());
    b.append(&vk.gamma.clone().into());
    b.append(&vk.delta.clone().into());
    for p in vk.ic.iter() {
        b.append(&p.into());
    }
    b
}

#[contract]
pub struct MyVerifier;

#[contractimpl]
impl MyVerifier {
    pub fn __constructor(env: Env, vk: VerificationKey, registry: Address, min_attestations: u32) {
        let h: BytesN<32> = env.crypto().sha256(&key_bytes(&env, &vk)).into();
        if !RegistryClient::new(&env, &registry).is_sealed(&h, &min_attestations) {
            panic_with_error!(&env, Error::UnsealedKey);
        }
        env.storage().instance().set(&symbol_short!("vk"), &vk);
    }

    // verify(proof, inputs): the usual Groth16 pairing check against the stored key.
    // contracts/verifier/src/lib.rs has a complete BN254 implementation.
}
```

Deploy with your key and the registry:

```sh
stellar contract deploy --network testnet --source <you> --wasm my_verifier.wasm -- \
  --vk "$(node rehearsal/vk-encode.mjs final.zkey --json)" \
  --registry CBSAURTOGT3VASQGYBJOMZHXTCCFQCRVKCBQTASGR52HYZK3LP3W7ZVO \
  --min_attestations 2
```

If the key is not in the registry with at least `min_attestations` attestations, the deploy fails with `Error(Contract, #1)`. Checked on testnet on 2026-12-18 with the code above, compiled as written: deployed with ceremony 4's sealed key and `min_attestations 2` (contract `CBS7KDLGRVDII7OO5WHZF3J72UMKXFEH2D55ZBMLOVXQ7LE3JXRZ74HL`); refused with `#1` for the same key at `3` (it has 2 attestations), and for a key that skipped the ceremony. Earlier, the full demo verifier rejected a forged proof that an unsealed verifier accepted (transactions in [`rehearsal/TESTNET.md`](../rehearsal/TESTNET.md)).

[`rehearsal/vk-encode.mjs`](../rehearsal/vk-encode.mjs) turns a `.zkey` or snarkjs `verification_key.json` into those encodings: `--json` prints the `VerificationKey` struct for `stellar contract deploy`, and without it you get the hex of the bytes the registry hashes. The browser has the same encoder (`encodeSnarkjs` in [`app/src/vk.js`](../app/src/vk.js)).

### Choices that keep the guarantee

- **Check in the constructor and store the key immutably.** A `set_vk` or `upgrade` entry point lets an admin swap the key after the check, and the console's checker flags verifiers that have one.
- **Pick `min_attestations` for your risk.** `1` means at least one outside re-run; the registry counts each account once.
- **Pin the registry address.** Pass the address above, not one a caller supplies at verify time.

## 3. Check a key from scripts and CI

```sh
VK=74d5f68e0167f2b236685d5524883340c965bf409456dc3d910df53bd1b7f85e
curl -s "https://pyre-ceremony.vercel.app/api/seal?vk=$VK&min=2" | jq -e .sealed
```

Or use the GitHub Action, which does the same and fails the job when the key is not sealed:

```yaml
- uses: Venkat5599/pyre/check-seal@main
  with:
    vk-file: circuits/final.zkey   # or vk: <64 hex>
    min-attestations: 2
```

`/api/seal` reads `registry.lookup` on every request and returns `registered`, `sealed`, the contributor and attestation counts, the beacon and the final key's URL. `/api/badge?vk=…&min=…` returns the same answer as an SVG badge for your README. Both are status displays; the guarantee is the `is_sealed` check in your contract.

## What Pyre does not do for you

- It does not check your circuit is correct. A sealed key for a buggy circuit is still a buggy circuit.
- It does not run phase 1. Ceremonies start from a public perpetual powers-of-tau file whose own transcript is public; the file's hash is recorded when the ceremony opens.
- Nothing is on mainnet yet.

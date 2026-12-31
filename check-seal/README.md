# check-seal

A GitHub Action that fails the job unless a Groth16 verifying key came out of a finished Pyre ceremony and has enough attestations. It asks the live registry through `GET /api/seal` and writes the answer to the job summary.

```yaml
- uses: Venkat5599/pyre/check-seal@main
  with:
    vk-file: circuits/final.zkey     # or verification_key.json, or give vk: <64 hex>
    min-attestations: 2
```

| Input | Default | |
| --- | --- | --- |
| `vk` | | the key's `vk_hash` (64 hex) |
| `vk-file` | | a snarkjs `.zkey` or `verification_key.json`, relative to the workspace; its hash is computed the way `finalize` does (needs Node on the runner) |
| `min-attestations` | `1` | |
| `api` | `https://pyre-ceremony.vercel.app` | |

Outputs: `sealed`, `ceremony`, `attestations`.

This is a check on your release process. The guarantee for users is still the `is_sealed` check in your verifier contract ([guide](../docs/GUIDE.md)). Tested on every change against the testnet registry: [`seal-check.yml`](../.github/workflows/seal-check.yml).

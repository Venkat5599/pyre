// Builds the verifying-key fixtures the contract tests use, from real snarkjs keys.
//   bn254-sealed.hex   the testnet rehearsal's final key (3 contributions + beacon)
//   bn254-nophase2.hex the same circuit's k0 (no contribution: delta = gamma)
//   bls12381.hex       a BLS12-381 key for the same circuit, made locally for the test
//                      (throwaway stage one; this key is a fixture, never a ceremony)
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import * as snarkjs from "snarkjs";
import { encodeVk } from "./vk-encode.mjs";

const out = "../contracts/ceremony/fixtures";
mkdirSync(out, { recursive: true });
const q = { info() {}, debug() {}, warn() {}, error: console.error };
const vk = async (f) => encodeVk(await snarkjs.zKey.exportVerificationKey(f));

writeFileSync(`${out}/bn254-sealed.hex`, await vk("keys/final.zkey"));
writeFileSync(`${out}/bn254-nophase2.hex`, await vk("keys/k0.zkey"));

mkdirSync("/tmp/pyre-bls", { recursive: true });
execFileSync("npx", ["circom2", "circuit.circom", "--r1cs", "--prime", "bls12381", "-o", "/tmp/pyre-bls"], { stdio: "ignore" });
await snarkjs.powersOfTau.newAccumulator(await snarkjs.curves.getCurveFromName("bls12381"), 4, "/tmp/pyre-bls/p0.ptau", q);
await snarkjs.powersOfTau.contribute("/tmp/pyre-bls/p0.ptau", "/tmp/pyre-bls/p1.ptau", "t", "fixture", q);
await snarkjs.powersOfTau.preparePhase2("/tmp/pyre-bls/p1.ptau", "/tmp/pyre-bls/p.ptau", q);
await snarkjs.zKey.newZKey("/tmp/pyre-bls/circuit.r1cs", "/tmp/pyre-bls/p.ptau", "/tmp/pyre-bls/k0.zkey", q);
await snarkjs.zKey.contribute("/tmp/pyre-bls/k0.zkey", "/tmp/pyre-bls/k1.zkey", "t", "fixture", q);
writeFileSync(`${out}/bls12381.hex`, await vk("/tmp/pyre-bls/k1.zkey"));
console.log("ok");
process.exit(0);

// Proof fixtures for the demo verifier, from the rehearsal's real keys:
//   honest:  a real proof that 3*3 = 9, made with the sealed final key
//   forged:  a "proof" that 5 has a square root (false in this field), built
//            without any witness using delta = 1, the value of a key with no phase 2
// Encodings are Soroban's (G1 x|y, G2 x.c1|x.c0|y.c1|y.c0, big-endian); inputs
// are 32-byte big-endian field elements. A is not negated; the verifier does it.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import * as snarkjs from "snarkjs";

const curve = await snarkjs.curves.getCurveFromName("bn128");
const { G1, G2, Fr } = curve;
const un = snarkjs.utils?.unstringifyBigInts ?? ((x) => x);
const h = (x) => BigInt(x).toString(16).padStart(64, "0");
const g1 = (p) => { const a = G1.toObject(G1.toAffine(p)); return h(a[0]) + h(a[1]); };
const g2 = (p) => { const a = G2.toObject(G2.toAffine(p)); return h(a[0][1]) + h(a[0][0]) + h(a[1][1]) + h(a[1][0]); };
const big = (o) => JSON.parse(JSON.stringify(o), (_k, v) => (typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : v));

mkdirSync("/tmp/pyre-wasm", { recursive: true });
execFileSync("npx", ["circom2", "circuit.circom", "--wasm", "-o", "/tmp/pyre-wasm"], { stdio: "ignore" });
const vkOf = async (f) => big(await snarkjs.zKey.exportVerificationKey(f));

function forge(vk, y) {
  const alpha = G1.fromObject(vk.vk_alpha_1);
  const icx = G1.add(G1.fromObject(vk.IC[0]), G1.timesFr(G1.fromObject(vk.IC[1]), Fr.e(y)));
  const b = Fr.e(123456789n);
  return {
    a: g1(alpha),
    b: g2(G2.add(G2.fromObject(vk.vk_beta_2), G2.timesFr(G2.g, b))),
    c: g1(G1.sub(G1.timesFr(alpha, b), icx)), // delta^-1 = 1
    inputs: [h(y)],
  };
}

const sealed = await vkOf("keys/final.zkey");
const open = await vkOf("keys/k0.zkey");
const hp = await snarkjs.groth16.fullProve({ a: 3 }, "/tmp/pyre-wasm/circuit_js/circuit.wasm", "keys/final.zkey");
const p = big(hp.proof);
const out = {
  honest: { a: g1(G1.fromObject(p.pi_a)), b: g2(G2.fromObject(p.pi_b)), c: g1(G1.fromObject(p.pi_c)), inputs: hp.publicSignals.map((s) => h(s)) },
  forged_on_no_phase2: forge(open, 5n),
  forged_on_sealed: forge(sealed, 5n),
  checked_with_snarkjs: {
    honest_on_sealed: await snarkjs.groth16.verify(await snarkjs.zKey.exportVerificationKey("keys/final.zkey"), hp.publicSignals, hp.proof),
  },
};
mkdirSync("../contracts/verifier/fixtures", { recursive: true });
writeFileSync("../contracts/verifier/fixtures/proofs.json", JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.checked_with_snarkjs));
await curve.terminate();
process.exit(0);

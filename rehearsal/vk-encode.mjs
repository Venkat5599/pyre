// Encode a snarkjs Groth16 verification key into the bytes pyre-ceremony checks
// and hashes on chain: alpha G1 | beta G2 | gamma G2 | delta G2 | IC[0..n] G1,
// in Soroban's point encodings (big-endian; G2 as x.c1|x.c0|y.c1|y.c0).
//
//   node vk-encode.mjs <file.zkey | verification_key.json>          prints hex
//   node vk-encode.mjs <file.zkey | verification_key.json> --json   prints the
//     VerificationKey struct as stellar-cli takes it: {alpha, beta, gamma, delta, ic}
//
// Works for bn128 (BN254) and bls12381 keys. The browser checker carries the
// same function (app/src/vk.js); keep them in step.
const SIZE = { bn128: 32, bls12381: 48 };

export function encodeVk(vk) {
  const w = SIZE[vk.curve];
  if (!w) throw new Error(`unsupported curve ${vk.curve}`);
  const fe = (x) => BigInt(x).toString(16).padStart(w * 2, "0");
  const g1 = (p) => {
    if (BigInt(p[2]) !== 1n) throw new Error("G1 point not affine");
    return fe(p[0]) + fe(p[1]);
  };
  const g2 = (p) => {
    if (BigInt(p[2][0]) !== 1n || BigInt(p[2][1]) !== 0n) throw new Error("G2 point not affine");
    return fe(p[0][1]) + fe(p[0][0]) + fe(p[1][1]) + fe(p[1][0]);
  };
  return g1(vk.vk_alpha_1) + g2(vk.vk_beta_2) + g2(vk.vk_gamma_2) + g2(vk.vk_delta_2) + vk.IC.map(g1).join("");
}

/** The same bytes split into the verifier's VerificationKey fields (BN254 sizes). */
export function vkStruct(hex) {
  const b = (from, n) => hex.slice(from * 2, (from + n) * 2);
  const ic = [];
  for (let o = 448; o < hex.length / 2; o += 64) ic.push(b(o, 64));
  return { alpha: b(0, 64), beta: b(64, 128), gamma: b(192, 128), delta: b(320, 128), ic };
}

export const curveName = (vk) => ({ bn128: "Bn254", bls12381: "Bls12381" })[vk.curve];

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import("node:fs");
  const f = process.argv[2];
  let vk;
  if (f.endsWith(".zkey")) {
    const snarkjs = await import("snarkjs");
    vk = await snarkjs.zKey.exportVerificationKey(f);
  } else vk = JSON.parse(readFileSync(f, "utf8"));
  const hex = encodeVk(vk);
  console.log(process.argv.includes("--json") ? JSON.stringify(vkStruct(hex)) : hex);
  process.exit(0);
}

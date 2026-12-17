// Testnet verifiers for the rehearsal, and the forgery demonstration on chain.
//
//   node testnet_verifiers.mjs <ceremony-id>
//
// Deploys three demo verifiers from the uploaded WASM and records real calls:
//   no-phase-2  the circuit's k0 key (delta = gamma), no registry
//   sealed      the ceremony's final key, deployed with the registry and min 2 attestations
//   refused     the k0 key deployed with the registry: the constructor must refuse it
// then sends verify() transactions: an honest proof on the sealed key, a forged
// proof of a false statement on the no-phase-2 key (accepted: the attack), and
// the same forgery recipe on the sealed key (refused). Writes verifiers-testnet.json.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as snarkjs from "snarkjs";

const D = JSON.parse(readFileSync(new URL("../deployments/testnet.json", import.meta.url)));
const id = Number(process.argv[2] ?? 1);
const NET = ["--network", "testnet"];
const curve = await snarkjs.curves.getCurveFromName("bn128");
const { G1, G2, Fr } = curve;
const h = (x) => BigInt(x).toString(16).padStart(64, "0");
const g1 = (p) => { const a = G1.toObject(G1.toAffine(p)); return h(a[0]) + h(a[1]); };
const g2 = (p) => { const a = G2.toObject(G2.toAffine(p)); return h(a[0][1]) + h(a[0][0]) + h(a[1][1]) + h(a[1][0]); };
const big = (o) => JSON.parse(JSON.stringify(o), (_k, v) => (typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : v));
const mem = (data) => ({ type: "mem", data });

const get = async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer());
const cli = (args) => execFileSync("stellar", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fin = cli(["contract", "invoke", ...NET, "--source", "pyre-opener", "--id", D.ceremony, "--send", "no", "--", "final_of", "--id", String(id)]);
const finalCid = JSON.parse(fin).final_cid;
const sealedKey = await get(`${D.blob_base}/zkeys/${finalCid}.zkey`);
const k0Key = await get(`${D.blob_base}/zkeys/${D.k0.cid}.zkey`);

const vkArg = (vk) => JSON.stringify({ alpha: g1(G1.fromObject(vk.vk_alpha_1)), beta: g2(G2.fromObject(vk.vk_beta_2)), gamma: g2(G2.fromObject(vk.vk_gamma_2)), delta: g2(G2.fromObject(vk.vk_delta_2)), ic: vk.IC.map((p) => g1(G1.fromObject(p))) });
function forge(vk, y) {
  const alpha = G1.fromObject(vk.vk_alpha_1);
  const icx = G1.add(G1.fromObject(vk.IC[0]), G1.timesFr(G1.fromObject(vk.IC[1]), Fr.e(y)));
  const b = Fr.e(987654321n);
  return { proof: { a: g1(alpha), b: g2(G2.add(G2.fromObject(vk.vk_beta_2), G2.timesFr(G2.g, b))), c: g1(G1.sub(G1.timesFr(alpha, b), icx)) }, inputs: [h(y)] };
}
const vkSealed = big(await snarkjs.zKey.exportVerificationKey(mem(sealedKey)));
const vkK0 = big(await snarkjs.zKey.exportVerificationKey(mem(k0Key)));

mkdirSync("/tmp/pyre-wasm", { recursive: true });
execFileSync("npx", ["circom2", "circuit.circom", "--wasm", "-o", "/tmp/pyre-wasm"], { stdio: "ignore" });
const hp = await snarkjs.groth16.fullProve({ a: 3 }, "/tmp/pyre-wasm/circuit_js/circuit.wasm", mem(sealedKey));
const pp = big(hp.proof);
const honest = { proof: { a: g1(G1.fromObject(pp.pi_a)), b: g2(G2.fromObject(pp.pi_b)), c: g1(G1.fromObject(pp.pi_c)) }, inputs: hp.publicSignals.map(h) };

function deploy(vk, registry, min) {
  const args = ["contract", "deploy", ...NET, "--source", "pyre-opener", "--wasm-hash", D.verifier_wasm, "--", "--vk", vk, "--min_attestations", String(min)];
  if (registry) args.push("--registry", JSON.stringify(registry));
  const r = spawnSync("stellar", args, { encoding: "utf8" });
  return r.status === 0 ? { ok: true, id: r.stdout.trim().split("\n").pop() } : { ok: false, error: (r.stderr.match(/Error\(Contract, #\d+\)/) ?? [r.stderr.split("\n").find((l) => /error/i.test(l))])[0] };
}
function verify(contract, p) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = spawnSync("stellar", ["contract", "invoke", ...NET, "--source", "pyre-carol", "--id", contract, "--send", "yes", "--", "verify",
      "--proof", JSON.stringify(p.proof), "--inputs", JSON.stringify(p.inputs)], { encoding: "utf8" });
    if (r.status === 0) return { result: r.stdout.trim(), attempt };
    last = r.stderr.split("\n").filter((l) => /error/i.test(l)).slice(0, 2).join(" | ");
  }
  return { result: null, error: last };
}

// --reuse keeps the verifiers already deployed and only repeats the calls.
const prev = process.argv.includes("--reuse") ? JSON.parse(readFileSync("verifiers-testnet.json", "utf8")) : null;
const out = prev ?? { ceremony_id: id, sealed_vk: "final key of ceremony " + id };
if (!prev) {
  out.no_phase_2 = deploy(vkArg(vkK0), null, 0);
  out.sealed = deploy(vkArg(vkSealed), D.registry, 2);
  out.refused = deploy(vkArg(vkK0), D.registry, 0);
}
out.calls = {
  honest_on_sealed: verify(out.sealed.id, honest),
  forged_on_no_phase_2: verify(out.no_phase_2.id, forge(vkK0, 5n)),
  forged_on_sealed: verify(out.sealed.id, forge(vkSealed, 5n)),
};
writeFileSync("verifiers-testnet.json", JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
await curve.terminate();
process.exit(0);

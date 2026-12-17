// Verifying keys for the checker: encode them the way pyre-ceremony hashes them
// (alpha G1 | beta G2 | gamma G2 | delta G2 | IC... in Soroban point encodings),
// find them in a deployed contract's storage, and read what the contract can do.
import { contract, scValToNative } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";

const SIZE = { bn128: 32, bls12381: 48 };

/** snarkjs verification_key.json -> hex. Mirror of rehearsal/vk-encode.mjs. */
export function encodeSnarkjs(vk) {
  const w = SIZE[vk.curve];
  if (!w) throw new Error(`unsupported curve "${vk.curve}"`);
  const fe = (x) => BigInt(x).toString(16).padStart(w * 2, "0");
  const g1 = (p) => fe(p[0]) + fe(p[1]);
  const g2 = (p) => fe(p[0][1]) + fe(p[0][0]) + fe(p[1][1]) + fe(p[1][0]);
  if (!vk.vk_alpha_1 || !vk.IC?.length) throw new Error("this is not a snarkjs verification key");
  return { curve: vk.curve === "bn128" ? "Bn254" : "Bls12381", hex: g1(vk.vk_alpha_1) + g2(vk.vk_beta_2) + g2(vk.vk_gamma_2) + g2(vk.vk_delta_2) + vk.IC.map(g1).join("") };
}

const toHex = (v) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : null);

/** A stored struct {alpha, beta, gamma, delta, ic} of byte strings -> key, or null. */
function fromStruct(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || v instanceof Uint8Array) return null;
  const k = Object.fromEntries(Object.entries(v).map(([a, b]) => [a.toLowerCase(), b]));
  const ic = k.ic ?? k.gamma_abc ?? k.gamma_abc_g1;
  const parts = [k.alpha, k.beta, k.gamma, k.delta].map(toHex);
  if (parts.some((p) => p === null) || !Array.isArray(ic) || !ic.length) return null;
  const ics = ic.map(toHex);
  if (ics.some((p) => p === null)) return null;
  const g1 = parts[0].length / 2;
  const curve = g1 === 64 ? "Bn254" : g1 === 96 ? "Bls12381" : null;
  if (!curve || parts.slice(1).some((p) => p.length !== g1 * 4) || ics.some((p) => p.length !== g1 * 2)) return null;
  return { curve, hex: parts.join("") + ics.join("") };
}

/** Every verifying key held in a contract's instance storage, with its storage key. */
export function findKeys(storage) {
  const out = [];
  const visit = (name, v, depth) => {
    const k = fromStruct(v);
    if (k) { out.push({ name, ...k }); return; }
    if (depth > 2 || !v || typeof v !== "object" || v instanceof Uint8Array) return;
    for (const [kk, vv] of Object.entries(v)) visit(`${name}.${kk}`, vv, depth + 1);
  };
  for (const e of storage) {
    let key;
    try { key = scValToNative(e.key()); } catch { key = "?"; }
    let val;
    try { val = scValToNative(e.val()); } catch { continue; }
    visit(Array.isArray(key) ? key.join(":") : String(key), val, 0);
  }
  return out;
}

/** Split a key's hex into its parts. */
export function parts(curve, hex) {
  const g1 = (curve === "Bn254" ? 64 : 96) * 2, g2 = g1 * 2;
  return { alpha: hex.slice(0, g1), beta: hex.slice(g1, g1 + g2), gamma: hex.slice(g1 + g2, g1 + 2 * g2), delta: hex.slice(g1 + 2 * g2, g1 + 3 * g2), inputs: (hex.length - g1 - 3 * g2) / g1 - 1 };
}

const SWAP = /(upgrade|set_?vk|update_?vk|set_?verif|update_?verif|set_?key|update_?key|replace|set_?params|migrate)/i;

/** Function names in the contract's interface, and those that look able to change its key or code. */
export function interfaceOf(wasm) {
  if (!wasm) return { functions: [], swappers: [] };
  let functions = [];
  try { functions = contract.Spec.fromWasm(Buffer.from(wasm)).funcs().map((f) => f.name().toString()); } catch { /* no spec section */ }
  return { functions, swappers: functions.filter((f) => SWAP.test(f) && f !== "__constructor") };
}

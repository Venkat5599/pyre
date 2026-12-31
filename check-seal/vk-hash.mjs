// vk_hash of a snarkjs verification_key.json or .zkey: SHA-256 of
// alpha | beta | gamma | delta | IC..., points in Soroban's big-endian
// encoding (the same bytes pyre-ceremony's finalize hashes).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { encodeVk } from "../rehearsal/vk-encode.mjs";

const f = process.argv[2];
let vk;
if (f.endsWith(".zkey")) {
  const snarkjs = await import("snarkjs");
  vk = await snarkjs.zKey.exportVerificationKey(f);
} else vk = JSON.parse(readFileSync(f, "utf8"));
if (vk.protocol !== "groth16" || vk.curve !== "bn128") throw new Error("expected a Groth16 BN254 (bn128) key");
console.log(createHash("sha256").update(Buffer.from(encodeVk(vk), "hex")).digest("hex"));
process.exit(0);

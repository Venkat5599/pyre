// Key files for the testnet rehearsal: real snarkjs phase-2 steps whose hashes
// go on-chain through the pyre-ceremony contract.
//
//   node keys.mjs init                 compile the circuit, make k0 from the public ptau
//   node keys.mjs contribute <name>    make k<n+1> from the latest key with fresh randomness
//   node keys.mjs beacon <hex> <n>     apply a beacon hash with 2^n iterations as the last step
//   node keys.mjs verify               snarkjs zkey verify on the latest key
//   node keys.mjs info <file>          sha256 and raw CIDv1 of a key file
//
// A key's hash is SHA-256 of the whole .zkey file. Its CID is the raw-codec
// CIDv1 of the same bytes (sha2-256 multihash), so the on-chain record names the
// exact file and anyone holding the file can check it.
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import * as snarkjs from "snarkjs";

const PTAU = "ppot_0080_08.ptau";
const R1CS = "circuit.r1cs";
const quiet = { info() {}, debug() {}, warn: console.warn, error: console.error };

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
function cidRaw(buf) {
  const bytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), createHash("sha256").update(buf).digest()]);
  const A = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0, val = 0, out = "b";
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += A[(val << (5 - bits)) & 31];
  return out;
}
const info = (f) => { const b = readFileSync(f); return { file: f, sha256: sha256(b), cid: cidRaw(b), bytes: b.length }; };
const latest = () => {
  const n = readdirSync("keys").map((f) => /^k(\d+)\.zkey$/.exec(f)).filter(Boolean).map((m) => +m[1]);
  return Math.max(...n);
};

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "init") {
  execFileSync("npx", ["circom2", "circuit.circom", "--r1cs", "-o", "."], { stdio: "ignore" });
  execFileSync("mkdir", ["-p", "keys"]);
  await snarkjs.zKey.newZKey(R1CS, PTAU, "keys/k0.zkey", quiet);
  console.log(JSON.stringify({ circuit: info(R1CS), ptau: info(PTAU), k0: info("keys/k0.zkey") }));
} else if (cmd === "contribute") {
  const n = latest();
  // snarkjs mixes this entropy with its own 64 random bytes; neither is kept.
  await snarkjs.zKey.contribute(`keys/k${n}.zkey`, `keys/k${n + 1}.zkey`, a || "anon", randomBytes(64).toString("hex"), quiet);
  console.log(JSON.stringify({ index: n + 1, prev: info(`keys/k${n}.zkey`), next: info(`keys/k${n + 1}.zkey`) }));
} else if (cmd === "beacon") {
  const n = latest();
  await snarkjs.zKey.beacon(`keys/k${n}.zkey`, "keys/final.zkey", "stellar-ledger-beacon", a, Number(b), quiet);
  console.log(JSON.stringify({ from: info(`keys/k${n}.zkey`), final: info("keys/final.zkey") }));
} else if (cmd === "verify") {
  const f = existsSync("keys/final.zkey") ? "keys/final.zkey" : `keys/k${latest()}.zkey`;
  const ok = await snarkjs.zKey.verifyFromR1cs(R1CS, PTAU, f, console);
  console.log(JSON.stringify({ file: f, ok }));
  process.exit(ok ? 0 : 1);
} else if (cmd === "info") {
  console.log(JSON.stringify(info(a)));
} else {
  console.error("usage: node keys.mjs init|contribute <name>|beacon <hex> <n>|verify|info <file>");
  process.exit(2);
}
process.exit(0);

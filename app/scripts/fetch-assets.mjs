// Prebuild: put the files the contribution worker needs into public/.
//   - snarkjs's browser build, from node_modules
//   - the public stage-one file, downloaded once and checked against the hash
//     the ceremony records on chain (ptau_hash)
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const PTAU_URL = "https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/ppot_0080_08.ptau";
const PTAU_SHA256 = "5c411c13838e8e3ff80b6f87b81a0a92a66d2e64e82dd6af88ffc8ea89a548f6";
const out = "public/ceremony/stage1.ptau";

copyFileSync("node_modules/snarkjs/build/snarkjs.min.js", "public/snarkjs.min.js");
mkdirSync("public/ceremony", { recursive: true });
const sha = (b) => createHash("sha256").update(b).digest("hex");
if (!existsSync(out) || sha(readFileSync(out)) !== PTAU_SHA256) {
  const r = await fetch(PTAU_URL);
  if (!r.ok) throw new Error(`stage-one download failed: ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (sha(b) !== PTAU_SHA256) throw new Error("stage-one file does not match its expected hash");
  writeFileSync(out, b);
}
console.log("assets ok");

// Store a file in the app's Blob store under its content address.
//   node scripts/put-key.mjs <file>      (reads BLOB_READ_WRITE_TOKEN from .env.local)
// .zkey files go to zkeys/<cid>.zkey, .r1cs circuits to circuits/<cid>.r1cs, anything else to files/<cid>/<name>.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { put } from "@vercel/blob";
import { cidRaw, sha256Hex } from "../server/core.js";

for (const l of readFileSync(".env.local", "utf8").split("\n")) {
  const m = l.match(/^([A-Z0-9_]+)="?(.*?)"?$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
}
const bytes = readFileSync(process.argv[2]);
const cid = cidRaw(bytes);
const f = process.argv[2];
const path = f.endsWith(".zkey") ? `zkeys/${cid}.zkey` : f.endsWith(".r1cs") ? `circuits/${cid}.r1cs` : `files/${cid}/${basename(f)}`;
const r = await put(path, bytes, { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: "application/octet-stream" });
console.log(JSON.stringify({ cid, sha256: sha256Hex(bytes), bytes: bytes.length, url: r.url }));

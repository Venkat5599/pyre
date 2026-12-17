// Copy every key file the contract refers to onto a second, independent host:
// assets of the GitHub release "zkeys", named <cid>.zkey like the primary store.
// Each file is re-hashed before upload and after download, so neither host is
// trusted: the name is the hash.
//
//   GITHUB_TOKEN=… node rehearsal/mirror.mjs            upload what is missing
//   node rehearsal/mirror.mjs --check                   only report coverage
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { reader } from "../app/src/chain.js";
import { cidFromSha256, fromHex } from "../app/src/cid.js";

const NET = process.env.PYRE_NETWORK || "testnet";
const D = JSON.parse(readFileSync(new URL(`../deployments/${NET}.json`, import.meta.url)));
const REPO = process.env.PYRE_MIRROR_REPO || "Venkat5599/pyre";
const TAG = "zkeys";
const RPC = { testnet: ["Test SDF Network ; September 2015", "https://soroban-testnet.stellar.org"], mainnet: ["Public Global Stellar Network ; September 2015", "https://mainnet.sorobanrpc.com"] }[NET];
const chain = reader({ passphrase: RPC[0], rpc: RPC[1], ceremony: D.ceremony, registry: D.registry });
const sha = (b) => createHash("sha256").update(b).digest("hex");
const check = process.argv.includes("--check");
const token = process.env.GITHUB_TOKEN;
if (!check && !token) throw new Error("set GITHUB_TOKEN (contents: write on the repo), or pass --check");

const gh = async (path, opts = {}) => {
  const r = await fetch(path.startsWith("http") ? path : `https://api.github.com${path}`, {
    ...opts, headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...opts.headers },
  });
  if (!r.ok && r.status !== 404) throw new Error(`${opts.method ?? "GET"} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.status === 404 ? null : r.json();
};

// Every file the chain names, with the hash it must have.
const want = new Map();
const add = (cid, hash) => { if (cidFromSha256(fromHex(hash)) !== cid) throw new Error(`${cid} is not the address of ${hash}`); want.set(cid, hash); };
const last = Number(await chain.lastId());
for (let id = 1; id <= last; id++) {
  const c = await chain.ceremony(id);
  const h0 = await chain.hashAt(id, 0);
  if (cidFromSha256(fromHex(h0)) === D.k0.cid) add(D.k0.cid, h0);
  for (let i = c.base + 1; i <= c.count; i++) { const s = await chain.step(id, i); add(s.file_cid, s.new_hash); }
  const fin = await chain.finalOf(id);
  if (fin) add(fin.final_cid, fin.final_hash);
}

let release = await gh(`/repos/${REPO}/releases/tags/${TAG}`);
if (!release && !check) {
  release = await gh(`/repos/${REPO}/releases`, { method: "POST", body: JSON.stringify({
    tag_name: TAG, name: "Key file mirror", prerelease: true, target_commitish: "build/ceremony",
    body: "Every key file the Pyre ceremony contract names, as <content address>.zkey. A second host for the same bytes: check each file's SHA-256 against the hash recorded on Stellar. Kept in sync by rehearsal/mirror.mjs.",
  }) });
}
const have = new Set();
if (release) {
  for (let page = 1; ; page++) {
    const assets = await gh(`/repos/${REPO}/releases/${release.id}/assets?per_page=100&page=${page}`);
    for (const a of assets) have.add(a.name);
    if (assets.length < 100) break;
  }
}
const missing = [...want].filter(([cid]) => !have.has(`${cid}.zkey`));
console.log(`${want.size} files named on chain; ${want.size - missing.length} on the mirror; ${missing.length} missing`);
if (check) process.exit(missing.length ? 1 : 0);

for (const [cid, hash] of missing) {
  const r = await fetch(`${D.blob_base}/zkeys/${cid}.zkey`);
  if (!r.ok) { console.log(`  ${cid}: not in the primary store (${r.status}); skipped`); continue; }
  const b = new Uint8Array(await r.arrayBuffer());
  if (sha(b) !== hash) { console.log(`  ${cid}: primary copy has the wrong hash; skipped`); continue; }
  const up = release.upload_url.replace(/\{.*$/, "") + `?name=${cid}.zkey`;
  await gh(up, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: b });
  console.log(`  uploaded ${cid}.zkey (${b.length} bytes)`);
}
console.log(`mirror: https://github.com/${REPO}/releases/tag/${TAG}`);

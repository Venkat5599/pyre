// Reproduce every sealed key on this contract from public data alone, on
// whatever machine runs this. No Stellar identity is needed: reads are
// simulations from a throwaway account, like the console's.
//
//   node rehearsal/reproduce.mjs [--json out.json]
//
// For each finalized ceremony: the circuit and stage-one files against the
// hashes recorded at open, every key file against the hash chain on chain,
// snarkjs zkey verify on the contribution history, the beacon from the
// ledger's header hash on Horizon, then the final key, byte for byte, against
// final_hash, and its verifying key against vk_hash and the registry. Exits
// non-zero on any mismatch. CI runs it on a fresh Linux machine.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release } from "node:os";
import * as snarkjs from "snarkjs";
import { reader } from "../app/src/chain.js";
import { encodeVk } from "./vk-encode.mjs";
import { ptauByHash } from "../app/src/ptau.js";
import { cidOf, circuitPath } from "../app/src/files.js";

const NET = process.env.PYRE_NETWORK || "testnet";
const D = JSON.parse(readFileSync(new URL(`../deployments/${NET}.json`, import.meta.url)));
const NETS = {
  testnet: { passphrase: "Test SDF Network ; September 2015", rpc: "https://soroban-testnet.stellar.org", horizon: "https://horizon-testnet.stellar.org" },
  mainnet: { passphrase: "Public Global Stellar Network ; September 2015", rpc: "https://mainnet.sorobanrpc.com", horizon: "https://horizon.stellar.org" },
};
const N = NETS[NET];
const chain = reader({ ...N, ceremony: D.ceremony, registry: D.registry });
const ITER = 10;
const quiet = { info() {}, debug() {}, warn() {}, error: console.error };
const mem = (data) => ({ type: "mem", data });
const sha = (b) => createHash("sha256").update(b).digest("hex");
const log = (...a) => console.error(...a);

/** Key files: the primary store first, then each mirror; the hash decides, not the host. */
const SOURCES = { zkeys: [D.blob_base + "/zkeys", ...(D.mirrors ?? [])], circuits: [D.blob_base + "/circuits", ...(D.mirrors ?? [])] };
async function fetchFile(name, wantSha, kind = "zkeys") {
  const errors = [];
  for (const base of SOURCES[kind]) {
    try {
      const r = await fetch(`${base}/${name}`);
      if (!r.ok) { errors.push(`${base}: ${r.status}`); continue; }
      const b = new Uint8Array(await r.arrayBuffer());
      if (wantSha && sha(b) !== wantSha) { errors.push(`${base}: wrong hash`); continue; }
      return { bytes: b, from: base };
    } catch (e) { errors.push(`${base}: ${e.message}`); }
  }
  throw new Error(`${name}: ${errors.join("; ")}`);
}
async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function reproduce(id, fin) {
  const t0 = Date.now();
  const c = await chain.ceremony(id);
  // Each ceremony's own circuit (stored under its hash) and its public stage one (known by hash).
  const pt = ptauByHash(c.ptau_hash);
  if (!pt) throw new Error("ptau_hash is not a public stage-one file Pyre knows");
  const r1cs = (await fetchFile(circuitPath(cidOf(c.circuit_hash)).replace(/^circuits\//, ""), c.circuit_hash, "circuits")).bytes;
  const ptau = await get(pt.url);
  if (sha(r1cs) !== c.circuit_hash) throw new Error("circuit file differs from circuit_hash");
  if (sha(ptau) !== c.ptau_hash) throw new Error("stage-one file differs from ptau_hash");
  let prev = await chain.hashAt(id, 0);
  let head = (await fetchFile(`${cidOf(prev)}.zkey`, prev)).bytes;
  const sources = new Set();
  for (let i = 1; i <= c.count; i++) {
    const s = await chain.step(id, i);
    if (s.prev_hash !== prev) throw new Error(`step ${i} does not build on step ${i - 1}`);
    const f = await fetchFile(`${s.file_cid}.zkey`, s.new_hash);
    sources.add(f.from);
    head = f.bytes; prev = s.new_hash;
  }
  if (prev !== c.head) throw new Error("the steps do not end at head");
  if (!(await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(head), quiet))) throw new Error("zkey verify failed on the head");
  const lr = await fetch(`${N.horizon}/ledgers/${c.beacon_ledger}`);
  if (!lr.ok) throw new Error(`ledger ${c.beacon_ledger}: ${lr.status}`);
  const beacon = (await lr.json()).hash;
  if (beacon !== fin.beacon_hash) throw new Error("recorded beacon_hash is not the ledger's header hash");
  const out = { type: "mem" };
  await snarkjs.zKey.beacon(mem(head), out, `stellar ledger ${c.beacon_ledger}`, beacon, ITER, quiet);
  const finalSha = sha(out.data);
  if (finalSha !== fin.final_hash) throw new Error(`final key ${finalSha} differs from final_hash ${fin.final_hash}`);
  if (!(await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(out.data), quiet))) throw new Error("zkey verify failed on the final key");
  const vkHex = encodeVk(await snarkjs.zKey.exportVerificationKey(mem(out.data)));
  const vkHash = sha(Buffer.from(vkHex, "hex"));
  if (vkHash !== fin.vk_hash) throw new Error("verifying key hash differs from vk_hash");
  const rec = await chain.lookup(vkHash);
  if (rec.final_hash !== finalSha || Number(rec.ceremony_id) !== id) throw new Error("registry record differs");
  return { id, contributions: c.count, beacon_ledger: c.beacon_ledger, final_sha256: finalSha, vk_hash: vkHash, attestations: rec.attestations, seconds: (Date.now() - t0) / 1000, sources: [...sources] };
}

const last = Number(await chain.lastId());
const machine = { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, node: process.version, runner: process.env.GITHUB_ACTIONS ? `github ${process.env.RUNNER_OS} ${process.env.GITHUB_RUN_ID}` : "local" };
log(`machine: ${machine.platform} ${machine.arch}, ${machine.cpu}, node ${machine.node} (${machine.runner})`);
const results = [];
let failed = 0;
for (let id = 1; id <= last; id++) {
  const fin = await chain.finalOf(id);
  if (!fin) continue;
  try {
    const r = await reproduce(id, fin);
    results.push({ ok: true, ...r });
    log(`ceremony ${id}: reproduced final key ${r.final_sha256.slice(0, 16)}… and vk ${r.vk_hash.slice(0, 16)}… in ${r.seconds.toFixed(1)} s`);
  } catch (e) {
    failed++;
    results.push({ ok: false, id, error: e.message });
    log(`ceremony ${id}: FAILED: ${e.message}`);
  }
}
if (!results.length) log("no finalized ceremonies yet");
const i = process.argv.indexOf("--json");
if (i > 0) writeFileSync(process.argv[i + 1], JSON.stringify({ network: NET, contract: D.ceremony, machine, at: new Date().toISOString(), results }, null, 1));
await globalThis.curve_bn128?.terminate();
process.exit(failed ? 1 : 0);

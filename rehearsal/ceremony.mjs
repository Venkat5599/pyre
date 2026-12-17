// Finish and check a ceremony from public data only: the chain, the stored key
// files, and Horizon's ledger history.
//
//   node ceremony.mjs check    <id>            re-verify everything; write nothing
//   node ceremony.mjs finalize <id>            check, apply the beacon, finalize, register  (opener)
//   node ceremony.mjs attest   <id> <identity> check from a fresh download, then attest     (anyone)
//
// Reads deployments/<network>.json (PYRE_NETWORK, default testnet). Writes go
// through the stellar CLI with the named identity; the opener is pyre-opener.
// Every check runs in a fresh temporary directory, so an attestation never
// reuses files from an earlier run.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as snarkjs from "snarkjs";
import { encodeVk } from "./vk-encode.mjs";

const NET = process.env.PYRE_NETWORK || "testnet";
const D = JSON.parse(readFileSync(new URL(`../deployments/${NET}.json`, import.meta.url)));
const HORIZON = NET === "testnet" ? "https://horizon-testnet.stellar.org" : "https://horizon.stellar.org";
const BLOB = D.blob_base;
const ITER = 10; // beacon: 2^10 iterated SHA-256, as docs/PROTOCOL.md §6
const quiet = { info() {}, debug() {}, warn: console.warn, error: console.error };

const sha = (b) => createHash("sha256").update(b).digest("hex");
const log = (...a) => console.error(...a);
function cli(args, { send = false, source = "pyre-opener" } = {}) {
  const out = execFileSync("stellar", ["contract", "invoke", "--network", NET, "--source", source, "--id", args.id,
    "--send", send ? "yes" : "no", "--", ...args.call], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try { return JSON.parse(out); } catch { return out; }
}
const ceremony = (id) => cli({ id: D.ceremony, call: ["ceremony", "--id", String(id)] });
const step = (id, i) => cli({ id: D.ceremony, call: ["step", "--id", String(id), "--index", String(i)] });
const hashAt = (id, i) => cli({ id: D.ceremony, call: ["hash_at", "--id", String(id), "--index", String(i)] });
async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
const keyUrl = (cid) => `${BLOB}/zkeys/${cid}.zkey`;

/** Download and re-check the whole chain. Returns the working dir and facts. */
async function check(id) {
  const dir = mkdtempSync(join(tmpdir(), `pyre-${id}-`));
  const c = ceremony(id);
  log(`ceremony ${id}: ${c.count} contributions, head ${c.head.slice(0, 12)}…, beacon ledger ${c.beacon_ledger || "not set"}`);
  const r1cs = await get(D.circuit_url), ptau = await get(D.ptau_url);
  if (sha(r1cs) !== c.circuit_hash) throw new Error("circuit file does not match circuit_hash");
  if (sha(ptau) !== c.ptau_hash) throw new Error("stage-one file does not match ptau_hash");
  writeFileSync(join(dir, "circuit.r1cs"), r1cs);
  writeFileSync(join(dir, "stage1.ptau"), ptau);
  // snarkjs works on in-memory files here: Node 26 fails on the file handles
  // it leaves open when given paths.
  const mem = (data) => ({ type: "mem", data });

  // Every step's file must hash to what the chain recorded, in an unbroken chain.
  let prev = hashAt(id, 0);
  const k0 = await get(keyUrl(D.k0.cid));
  if (sha(k0) !== prev) throw new Error("k0 file does not match the ceremony's first key");
  let head = k0;
  for (let i = 1; i <= c.count; i++) {
    const s = step(id, i);
    if (s.prev_hash !== prev) throw new Error(`step ${i} does not build on step ${i - 1}`);
    const f = await get(keyUrl(s.file_cid));
    if (sha(f) !== s.new_hash) throw new Error(`step ${i}: stored file does not hash to the recorded key`);
    prev = s.new_hash;
    head = f;
  }
  if (prev !== c.head) throw new Error("the last step is not the ceremony's head");
  writeFileSync(join(dir, "head.zkey"), head);
  const ok = await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(head), quiet);
  if (!ok) throw new Error("snarkjs zkey verify failed on the head");
  log(`  ${c.count} files match the chain; zkey verify: ok`);

  if (!c.beacon_ledger) return { dir, c };
  const lr = await fetch(`${HORIZON}/ledgers/${c.beacon_ledger}`);
  if (!lr.ok) throw new Error(`ledger ${c.beacon_ledger} has not closed yet`);
  const beacon = (await lr.json()).hash;
  const out = { type: "mem" };
  await snarkjs.zKey.beacon(mem(head), out, `stellar ledger ${c.beacon_ledger}`, beacon, ITER, quiet);
  const fin = out.data;
  writeFileSync(join(dir, "final.zkey"), fin);
  const okF = await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(fin), quiet);
  if (!okF) throw new Error("snarkjs zkey verify failed on the final key");
  const vkHex = encodeVk(await snarkjs.zKey.exportVerificationKey(mem(fin)));
  const facts = { beacon, final_sha256: sha(fin), vk_hex: vkHex, vk_hash: sha(Buffer.from(vkHex, "hex")) };
  log(`  ledger ${c.beacon_ledger} hash ${beacon.slice(0, 12)}…; final key ${facts.final_sha256.slice(0, 12)}…; vk ${facts.vk_hash.slice(0, 12)}…`);
  return { dir, c, ...facts };
}

const [cmd, idArg, who] = process.argv.slice(2);
const id = Number(idArg);
try {
  if (cmd === "check") {
    const r = await check(id);
    console.log(JSON.stringify({ id, ok: true, ...(r.vk_hash ? { vk_hash: r.vk_hash, final_sha256: r.final_sha256, beacon: r.beacon } : {}) }));
  } else if (cmd === "finalize") {
    const r = await check(id);
    if (!r.vk_hash) throw new Error("close the ceremony (commit_beacon) first");
    const up = JSON.parse(execFileSync("node", ["scripts/put-key.mjs", join(r.dir, "final.zkey")], { cwd: new URL("../app/", import.meta.url).pathname, encoding: "utf8" }));
    if (up.sha256 !== r.final_sha256) throw new Error("stored final key differs");
    const vh = cli({ id: D.ceremony, call: ["finalize", "--id", String(id), "--vk_bytes", r.vk_hex, "--beacon_hash", r.beacon,
      "--final_hash", r.final_sha256, "--final_cid", up.cid] }, { send: true });
    if (vh !== r.vk_hash) throw new Error(`contract computed ${vh}, expected ${r.vk_hash}`);
    const reg = cli({ id: D.registry, call: ["register", "--ceremony_id", String(id)] }, { send: true });
    console.log(JSON.stringify({ id, finalized: true, vk_hash: vh, registered: reg, final_cid: up.cid }));
  } else if (cmd === "attest") {
    if (!who) throw new Error("usage: attest <id> <identity>");
    const r = await check(id);
    const rec = cli({ id: D.registry, call: ["lookup", "--vk_hash", r.vk_hash] });
    if (!rec || rec.vk_hash !== r.vk_hash) throw new Error("the registry does not hold the key this check produced");
    if (rec.final_hash !== r.final_sha256 || rec.beacon_hash !== r.beacon) throw new Error("registry record differs from this check");
    const addr = execFileSync("stellar", ["keys", "address", who], { encoding: "utf8" }).trim();
    const n = cli({ id: D.registry, call: ["attest", "--vk_hash", r.vk_hash, "--attester", addr] }, { send: true, source: who });
    console.log(JSON.stringify({ id, attested_by: addr, attestations: n, vk_hash: r.vk_hash }));
  } else {
    throw new Error("usage: node ceremony.mjs check|finalize|attest <id> [identity]");
  }
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exitCode = 1;
}
await globalThis.curve_bn128?.terminate();
process.exit(process.exitCode ?? 0);

// A full audit of one ceremony from public data, in this browser. Each check
// is reported as it runs, with the values it compared, so the page shows the
// working and not just a verdict.
import { cidFromSha256, fromHex, sha256, toHex } from "../cid.js";
import { encodeSnarkjs } from "../vk.js";
import { ceremonyFiles, cidOf } from "../files.js";
import type { Config, Seal } from "@/lib/pyre";

type Chain = {
  ceremony: (id: number) => Promise<any>;
  hashAt: (id: number, i: number) => Promise<string>;
  step: (id: number, i: number) => Promise<any>;
  finalOf: (id: number) => Promise<any>;
  lookup: (vk: string) => Promise<any>;
};

export type CheckState = "run" | "ok" | "fail" | "skip";
export interface Check { id: string; label: string; state: CheckState; detail?: string; values?: [string, string][] }
/** The recomputed final key, when the beacon was applied: what finalize records. */
export interface FinalKey { bytes: Uint8Array; hash: string; cid: string; vkHex: string; beaconHash: string }
export interface Audit { checks: Check[]; log: string[]; verdict: "pass" | "fail" | null; ms: number; final?: FinalKey }

const HORIZON: Record<string, string> = { testnet: "https://horizon-testnet.stellar.org", mainnet: "https://horizon.stellar.org" };
const BEACON_ITER_EXP = 10; // docs/PROTOCOL.md §6

async function bytes(url: string) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`${url.split("/").pop()}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
const hex = async (b: Uint8Array) => toHex(await sha256(b)) as string;
const s = (h: string, n = 10) => (h && h.length > 2 * n ? `${h.slice(0, n)}…${h.slice(-4)}` : h);

class Failed extends Error {}

export async function audit(cfg: Config, chain: Chain, id: number, emit: (a: Audit) => void): Promise<Audit> {
  const t0 = performance.now();
  const a: Audit = { checks: [], log: [], verdict: null, ms: 0 };
  const push = () => emit({ ...a, checks: a.checks.map((c) => ({ ...c })), log: [...a.log], ms: Math.round(performance.now() - t0) });
  const begin = (cid: string, label: string) => { a.checks.push({ id: cid, label, state: "run" }); push(); return a.checks[a.checks.length - 1]; };
  const pass = (c: Check, detail?: string, values?: [string, string][]) => { Object.assign(c, { state: "ok", detail, values }); push(); };
  const fail = (c: Check, detail: string, values?: [string, string][]): never => { Object.assign(c, { state: "fail", detail, values }); push(); throw new Failed(detail); };

  try {
    // 1. Ceremony header and the public inputs it committed to.
    let c = begin("header", "Read the ceremony from the contract");
    const cer = await chain.ceremony(id);
    const fin = await chain.finalOf(id);
    pass(c, `${cer.count} contributions${cer.parent ? `, forked from ceremony ${cer.parent} at step ${cer.base}` : ""}${cer.beacon_ledger ? `, beacon ledger ${cer.beacon_ledger}` : ", still open"}`, [
      ["circuit_hash", s(cer.circuit_hash)], ["ptau_hash", s(cer.ptau_hash)], ["head", s(cer.head)],
    ]);

    c = begin("inputs", "Circuit and stage-one files match the hashes recorded at open");
    const files = ceremonyFiles(cfg, cer);
    if (!files.ptau) fail(c, "ptau_hash is not a public stage-one file Pyre knows");
    const [r1cs, ptau] = await Promise.all([bytes(files.r1cs), bytes(files.ptau!)]);
    const [hr, hp] = await Promise.all([hex(r1cs), hex(ptau)]);
    if (hr !== cer.circuit_hash) fail(c, "the circuit file differs from circuit_hash", [["file", s(hr)], ["chain", s(cer.circuit_hash)]]);
    if (hp !== cer.ptau_hash) fail(c, "the stage-one file differs from ptau_hash", [["file", s(hp)], ["chain", s(cer.ptau_hash)]]);
    pass(c, `${r1cs.length.toLocaleString()} + ${ptau.length.toLocaleString()} bytes`, [["sha256(r1cs)", s(hr)], ["sha256(ptau)", s(hp)]]);

    // 2. The hash chain: every stored key file hashes to what was recorded,
    //    and each step builds on the one before. hash_at and step follow forks.
    c = begin("k0", "First key matches hash_at(0)");
    const h0 = await chain.hashAt(id, 0);
    const k0Cid = cidOf(h0);
    const k0 = await bytes(`${cfg.blobBase}/zkeys/${k0Cid}.zkey`);
    const hk0 = await hex(k0);
    if (hk0 !== h0) fail(c, "the published first key is not this ceremony's first key", [["file", s(hk0)], ["hash_at(0)", s(h0)]]);
    pass(c, `${k0.length.toLocaleString()} bytes, content address ${s(k0Cid, 12)}`, [["sha256", s(hk0)]]);

    let prev = h0, head = k0;
    for (let i = 1; i <= cer.count; i++) {
      c = begin(`step-${i}`, `Step ${i}: stored file hashes to new_hash and builds on step ${i - 1}`);
      const st = await chain.step(id, i);
      if (st.prev_hash !== prev) fail(c, `prev_hash is not step ${i - 1}'s key`, [["prev_hash", s(st.prev_hash)], [`key ${i - 1}`, s(prev)]]);
      if (cidFromSha256(fromHex(st.new_hash)) !== st.file_cid) fail(c, "file_cid is not the content address of new_hash");
      const f = await bytes(`${cfg.blobBase}/zkeys/${st.file_cid}.zkey`);
      const hf = await hex(f);
      if (hf !== st.new_hash) fail(c, "the stored file does not hash to the recorded key", [["file", s(hf)], ["new_hash", s(st.new_hash)]]);
      pass(c, `${f.length.toLocaleString()} bytes from ${s(st.contributor, 5)} at ledger ${st.ledger.toLocaleString()}`, [["prev → new", `${s(st.prev_hash, 6)} → ${s(st.new_hash, 6)}`]]);
      prev = st.new_hash; head = f;
    }
    c = begin("head", "The last step is the ceremony's head");
    if (prev !== cer.head) fail(c, "the chain of steps does not end at head", [["last step", s(prev)], ["head", s(cer.head)]]);
    pass(c, undefined, [["head", s(cer.head)]]);

    // 3. The cryptography, in a worker: snarkjs re-checks every contribution
    //    inside the key file against the circuit and stage one; then the beacon.
    let beacon: { name: string; hash: string; iterExp: number } | null = null;
    let cb: Check | null = null;
    if (cer.beacon_ledger) {
      cb = begin("beacon", `Beacon: header hash of ledger ${cer.beacon_ledger.toLocaleString()} from Horizon`);
      const r = await fetch(`${HORIZON[cfg.network]}/ledgers/${cer.beacon_ledger}`);
      if (!r.ok) {
        Object.assign(cb, { state: "skip", detail: "that ledger has not closed yet" }); push();
      } else {
        const lh = (await r.json()).hash as string;
        if (fin && fin.beacon_hash !== lh) fail(cb, "the beacon hash the opener recorded is not that ledger's hash", [["Horizon", s(lh)], ["recorded", s(fin.beacon_hash)]]);
        beacon = { name: `stellar ledger ${cer.beacon_ledger}`, hash: lh, iterExp: BEACON_ITER_EXP };
        pass(cb, `applied with 2^${BEACON_ITER_EXP} iterations of SHA-256`, [["ledger hash", s(lh)]]);
      }
    }

    c = begin("zkey", "snarkjs zkey verify: every contribution is a valid update of the one before");
    const result = await new Promise<any>((resolve, reject) => {
      const w = new Worker("/verify-worker.js");
      const copy = { r1cs: r1cs.slice(), ptau: ptau.slice(), head: head.slice(), beacon };
      w.onmessage = (e) => {
        const m = e.data;
        if (m.stage === "log") { a.log.push(m.line); push(); }
        else if (m.stage === "verified-head") {
          if (!m.ok) { w.terminate(); resolve({ ok: false }); return; }
          pass(c, `${m.ms} ms in this browser`);
        } else if (m.stage === "done") { w.terminate(); resolve(m); }
        else if (m.stage === "error") { w.terminate(); reject(new Error(m.error)); }
      };
      w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "worker failed")); };
      w.postMessage(copy, [copy.r1cs.buffer, copy.ptau.buffer, copy.head.buffer]);
    });
    if (c.state === "run") fail(c, "the key's contribution history does not verify against the circuit and stage one. Nobody should build on it; fork from the last good step");

    // 4. The final key and its verifying key, hashed the way the contract does.
    if (beacon) {
      c = begin("final", "Final key = last key + beacon, and it verifies");
      if (!result.ok) fail(c, "the final key does not verify");
      const hfin = await hex(result.final);
      if (!fin) {
        const enc = encodeSnarkjs(result.vk);
        a.final = { bytes: result.final, hash: hfin, cid: cidOf(hfin), vkHex: enc.hex, beaconHash: beacon.hash };
        pass(c, "not finalized on chain yet; this is the key finalize should record", [["sha256(final)", s(hfin)]]);
      } else {
        if (hfin !== fin.final_hash) fail(c, "recomputed final key differs from the one recorded", [["this browser", s(hfin)], ["recorded", s(fin.final_hash)]]);
        const stored = await hex(await bytes(`${cfg.blobBase}/zkeys/${fin.final_cid}.zkey`));
        if (stored !== fin.final_hash) fail(c, "the stored final key file differs from final_hash");
        pass(c, "byte for byte the key recorded on chain and stored", [["sha256(final)", s(hfin)]]);

        c = begin("vk", "Verifying key hash, encoded as the contract encodes it");
        const enc = encodeSnarkjs(result.vk);
        const vh = await hex(fromHex(enc.hex));
        if (vh !== fin.vk_hash) fail(c, "the verifying key's hash differs from vk_hash", [["this browser", s(vh)], ["vk_hash", s(fin.vk_hash)]]);
        pass(c, `${enc.hex.length / 2} bytes: alpha G1, beta, gamma, delta G2, ${result.vk.IC.length} IC points`, [["sha256(vk)", s(vh)]]);

        c = begin("registry", "Registry record matches");
        const rec = (await chain.lookup(vh).catch(() => null)) as Seal | null;
        if (!rec) fail(c, "the key is not registered");
        if (rec!.final_hash !== fin.final_hash || rec!.beacon_hash !== fin.beacon_hash || Number(rec!.ceremony_id) !== id) fail(c, "the registry record differs from the ceremony's");
        pass(c, `${rec!.contributors} contributors, ${rec!.attestations} attestation${rec!.attestations === 1 ? "" : "s"}`);
      }
    }
    a.verdict = "pass";
  } catch (e) {
    if (!(e instanceof Failed)) {
      const cur = a.checks.find((x) => x.state === "run");
      if (cur) Object.assign(cur, { state: "fail", detail: (e as Error).message });
      else a.checks.push({ id: "error", label: "Audit stopped", state: "fail", detail: (e as Error).message });
    }
    a.verdict = "fail";
  }
  a.ms = Math.round(performance.now() - t0);
  push();
  return a;
}

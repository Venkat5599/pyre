// Starting a ceremony from the browser. Every input is checked before it is
// used: the stage-one file against its published hash, the stored circuit and
// first key against the hashes made here, and the auth entry the relay returns
// against exactly the ceremony the user asked for, before the passkey signs.
import { xdr } from "@stellar/stellar-sdk";
import { keyId } from "./cid.js";
import { storeFile } from "./contribute.js";
import { assertOpenEntry, signaturePayload } from "./entry.js";
import { circuitPath } from "./files.js";
import { checkAssertion, signPayload } from "./passkey.js";
import { MAX_POWER, PTAU, powerFor, ptauUrl } from "./ptau.js";

async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
  return j;
}

function worker(msg, transfer) {
  return new Promise((resolve, reject) => {
    const w = new Worker("/open-worker.js");
    w.onmessage = (e) => {
      const m = e.data;
      if (m.stage === "log") return;
      w.terminate();
      if (m.stage === "error") reject(new Error(m.error)); else resolve(m);
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "worker failed")); };
    w.postMessage(msg, transfer);
  });
}

/** Circuit facts from the .r1cs header, and the stage-one file it needs. */
export async function readCircuit(r1cs) {
  if (new TextDecoder().decode(r1cs.subarray(0, 4)) !== "r1cs") throw new Error("this is not a .r1cs file (circom --r1cs output)");
  const { info } = await worker({ op: "info", r1cs: r1cs.slice() });
  if (!info.bn254) throw new Error("this circuit is not on BN254 (circom's default bn128); Pyre's Stellar contracts verify BN254");
  const power = powerFor(info);
  if (power > MAX_POWER) throw new Error(`the circuit needs a 2^${power} stage-one file; Pyre lists files up to 2^${MAX_POWER} for now`);
  return { info, power, ptau: { ...PTAU[power], url: ptauUrl(power) } };
}

/**
 * @param me the opener's passkey account (it becomes the ceremony's opener)
 * @param onStage progress callback
 */
export async function openCeremony(cfg, me, { r1cs, circuit, minContributors, delay }, onStage) {
  onStage("stage1");
  const r = await fetch(circuit.ptau.url);
  if (!r.ok) throw new Error(`could not download the stage-one file (${r.status})`);
  const ptau = new Uint8Array(await r.arrayBuffer());
  const ptauId = await keyId(ptau);
  if (ptauId.sha256 !== circuit.ptau.sha256) throw new Error("the stage-one file does not match its published hash");

  onStage("setup");
  const { key } = await worker({ op: "setup", r1cs: r1cs.slice(), ptau }, [ptau.buffer]);
  const k0 = new Uint8Array(key);

  onStage("upload");
  const circuitId = await keyId(r1cs);
  const k0Id = await keyId(k0);
  await storeFile(cfg, circuitPath(circuitId.cid), r1cs, circuitId);
  await storeFile(cfg, `zkeys/${k0Id.cid}.zkey`, k0, k0Id);

  onStage("prepare");
  const a = { account: me.address, circuitHash: circuitId.sha256, k0Hash: k0Id.sha256, ptauHash: circuit.ptau.sha256, minContributors, delay };
  const { entry: entryXdr } = await api("/api/open-prepare", a);
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, "base64");
  assertOpenEntry(cfg.ceremony, entry, a);
  const payload = signaturePayload(cfg.passphrase, entry);

  onStage("sign");
  const signature = await signPayload(me.credentialId, payload);
  await checkAssertion(me.publicKey, payload, signature);

  onStage("submit");
  const out = await api("/api/open-submit", { ...a, entry: entryXdr, signature });
  return { ...out, circuitCid: circuitId.cid, k0Cid: k0Id.cid, k0Hash: k0Id.sha256 };
}

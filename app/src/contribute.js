// One contribution, end to end. Every step checks what it was given:
// the downloaded key must hash to the on-chain head, the worker must verify it
// before building on it, and the auth entry the relay returns must authorize
// exactly this contribution before the passkey is asked to sign.
import { xdr } from "@stellar/stellar-sdk";
import { keyId } from "./cid.js";
import { assertContributeEntry, signaturePayload } from "./entry.js";
import { signPayload } from "./passkey.js";

async function api(path, body, raw) {
  const r = await fetch(path, raw
    ? { method: "POST", headers: { "content-type": "application/octet-stream" }, body }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
  return j;
}

const bytes = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download failed: ${url} (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
};

export const keyUrl = (cfg, cid) => `${cfg.blobBase}/zkeys/${cid}.zkey`;

/** The file and on-chain hash of the ceremony's current head. */
export async function headFile(cfg, chain, c) {
  const cid = c.count === 0 ? cfg.k0Cid : (await chain.step(cfg.ceremonyId, c.count)).file_cid;
  return { cid, url: keyUrl(cfg, cid) };
}

function runWorker(msg, onStage) {
  return new Promise((resolve, reject) => {
    const w = new Worker("/contribute-worker.js");
    w.onmessage = (e) => {
      const m = e.data;
      if (m.stage === "done") { w.terminate(); resolve(m.key); }
      else if (m.stage === "error") { w.terminate(); reject(new Error(m.error)); }
      else onStage(m.stage);
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "worker failed")); };
    w.postMessage(msg, [msg.prev.buffer]);
  });
}

/**
 * @param me {credentialId, address} the contributor's passkey and account
 * @param onStage (stage, detail) progress callback
 */
export async function contribute(cfg, chain, me, { typed, name }, onStage) {
  onStage("download");
  const c = await chain.ceremony(cfg.ceremonyId);
  if (c.beacon_ledger !== 0) throw new Error("this ceremony is closed");
  const head = await headFile(cfg, chain, c);
  const [prev, r1cs, ptau] = await Promise.all([bytes(head.url), bytes("/ceremony/circuit.r1cs"), bytes("/ceremony/stage1.ptau")]);
  const prevId = await keyId(prev);
  if (prevId.sha256 !== c.head) throw new Error("the downloaded key does not match the head recorded on Stellar");
  if ((await keyId(r1cs)).sha256 !== c.circuit_hash) throw new Error("the circuit file does not match the circuit recorded on Stellar");
  if ((await keyId(ptau)).sha256 !== c.ptau_hash) throw new Error("the stage-one file does not match the one recorded on Stellar");

  const next = await runWorker({ prev, r1cs, ptau, typed, name }, onStage);
  const nextId = await keyId(next);

  onStage("upload");
  const up = await api("/api/upload", next, true);
  if (up.cid !== nextId.cid || up.sha256 !== nextId.sha256) throw new Error("the stored file differs from the one made here");

  onStage("prepare");
  const a = { account: me.address, prevHash: prevId.sha256, newHash: nextId.sha256, cid: nextId.cid };
  const { entry: entryXdr } = await api("/api/prepare", a);
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, "base64");
  assertContributeEntry(cfg.ceremony, cfg.ceremonyId, entry, a);
  const payload = signaturePayload(cfg.passphrase, entry);

  onStage("sign");
  const signature = await signPayload(me.credentialId, payload);

  onStage("submit");
  const r = await api("/api/submit", { ...a, entry: entryXdr, signature });
  return { ...r, ...a, bytes: nextId.bytes };
}

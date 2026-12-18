// One contribution, end to end. Every step checks what it was given:
// the downloaded key must hash to the on-chain head, the worker must verify it
// before building on it, and the auth entry the relay returns must authorize
// exactly this contribution before the passkey is asked to sign.
import { xdr } from "@stellar/stellar-sdk";
import { upload } from "@vercel/blob/client";
import { keyId } from "./cid.js";
import { assertContributeEntry, signaturePayload } from "./entry.js";
import { checkAssertion, signPayload } from "./passkey.js";

async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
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
export async function headFile(cfg, chain, c, id) {
  const cid = c.count === 0 ? cfg.k0Cid : (await chain.step(id, c.count)).file_cid;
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
 * Upload straight to storage under the key's content address, with a token the
 * relay issues for exactly that path and size. Then read it back: the stored
 * bytes must hash to the key made here (the relay checks this again).
 */
async function storeKey(cfg, bytes, id) {
  const path = `zkeys/${id.cid}.zkey`;
  try {
    await upload(path, new Blob([bytes], { type: "application/octet-stream" }), {
      access: "public", handleUploadUrl: "/api/blob", contentType: "application/octet-stream",
      clientPayload: JSON.stringify({ sha256: id.sha256, bytes: bytes.length }),
      multipart: bytes.length > 8 * 1024 * 1024,
    });
  } catch (e) {
    // allowOverwrite is off: a file already at this address is fine only if it is this key.
    if (!/already exists/i.test(e?.message ?? "")) throw new Error(`upload failed: ${e?.message ?? e}`);
  }
  const back = await keyId(await bytesNoCache(keyUrl(cfg, id.cid)));
  if (back.sha256 !== id.sha256) throw new Error("the stored file differs from the one made here");
}

const bytesNoCache = async (url) => {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`could not read back the stored key (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
};

/**
 * @param id the ceremony to contribute to (liveCeremony in lib/pyre.ts)
 * @param me {credentialId, address} the contributor's passkey and account
 * @param onStage (stage, detail) progress callback
 */
export async function contribute(cfg, chain, id, me, { typed, name }, onStage) {
  onStage("download");
  const c = await chain.ceremony(id);
  if (c.beacon_ledger !== 0) throw new Error("this ceremony is closed");
  const head = await headFile(cfg, chain, c, id);
  const [prev, r1cs, ptau] = await Promise.all([bytes(head.url), bytes("/ceremony/circuit.r1cs"), bytes("/ceremony/stage1.ptau")]);
  const prevId = await keyId(prev);
  if (prevId.sha256 !== c.head) throw new Error("the downloaded key does not match the head recorded on Stellar");
  if ((await keyId(r1cs)).sha256 !== c.circuit_hash) throw new Error("the circuit file does not match the circuit recorded on Stellar");
  if ((await keyId(ptau)).sha256 !== c.ptau_hash) throw new Error("the stage-one file does not match the one recorded on Stellar");

  const next = await runWorker({ prev, r1cs, ptau, typed, name }, onStage);
  const nextId = await keyId(next);

  onStage("upload");
  await storeKey(cfg, next, nextId);

  onStage("prepare");
  const a = { ceremonyId: id, account: me.address, prevHash: prevId.sha256, newHash: nextId.sha256, cid: nextId.cid };
  const { entry: entryXdr } = await api("/api/prepare", a);
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, "base64");
  assertContributeEntry(cfg.ceremony, id, entry, a);
  const payload = signaturePayload(cfg.passphrase, entry);

  onStage("sign");
  const signature = await signPayload(me.credentialId, payload);
  await checkAssertion(me.publicKey, payload, signature);

  onStage("submit");
  const r = await api("/api/submit", { ...a, entry: entryXdr, signature });
  return { ...r, ...a, bytes: nextId.bytes };
}

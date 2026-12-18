// Close, finalize and attest from the browser, signed by the user's passkey and
// paid by the relay. The auth entry is checked against exactly the call asked
// for before the passkey is asked to sign.
import { xdr } from "@stellar/stellar-sdk";
import { actionCall } from "./actions.js";
import { assertCallEntry, signaturePayload } from "./entry.js";
import { checkAssertion, signPayload } from "./passkey.js";

async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
  return j;
}

/** Contract error codes the user can act on, in words. */
const WORDS = {
  "contract error #3": "this passkey has already attested this key",
  "Error(Contract, #3)": "this passkey has already attested this key",
};
const explain = (m) => Object.entries(WORDS).reduce((s, [k, v]) => (s.includes(k) ? `${s} (${v})` : s), m);

export async function act(cfg, me, request, onStage = () => {}) {
  const a = { ...request, account: me.address };
  onStage("prepare");
  let prep;
  try { prep = await api("/api/act-prepare", a); } catch (e) { throw new Error(explain(e.message)); }
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(prep.entry, "base64");
  const call = actionCall(cfg, a);
  assertCallEntry(call.contract, call.fn, call.args, entry, a.account);
  const payload = signaturePayload(cfg.passphrase, entry);
  onStage("sign");
  const signature = await signPayload(me.credentialId, payload);
  await checkAssertion(me.publicKey, payload, signature);
  onStage("submit");
  return api("/api/act-submit", { ...a, entry: prep.entry, signature });
}

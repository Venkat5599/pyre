// Auth-entry checks shared by the browser and the relay. The browser runs them
// before asking the passkey to sign, so a tampered relay cannot get a signature
// for anything but the contribution the user is making; the relay runs them
// before paying fees for it.
import { Address, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";

export class EntryError extends Error {}

export function contributeArgs(ceremonyId, a) {
  return [
    nativeToScVal(BigInt(ceremonyId), { type: "u64" }),
    nativeToScVal(Buffer.from(a.prevHash, "hex")),
    nativeToScVal(Buffer.from(a.newHash, "hex")),
    nativeToScVal(a.cid, { type: "string" }),
  ];
}

/**
 * `entry` must authorize exactly one call: `contribute` on `ceremonyContract`
 * with (ceremonyId, prevHash, newHash, cid), for `a.account`, nothing nested.
 */
export function assertContributeEntry(ceremonyContract, ceremonyId, entry, a) {
  const cred = entry.credentials();
  if (cred.switch().name !== "sorobanCredentialsAddress") throw new EntryError("expected address credentials");
  if (Address.fromScAddress(cred.address().address()).toString() !== a.account) throw new EntryError("entry is for another account");
  const inv = entry.rootInvocation();
  if (inv.subInvocations().length) throw new EntryError("entry has sub-invocations");
  const fn = inv.function();
  if (fn.switch().name !== "sorobanAuthorizedFunctionTypeContractFn") throw new EntryError("entry is not a contract call");
  const call = fn.contractFn();
  if (Address.fromScAddress(call.contractAddress()).toString() !== ceremonyContract) throw new EntryError("entry is for another contract");
  if (call.functionName().toString() !== "contribute") throw new EntryError("entry is not contribute");
  const got = call.args().map((v) => v.toXDR("hex"));
  const want = contributeArgs(ceremonyId, a).map((v) => v.toXDR("hex"));
  if (got.length !== want.length || got.some((g, i) => g !== want[i])) throw new EntryError("entry arguments differ from the contribution");
}

/** The 32 bytes the passkey signs: SHA-256 of the Soroban authorization preimage. */
export function signaturePayload(passphrase, entry) {
  const cred = entry.credentials().address();
  const pre = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(new xdr.HashIdPreimageSorobanAuthorization({
    networkId: hash(Buffer.from(passphrase)),
    nonce: cred.nonce(),
    signatureExpirationLedger: cred.signatureExpirationLedger(),
    invocation: entry.rootInvocation(),
  }));
  return hash(pre.toXDR());
}

/** pyre-account's Signature struct as the ScVal map Soroban expects (keys sorted). */
export function signatureScVal(s) {
  const field = (k) => {
    if (typeof s?.[k] !== "string" || !/^([0-9a-f]{2})*$/.test(s[k])) throw new EntryError(`signature.${k} must be hex`);
    return xdr.ScVal.scvBytes(Buffer.from(s[k], "hex"));
  };
  if (s?.signature?.length !== 128) throw new EntryError("signature.signature must be r|s, 64 bytes hex");
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("authenticator_data"), val: field("authenticatorData") }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("client_data_json"), val: field("clientDataJSON") }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signature"), val: field("signature") }),
  ]);
}

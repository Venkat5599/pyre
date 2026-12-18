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

/** Arguments of `open`, in the order the contract authorizes them (all of them, opener first). */
export function openArgs(a) {
  return [
    new Address(a.account).toScVal(),
    nativeToScVal(Buffer.from(a.circuitHash, "hex")),
    nativeToScVal(Buffer.from(a.k0Hash, "hex")),
    nativeToScVal(Buffer.from(a.ptauHash, "hex")),
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Bn254")]),
    nativeToScVal(a.minContributors, { type: "u32" }),
    nativeToScVal(a.delay, { type: "u32" }),
  ];
}

/**
 * `entry` must authorize exactly one call, `fnName` on `contract` with `want`
 * arguments, for `account`, with nothing nested.
 */
export function assertCallEntry(contract, fnName, want, entry, account) {
  const cred = entry.credentials();
  if (cred.switch().name !== "sorobanCredentialsAddress") throw new EntryError("expected address credentials");
  if (Address.fromScAddress(cred.address().address()).toString() !== account) throw new EntryError("entry is for another account");
  const inv = entry.rootInvocation();
  if (inv.subInvocations().length) throw new EntryError("entry has sub-invocations");
  const fn = inv.function();
  if (fn.switch().name !== "sorobanAuthorizedFunctionTypeContractFn") throw new EntryError("entry is not a contract call");
  const call = fn.contractFn();
  if (Address.fromScAddress(call.contractAddress()).toString() !== contract) throw new EntryError("entry is for another contract");
  if (call.functionName().toString() !== fnName) throw new EntryError(`entry is not ${fnName}`);
  const got = call.args().map((v) => v.toXDR("hex"));
  const exp = want.map((v) => v.toXDR("hex"));
  if (got.length !== exp.length || got.some((g, i) => g !== exp[i])) throw new EntryError(`entry arguments differ from the ${fnName} call`);
}

/** `contribute` on `ceremonyContract` with (ceremonyId, prevHash, newHash, cid), for `a.account`. */
export function assertContributeEntry(ceremonyContract, ceremonyId, entry, a) {
  assertCallEntry(ceremonyContract, "contribute", contributeArgs(ceremonyId, a), entry, a.account);
}

/** `open` on `ceremonyContract` with exactly the ceremony the user asked for, opened by `a.account`. */
export function assertOpenEntry(ceremonyContract, entry, a) {
  assertCallEntry(ceremonyContract, "open", openArgs(a), entry, a.account);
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

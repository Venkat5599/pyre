// Proof of work for account creation. Deploying a passkey account costs the
// fee sponsor real fees, and anyone can make passkeys, so the browser spends a
// couple of seconds of CPU per new credential first. The stamp is bound to the
// credential and its public key, so it cannot be reused for another one, and
// reusing it for the same credential is harmless: that deploy is idempotent.
import { sha256 } from "@noble/hashes/sha2.js";

export const STAMP_BITS = 22;

const enc = new TextEncoder();
const preimage = (publicKey, credentialId, nonce) => enc.encode(`pyre-account:${publicKey}:${credentialId}:${nonce}`);

function leadingZeroBits(h) {
  let n = 0;
  for (const b of h) {
    if (b === 0) { n += 8; continue; }
    return n + Math.clz32(b) - 24;
  }
  return n;
}

export function stampOk(publicKey, credentialId, nonce, bits = STAMP_BITS) {
  if (!Number.isSafeInteger(nonce) || nonce < 0) return false;
  return leadingZeroBits(sha256(preimage(publicKey, credentialId, nonce))) >= bits;
}

/** Find a nonce, yielding to the page every batch so it stays responsive. */
export async function makeStamp(publicKey, credentialId, bits = STAMP_BITS, onProgress) {
  const batch = 50000;
  for (let start = 0; ; start += batch) {
    for (let nonce = start; nonce < start + batch; nonce++) {
      if (leadingZeroBits(sha256(preimage(publicKey, credentialId, nonce))) >= bits) return nonce;
    }
    onProgress?.(start + batch);
    await new Promise((r) => setTimeout(r, 0));
  }
}

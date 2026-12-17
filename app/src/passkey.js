// Passkeys: create one (its P-256 public key becomes the account's signer) and
// sign a Soroban signature payload with it.
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

export function supported() {
  return typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials;
}

/** New passkey on this device. Returns its id and uncompressed public key (hex, 04|x|y). */
export async function createPasskey() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Pyre" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Pyre contributor", displayName: "Pyre contributor" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      timeout: 120000,
    },
  });
  const spki = new Uint8Array(cred.response.getPublicKey());
  // P-256 SubjectPublicKeyInfo: 26-byte header, then the 65-byte point.
  if (cred.response.getPublicKeyAlgorithm() !== -7 || spki.length !== 91 || spki[26] !== 0x04) {
    throw new Error("this authenticator did not give a P-256 key");
  }
  return { credentialId: b64url(cred.rawId), publicKey: hex(spki.slice(26)) };
}

/** DER ECDSA signature -> 64-byte r|s with s in low form, as Soroban requires. */
export function derToLowS(der) {
  const d = new Uint8Array(der);
  if (d[0] !== 0x30) throw new Error("not a DER signature");
  let i = 2;
  const int = () => {
    if (d[i] !== 0x02) throw new Error("bad DER integer");
    const len = d[i + 1];
    const v = d.slice(i + 2, i + 2 + len);
    i += 2 + len;
    return BigInt("0x" + (hex(v) || "0"));
  };
  const r = int();
  let s = int();
  if (s > P256_N / 2n) s = P256_N - s;
  const pad = (x) => x.toString(16).padStart(64, "0");
  return pad(r) + pad(s);
}

/**
 * The account contract's checks, run here first (contracts/account __check_auth):
 * flags UP and UV set, clientDataJSON has exactly one "type":"webauthn.get" and
 * exactly one "challenge" equal to the payload, and the P-256 signature over
 * authenticatorData || SHA-256(clientDataJSON) verifies against the account's
 * key. A failure here names the cause instead of a generic on-chain refusal.
 */
export async function checkAssertion(publicKeyHex, payload, sig) {
  const bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  const ad = bytes(sig.authenticatorData), cdj = bytes(sig.clientDataJSON);
  if (ad.length < 37) throw new Error("the authenticator returned malformed authenticator data");
  if (!(ad[32] & 0x01)) throw new Error("the authenticator did not report user presence (UP flag)");
  if (!(ad[32] & 0x04)) throw new Error("the authenticator did not verify you (UV flag): it needs a PIN, fingerprint or face check. Set one up for this passkey's provider and try again");
  const text = new TextDecoder().decode(cdj);
  const count = (needle) => text.split(needle).length - 1;
  if (count('"type":"webauthn.get"') !== 1) throw new Error(`unexpected clientDataJSON type: ${text.slice(0, 120)}`);
  if (count(`"challenge":"${b64url(payload)}"`) !== 1) throw new Error(`clientDataJSON does not carry the transaction payload as its challenge: ${text.slice(0, 160)}`);
  const key = await crypto.subtle.importKey("raw", bytes(publicKeyHex), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const msg = new Uint8Array(ad.length + 32);
  msg.set(ad);
  msg.set(new Uint8Array(await crypto.subtle.digest("SHA-256", cdj)), ad.length);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(sig.signature), msg);
  if (!ok) throw new Error("this passkey's signature does not verify against the key its account was created with. Was the passkey replaced, or synced from another provider?");
}

/** Sign `payload` (32 bytes) with the passkey `credentialId`. */
export async function signPayload(credentialId, payload) {
  const a = await navigator.credentials.get({
    publicKey: {
      challenge: payload,
      allowCredentials: [{ type: "public-key", id: fromB64url(credentialId) }],
      userVerification: "required",
      timeout: 120000,
    },
  });
  return {
    authenticatorData: hex(a.response.authenticatorData),
    clientDataJSON: hex(a.response.clientDataJSON),
    signature: derToLowS(a.response.signature),
  };
}

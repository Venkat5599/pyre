// Content addresses for key files: the raw-codec CIDv1 of the file's SHA-256
// (multibase "b", base32), the same name the ceremony contract records.
const B32 = "abcdefghijklmnopqrstuvwxyz234567";

export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

export function cidFromSha256(digest) {
  if (digest.length !== 32) throw new Error("expected a 32-byte SHA-256 digest");
  const bytes = [0x01, 0x55, 0x12, 0x20, ...digest];
  let bits = 0, val = 0, out = "b";
  for (const b of bytes) {
    val = ((val << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function keyId(bytes) {
  const d = await sha256(bytes);
  return { sha256: toHex(d), cid: cidFromSha256(d), bytes: bytes.length };
}

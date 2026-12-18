// The public stage-one files a ceremony may start from: the PSE perpetual
// powers-of-tau series (pot28_0080), whose own transcript is public. A
// ceremony records the file's SHA-256 at open; the browser downloads the file
// straight from PSE (CORS is open) and checks it against that hash.
export const PTAU_BASE = "https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080";

/** power -> { sha256, bytes }: 2^power is the largest circuit domain the file supports. */
export const PTAU = {
  8: { sha256: "5c411c13838e8e3ff80b6f87b81a0a92a66d2e64e82dd6af88ffc8ea89a548f6", bytes: 388242 },
  9: { sha256: "67e59e346767e179a5bd88b4789a56ce376708244c01a32b520ee208dbfb2595", bytes: 683154 },
  10: { sha256: "75b53cf75b5a1068d3a19575bf8164231b8a4babbf15383490de9c0144a15bf8", bytes: 1272978 },
  11: { sha256: "e6569fe93a6a3ba25b1d0aee9e314fee91820e4989b6b0eb34518b0149862284", bytes: 2452626 },
  12: { sha256: "35e163120e724a60853d0dd76ec54037f7c7b00584392255f71a4341d5a05c50", bytes: 4811922 },
  13: { sha256: "ccee28086e4b81d81a6e16fdee054d1dbd5276362e2662d4205d31de45cb930f", bytes: 9530514 },
  14: { sha256: "3ca1149e9349b22b0ee0649399cfb787677129b7b1189d1899fc0d615d9583db", bytes: 18967698 },
  15: { sha256: "4a8eb5a754ed4710d6ad603c2e1a89c72325a448e4474f8694d2c71c7c272f3d", bytes: 37842066 },
  16: { sha256: "ed3622a7c79b0b49aadd134ebbc5b77df8c8c59bccebdfd0d9bf2c1a51561cf9", bytes: 75590802 },
};
export const MAX_POWER = 16;

export const ptauUrl = (power) => `${PTAU_BASE}/ppot_0080_${String(power).padStart(2, "0")}.ptau`;

/** The known file with this hash, or null. */
export function ptauByHash(sha256) {
  for (const [p, f] of Object.entries(PTAU)) if (f.sha256 === sha256) return { power: Number(p), ...f, url: ptauUrl(p) };
  return null;
}

/**
 * Smallest power that fits the circuit, as snarkjs zkey new computes it:
 * cirPower = floor(log2(nConstraints + nPubInputs + nOutputs)) + 1, so the
 * domain is the smallest power of two strictly above that count.
 */
export function powerFor({ nConstraints, nPubInputs, nOutputs }) {
  const n = nConstraints + nPubInputs + nOutputs;
  let p = 0;
  while (2 ** p <= n) p++;
  return Math.max(p, 8);
}

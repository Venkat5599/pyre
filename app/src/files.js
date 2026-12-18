// Where a ceremony's public files live. Everything is found from what the
// ceremony recorded on chain, so any ceremony, for any circuit, works the same:
//   circuit   <blob>/circuits/<cid(circuit_hash)>.r1cs   (uploaded by the opener)
//   stage one the PSE file whose SHA-256 is ptau_hash     (src/ptau.js)
//   keys      <blob>/zkeys/<cid(key hash)>.zkey
// Every download is checked against its hash before it is used.
import { cidFromSha256, fromHex } from "./cid.js";
import { ptauByHash } from "./ptau.js";

export const cidOf = (hex) => cidFromSha256(fromHex(hex));
export const circuitPath = (cid) => `circuits/${cid}.r1cs`;
export const keyPath = (cid) => `zkeys/${cid}.zkey`;

export function ceremonyFiles(cfg, c) {
  const circuitCid = cidOf(c.circuit_hash);
  const ptau = ptauByHash(c.ptau_hash);
  return {
    circuitCid,
    r1cs: `${cfg.blobBase}/${circuitPath(circuitCid)}`,
    ptau: ptau?.url ?? null,
    ptauPower: ptau?.power ?? null,
    ptauBytes: ptau?.bytes ?? null,
  };
}

export const keyUrl = (cfg, cid) => `${cfg.blobBase}/${keyPath(cid)}`;

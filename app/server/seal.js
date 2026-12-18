// Public, read-only seal status for any verifying key, straight from the
// registry contract. Two shapes of the same answer:
//   GET /api/seal?vk=<64 hex>[&min=N]   JSON, for scripts and CI
//   GET /api/badge?vk=<64 hex>[&min=N]  SVG, for a README
// Nothing is cached in Pyre: every request simulates registry.lookup on the
// network the app is configured for and reports the ledger it read at.
import { reader as makeReader } from "../src/chain.js";
import { HttpError } from "./errors.js";

const HEX64 = /^[0-9a-f]{64}$/;

export function parseQuery(url) {
  const q = new URL(url).searchParams;
  const vk = (q.get("vk") ?? "").toLowerCase().replace(/^0x/, "");
  if (!HEX64.test(vk)) throw new HttpError(400, "vk must be the 32-byte verifying key hash, 64 hex characters");
  const min = q.has("min") ? Number(q.get("min")) : 1;
  if (!Number.isInteger(min) || min < 0 || min > 1000) throw new HttpError(400, "min must be an integer from 0 to 1000");
  return { vk, min };
}

/** The registry's record for `vk`, and whether it has at least `min` attestations. */
export async function sealStatus(c, { vk, min }, reader = makeReader(c)) {
  const [rec, ledger] = await Promise.all([reader.lookup(vk), reader.latestLedger()]);
  const base = { network: c.network, registry: c.registry, vk_hash: vk, min_attestations: min, read_at_ledger: ledger };
  if (!rec) return { ...base, registered: false, sealed: false };
  return {
    ...base,
    registered: true,
    sealed: rec.attestations >= min,
    ceremony_id: Number(rec.ceremony_id),
    contributors: rec.contributors,
    attestations: rec.attestations,
    beacon_ledger: rec.beacon_ledger,
    beacon_hash: rec.beacon_hash,
    final_hash: rec.final_hash,
    final_url: `${c.blobBase}/zkeys/${rec.final_cid}.zkey`,
    registered_ledger: rec.registered_ledger,
    explorer: `${c.explorer}/contract/${c.registry}`,
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
// Verdana 11px advance widths are close enough to ~6.5px per character for a badge.
const width = (s) => Math.round(s.length * 6.1) + 12;

/** A two-part flat badge. Colours meet 4.5:1 against white text. */
export function badgeSvg(s) {
  const left = "pyre key";
  const right = !s.registered ? "not registered"
    : !s.sealed ? `${s.contributors} contributors · ${s.attestations}/${s.min_attestations} attestations`
    : `sealed · ${s.contributors} contributors · ${s.attestations} attestation${s.attestations === 1 ? "" : "s"}`;
  const color = !s.registered ? "#b42318" : !s.sealed ? "#8a5a00" : "#1d7a3a";
  const lw = width(left), rw = width(right), w = lw + rw;
  const title = `${left}: ${right} (${s.network}, ledger ${s.read_at_ledger})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<rect width="${lw}" height="20" fill="#3a3a3a"/><rect x="${lw}" width="${rw}" height="20" fill="${color}"/>
<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle">
<text x="${lw / 2}" y="14">${esc(left)}</text><text x="${lw + rw / 2}" y="14">${esc(right)}</text>
</g></svg>`;
}

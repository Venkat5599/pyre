// The calls a passkey holder can make through the relay after a ceremony is
// open: the opener closes it (commit_beacon) and finalizes it; anyone attests a
// finished key. One definition, used by the browser to check the auth entry
// before signing and by the relay to build and check the transaction.
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";

export const ACTIONS = ["commit_beacon", "finalize", "attest"];

const HEX = (n) => new RegExp(`^[0-9a-f]{${n}}$`);
const CID = /^bafkrei[a-z2-7]{52}$/;
// alpha G1 (64) + beta, gamma, delta G2 (3 x 128) + at least one IC point (64); at most 256 IC points.
const VK_MIN = 64 + 3 * 128 + 64, VK_MAX = 64 + 3 * 128 + 256 * 64;

export class ActionError extends Error {}

/** Validate an action request; throws ActionError with a message for the user. */
export function checkAction(a) {
  if (!ACTIONS.includes(a?.action)) throw new ActionError(`action must be one of ${ACTIONS.join(", ")}`);
  if (a.action !== "attest" && (!Number.isSafeInteger(a.id) || a.id < 1)) throw new ActionError("id must be a ceremony id");
  if (a.action === "commit_beacon" && (!Number.isSafeInteger(a.ledger) || a.ledger < 1)) throw new ActionError("ledger must be a ledger number");
  if (a.action === "finalize") {
    if (typeof a.vkHex !== "string" || !/^([0-9a-f]{2})+$/.test(a.vkHex) || a.vkHex.length / 2 < VK_MIN || a.vkHex.length / 2 > VK_MAX || (a.vkHex.length / 2 - 448) % 64 !== 0) {
      throw new ActionError("vkHex must be the encoded verifying key");
    }
    if (!HEX(64).test(a.beaconHash ?? "") || !HEX(64).test(a.finalHash ?? "")) throw new ActionError("beaconHash and finalHash must be 32 bytes hex");
    if (!CID.test(a.finalCid ?? "")) throw new ActionError("finalCid must be a raw sha2-256 CIDv1");
  }
  if (a.action === "attest" && !HEX(64).test(a.vkHash ?? "")) throw new ActionError("vkHash must be 32 bytes hex");
}

/** Contract, function and arguments of the call, exactly as the contract authorizes them. */
export function actionCall(cfg, a) {
  const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
  const b = (h) => nativeToScVal(Buffer.from(h, "hex"));
  switch (a.action) {
    case "commit_beacon":
      return { contract: cfg.ceremony, fn: "commit_beacon", args: [u64(a.id), nativeToScVal(a.ledger, { type: "u32" })] };
    case "finalize":
      return { contract: cfg.ceremony, fn: "finalize", args: [u64(a.id), b(a.vkHex), b(a.beaconHash), b(a.finalHash), nativeToScVal(a.finalCid, { type: "string" })] };
    case "attest":
      return { contract: cfg.registry, fn: "attest", args: [b(a.vkHash), new Address(a.account).toScVal()] };
    default:
      throw new ActionError("unknown action");
  }
}

// The passkey account a person signs with, created once per browser. Shared by
// Contribute and Start a ceremony.
import { createPasskey } from "../passkey.js";
import { makeStamp } from "../stamp.js";
import type { Config, Me } from "@/lib/pyre";

export async function ensureAccount(cfg: Config, me: Me | null, setMe: (m: Me) => void, note: (s: string) => void): Promise<Me> {
  if (me) return me;
  note("Creating a passkey on this device");
  const pk = await createPasskey();
  note("Doing a few seconds of work so new accounts cannot be spammed");
  const stamp = await makeStamp(pk.publicKey, pk.credentialId);
  note("Setting up your Stellar account. Pyre pays for it");
  const res = await fetch("/api/account", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...pk, stamp }) });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || "account setup failed");
  const m: Me = { ...pk, address: j.address, network: cfg.network, ceremony: cfg.ceremony };
  setMe(m);
  return m;
}

// What a person can do next on a ceremony's page, signed with their passkey:
// contribute (open), close it with a beacon (opener), finalize it (opener,
// after the beacon ledger), and attest a finished key (anyone, once).
import { Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ChainLink, Panel } from "@/components/pyre";
import { act } from "../act.js";
import { storeFile } from "../contribute.js";
import { supported } from "../passkey.js";
import { ensureAccount } from "@/lib/account";
import { audit } from "@/lib/audit";
import { fmt, type Row, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";

const MARGIN = 12; // ledgers on top of the delay, so the close is not refused for landing a ledger late

type Result = { text: string; tx?: string; extra?: string } | null;

export function CeremonyActions({ r }: { r: Row }) {
  const { cfg, chain, me, setMe, ledger, refresh } = usePyre();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Result>(null);
  const [copied, setCopied] = useState(false);
  if (!cfg || !chain) return null;

  /** Clipboard API first; falls back to a selected textarea where the API is blocked (unfocused tab, older browsers). */
  async function copyInvite() {
    const link = `${location.origin}/#/contribute?c=${r.id}`;
    let ok = false;
    try { await navigator.clipboard.writeText(link); ok = true; } catch {
      const t = document.createElement("textarea");
      t.value = link; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select();
      ok = document.execCommand("copy");
      t.remove();
    }
    if (!ok) { setErr(`Copy this link: ${link}`); return; }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  const isOpener = !!me && me.address === r.c.opener;
  const open = !r.c.beacon_ledger;
  const left = Math.max(0, r.c.min_contributors - r.c.count);
  const beaconPassed = !!r.c.beacon_ledger && ledger !== null && ledger > r.c.beacon_ledger;

  async function run(fn: () => Promise<Result>) {
    setBusy(true); setErr(""); setDone(null);
    try { setDone(await fn()); void refresh(); }
    catch (e) { const x = e as Error; setErr(x.name === "NotAllowedError" ? "The passkey prompt was cancelled or timed out." : x.message); }
    finally { setBusy(false); setNote(""); }
  }

  const close = () => run(async () => {
    const latest = (await chain.latestLedger()) as number;
    const target = latest + r.c.delay + MARGIN;
    setNote("Sign to close");
    const out = await act(cfg, me!, { action: "commit_beacon", id: r.id, ledger: target });
    return { text: `Closed. The beacon is ledger ${fmt(target)}, about ${Math.round(((target - latest) * 5) / 60)} minutes from now. Finalize after it closes.`, tx: out.tx };
  });

  /** Re-run the whole transcript here first: finalize and attest only what this browser verified. */
  async function verified() {
    setNote("Re-checking every step and applying the beacon in this browser");
    const a = await audit(cfg!, chain as never, r.id, () => {});
    if (a.verdict !== "pass") throw new Error(`verification failed: ${a.checks.find((c) => c.state === "fail")?.detail ?? "see Verify it yourself below"}`);
    return a;
  }

  const finalize = () => run(async () => {
    const a = await verified();
    if (!a.final) throw new Error("the beacon could not be applied yet");
    setNote("Storing the final key");
    await storeFile(cfg, `zkeys/${a.final.cid}.zkey`, a.final.bytes, { sha256: a.final.hash, cid: a.final.cid });
    setNote("Sign to finalize");
    const out = await act(cfg, me!, { action: "finalize", id: r.id, vkHex: a.final.vkHex, beaconHash: a.final.beaconHash, finalHash: a.final.hash, finalCid: a.final.cid });
    return { text: `Finalized and registered. Verifying key hash ${out.vkHash.slice(0, 16)}…`, tx: out.tx, extra: out.vkHash };
  });

  const attest = () => run(async () => {
    const acct = await ensureAccount(cfg, me, setMe, setNote);
    await verified();
    setNote("Sign your attestation");
    const out = await act(cfg, acct, { action: "attest", vkHash: r.fin!.vk_hash });
    return { text: `Attested. This key now has ${out.attestations} attestation${out.attestations === 1 ? "" : "s"}.`, tx: out.tx };
  });

  let body: React.ReactNode = null;
  if (open) {
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          {r.c.count} contribution{r.c.count === 1 ? "" : "s"} so far{left > 0 ? `; it can close after ${left} more.` : "; enough to close."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button className="h-9 rounded-full px-4" nativeButton={false} render={<a href={href(`/contribute?c=${r.id}`)} />}>Contribute</Button>
          <Button variant="outline" className="h-9 rounded-full px-4" onClick={copyInvite}><Copy className="size-3.5" aria-hidden />{copied ? "Copied" : "Copy invite link"}</Button>
          {isOpener && <Button variant="outline" className="h-9 rounded-full px-4" onClick={close} disabled={busy || left > 0 || !supported()}>Close with a beacon</Button>}
        </div>
        {isOpener && <p className="text-xs text-muted-foreground">You opened this ceremony with this passkey. Closing fixes a ledger {fmt(r.c.delay)}+ ledgers ahead as the beacon, so nobody knows it when the last contribution lands.</p>}
      </>
    );
  } else if (!r.fin) {
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          {beaconPassed ? <>Beacon ledger <span className="num">{fmt(r.c.beacon_ledger)}</span> has closed. The opener can finalize.</>
            : <>Waiting for beacon ledger <span className="num">{fmt(r.c.beacon_ledger)}</span>{ledger !== null && <>, about {Math.max(1, Math.round(((r.c.beacon_ledger - ledger) * 5) / 60))} minutes away</>}.</>}
        </p>
        {isOpener && <Button className="h-9 self-start rounded-full px-4" onClick={finalize} disabled={busy || !beaconPassed || !supported()}>Verify and finalize</Button>}
        {isOpener && <p className="text-xs text-muted-foreground">Your browser re-runs every step, applies the beacon, stores the final key and records its hash. The registry entry is added in the same go.</p>}
      </>
    );
  } else {
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          Finished. {r.seal ? <>It has <span className="num">{r.seal.attestations}</span> attestation{r.seal.attestations === 1 ? "" : "s"}.</> : "Not registered yet."} An attestation says: I re-ran this whole ceremony and got this key.
        </p>
        {r.seal && <Button className="h-9 self-start rounded-full px-4" onClick={attest} disabled={busy || !supported()}>Verify and attest</Button>}
      </>
    );
  }

  return (
    <Panel title="Next step" id="next-h">
      {body}
      <p role="status" aria-live="polite" className="text-sm text-ink-2 empty:hidden">{note}</p>
      {done && (
        <p className="act-done rounded-xl bg-good-wash p-3 text-sm text-good">
          {done.text} {done.tx && <>Transaction <ChainLink kind="tx" id={done.tx} text={`${done.tx.slice(0, 10)}…`} />.</>}
        </p>
      )}
      {err && <p role="alert" className="act-err rounded-xl bg-bad-wash p-3 text-sm text-bad">{err}</p>}
    </Panel>
  );
}

import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChainLink, Facts, FileLink, PageTitle, Panel, Reading, Shell, StatusBadge } from "@/components/pyre";
import { Tally } from "@/pages/overview";
import { contribute } from "../contribute.js";
import { createPasskey, supported } from "../passkey.js";
import { makeStamp } from "../stamp.js";
import { ago, fmt, type Me, short, statusOf, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

const STAGES: [string, string][] = [
  ["download", "Download the current key and check it against Stellar"],
  ["verify", "Check the key builds on the circuit and the public stage one"],
  ["contribute", "Mix in your randomness, then throw it away"],
  ["upload", "Store your new key under its content address"],
  ["prepare", "Build the transaction and check exactly what you will sign"],
  ["sign", "Sign with your passkey"],
  ["submit", "Record it on Stellar"],
];
type StageState = "" | "now" | "done" | "failed";

function StageIcon({ state }: { state: StageState }) {
  if (state === "done") return <Check className="size-4 text-good" aria-hidden />;
  if (state === "now") return <LoaderCircle className="size-4 animate-spin text-amber-ink" aria-hidden />;
  if (state === "failed") return <X className="size-4 text-bad" aria-hidden />;
  return <Circle className="size-4 text-foreground/25" aria-hidden />;
}

interface Done { index: number; tx: string; cid: string; newHash: string }

function Flow() {
  const { cfg, chain, rows, me, setMe, refresh } = usePyre();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [states, setStates] = useState<Record<string, StageState>>({});
  const [done, setDone] = useState<Done | null>(null);
  const [err, setErr] = useState("");
  const r = cfg ? rows[cfg.ceremonyId] : undefined;
  if (!cfg || !chain || !r) return <Reading />;
  if (r.c.beacon_ledger) {
    return <Panel title="Contributions are closed"><p className="text-sm text-muted-foreground">Ceremony {r.id} stopped taking contributions when its beacon ledger was fixed.</p></Panel>;
  }

  async function ensureAccount(): Promise<Me> {
    if (me) return me;
    setNote("Creating a passkey on this device");
    const pk = await createPasskey();
    setNote("Doing a few seconds of work so new accounts cannot be spammed");
    const stamp = await makeStamp(pk.publicKey, pk.credentialId);
    setNote("Setting up your Stellar account. Pyre pays for it");
    const res = await fetch("/api/account", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...pk, stamp }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "account setup failed");
    const m: Me = { ...pk, address: j.address, network: cfg!.network, ceremony: cfg!.ceremony };
    setMe(m);
    return m;
  }

  async function run() {
    setBusy(true); setErr(""); setDone(null); setStates({});
    const seen: string[] = [];
    let current = "";
    try {
      // The relay refuses an account seen in the ceremony's last 10 steps; say so before doing the work.
      if (me && r!.steps.slice(-10).some((x) => x.contributor === me.address)) {
        throw new Error("This passkey contributed to this ceremony recently. Let others go first, or contribute from another device.");
      }
      const acct = await ensureAccount();
      setNote("");
      const out = await contribute(cfg, chain, acct, { typed, name: "pyre web" }, (stage: string) => {
        current = stage; seen.push(stage);
        setStates(Object.fromEntries(STAGES.map(([k]) => [k, k === stage ? "now" : seen.includes(k) ? "done" : ""])) as Record<string, StageState>);
      });
      setStates(Object.fromEntries(STAGES.map(([k]) => [k, "done"])));
      setTyped("");
      setDone(out as Done);
      void refresh();
    } catch (e) {
      const x = e as Error;
      setNote("");
      if (current) setStates((s) => ({ ...s, [current]: "failed" }));
      setErr(x.name === "NotAllowedError" ? "The passkey prompt was cancelled or timed out." : x.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="flow-h" className="flex min-w-0 flex-col gap-5 rounded-2xl bg-card p-6 ring-1 ring-foreground/8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="flow-h" className="text-base font-medium">Add your contribution</h2>
        <StatusBadge status={statusOf(r, null)} />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="typed" className="text-sm font-medium">Extra randomness <span className="font-normal text-muted-foreground">(optional)</span></label>
        <Input id="typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false}
          placeholder="Type anything" className="h-10 border-field-edge bg-background" disabled={busy} />
        <p className="text-xs text-muted-foreground">It is mixed in with 64 random bytes your browser makes. Neither leaves the worker that uses them.</p>
      </div>
      {!supported() && <p role="alert" className="text-sm text-bad">This browser has no passkey support, so it cannot sign a contribution.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button className="h-10 rounded-full px-5" onClick={run} disabled={busy || !supported()}>
          {me ? "Contribute" : "Create a passkey and contribute"}
        </Button>
        <p role="status" aria-live="polite" className="text-sm text-ink-2">{note}</p>
      </div>
      <ol className="stages flex flex-col gap-0.5" aria-label="Progress">
        {STAGES.map(([k, label], n) => {
          const st = states[k] ?? "";
          return (
            <li key={k} data-stage={k} data-state={st || undefined}
              className={cn("flex items-center gap-3 rounded-lg px-2 py-2 text-sm text-muted-foreground transition-colors",
                st === "now" && "bg-amber-wash text-foreground", st === "done" && "text-foreground", st === "failed" && "bg-bad-wash text-bad")}>
              <span className="num w-5 text-xs text-muted-foreground">{n + 1}</span>
              <StageIcon state={st} />
              <span>{label}</span>
            </li>
          );
        })}
      </ol>
      <div className="result flex flex-col gap-2 empty:hidden" aria-live="polite">
        {done && (
          <div className="rounded-xl bg-good-wash p-4 text-sm">
            <p className="font-medium text-good">Contribution {done.index} is on Stellar.</p>
            <p className="mt-1">Transaction <ChainLink kind="tx" id={done.tx} text={`${done.tx.slice(0, 10)}…`} />, your key <FileLink cid={done.cid} hash={done.newHash} /></p>
            <p className="mt-1 text-muted-foreground">The randomness you added existed only inside a worker on this page, and that worker has closed.</p>
          </div>
        )}
        {err && <p role="alert" className="rounded-xl bg-bad-wash p-4 text-sm text-bad">{err}</p>}
      </div>
    </section>
  );
}

function MyPasskey() {
  const { me, rows, ledger, setMe } = usePyre();
  const mine = me ? Object.values(rows).flatMap((r) => r.steps.filter((s) => s.contributor === me.address).map((s) => ({ ...s, id: r.id }))) : [];
  return (
    <>
      <Panel title="Your passkey" id="me-h">
        {me ? (
          <>
            <Facts rows={[
              ["Account", <ChainLink kind="contract" id={me.address} />],
              ["Signs with", "a passkey on this device"],
            ]} />
            <button type="button" onClick={() => setMe(null)} className="self-start text-sm whitespace-nowrap text-muted-foreground underline decoration-foreground/20 underline-offset-[3px] transition-colors hover:text-foreground">
              Forget on this browser
            </button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">None on this browser yet. Your first contribution creates one, and Pyre deploys a Stellar account for it that only that passkey can sign for.</p>
        )}
      </Panel>
      <Panel title="Your contributions" id="mine-h">
        {mine.length === 0 ? <p className="text-sm text-muted-foreground">{me ? "None recorded from this passkey yet." : "They will be listed here."}</p> : (
          <ul className="flex flex-col divide-y divide-border">
            {mine.map((s) => (
              <li key={`${s.id}-${s.i}`} className="flex items-center justify-between gap-3 py-2.5 text-sm first:pt-0 last:pb-0">
                <span><a href={href(`/ceremonies/${s.id}`)} className="underline decoration-foreground/20 underline-offset-[3px] hover:decoration-amber">Ceremony {s.id}</a>, step <span className="num">{s.i}</span></span>
                <span className="text-xs text-muted-foreground">{ago(s.ledger, ledger)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

export default function Contribute() {
  const { cfg, rows } = usePyre();
  const r = cfg ? rows[cfg.ceremonyId] : undefined;
  return (
    <Shell path="/contribute" crumbs={[{ label: "Contribute" }]}>
      <PageTitle title={r ? `Contribute to ceremony ${r.id}` : "Contribute"}
        line="Your browser downloads the current key, checks it, mixes in fresh randomness and throws that randomness away. Your passkey signs the step and Pyre pays the network fee." />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Flow />
        <div className="flex min-w-0 flex-col gap-4">
          {r && (
            <Panel title={`Ceremony ${r.id}`} id="this-h" action={<a href={href(`/ceremonies/${r.id}`)} className="text-sm text-muted-foreground transition-colors hover:text-foreground">Every step</a>}>
              <Tally count={r.c.count} min={r.c.min_contributors} />
              <Facts rows={[
                ["Contributions", <span><span className="num">{r.c.count}</span> of at least <span className="num">{r.c.min_contributors}</span></span>],
                ["Current key", <span className="num" title={r.c.head}>{short(r.c.head, 8)}</span>],
                ["Beacon delay", <span><span className="num">{fmt(r.c.delay)}</span> ledgers</span>],
              ]} />
            </Panel>
          )}
          <MyPasskey />
        </div>
      </div>
    </Shell>
  );
}

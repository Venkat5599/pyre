import { Check, Circle, Copy, LoaderCircle, Upload, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChainLink, Facts, PageTitle, Panel, Shell } from "@/components/pyre";
import { openCeremony, readCircuit } from "../open.js";
import { supported } from "../passkey.js";
import { ensureAccount } from "@/lib/account";
import { fmt, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

const STAGES: [string, string][] = [
  ["stage1", "Download the public stage-one file and check its hash"],
  ["setup", "Make the first key from your circuit, in a worker"],
  ["upload", "Store the circuit and first key under their content addresses"],
  ["prepare", "Build the open transaction and check exactly what you will sign"],
  ["sign", "Sign with your passkey"],
  ["submit", "Record the ceremony on Stellar"],
];
type StageState = "" | "now" | "done" | "failed";

const DELAYS: [number, string][] = [[120, "about 10 minutes"], [720, "about 1 hour"], [17_280, "about 1 day"]];

interface Circuit { info: { nConstraints: number; nPubInputs: number; nPrvInputs: number; nOutputs: number; nVars: number }; power: number; ptau: { url: string; sha256: string; bytes: number } }
interface Opened { ceremonyId: number; tx: string; circuitCid: string; k0Cid: string }

function Icon({ state }: { state: StageState }) {
  if (state === "done") return <Check className="size-4 text-good" aria-hidden />;
  if (state === "now") return <LoaderCircle className="size-4 animate-spin text-amber-ink" aria-hidden />;
  if (state === "failed") return <X className="size-4 text-bad" aria-hidden />;
  return <Circle className="size-4 text-foreground/25" aria-hidden />;
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;

function OpenFlow() {
  const { cfg, me, setMe, refresh } = usePyre();
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [circuit, setCircuit] = useState<Circuit | null>(null);
  const [minC, setMinC] = useState("3");
  const [delay, setDelay] = useState(720);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [states, setStates] = useState<Record<string, StageState>>({});
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Opened | null>(null);
  const [copied, setCopied] = useState(false);

  async function pick(f: File | undefined) {
    setErr(""); setCircuit(null); setDone(null); setStates({});
    if (!f) { setFile(null); return; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    setFile({ name: f.name, bytes });
    try { setCircuit(await readCircuit(bytes)); } catch (e) { setErr((e as Error).message); }
  }

  async function run() {
    if (!cfg || !file || !circuit) return;
    const n = Number(minC);
    if (!Number.isInteger(n) || n < 1 || n > 1000) { setErr("Minimum contributions must be a whole number from 1 to 1000."); return; }
    setBusy(true); setErr(""); setDone(null); setStates({});
    const seen: string[] = [];
    let current = "";
    try {
      const acct = await ensureAccount(cfg, me, setMe, setNote);
      setNote("");
      const out = await openCeremony(cfg, acct, { r1cs: file.bytes, circuit, minContributors: n, delay }, (stage: string) => {
        current = stage; seen.push(stage);
        setStates(Object.fromEntries(STAGES.map(([k]) => [k, k === stage ? "now" : seen.includes(k) ? "done" : ""])) as Record<string, StageState>);
      });
      setStates(Object.fromEntries(STAGES.map(([k]) => [k, "done"])));
      setDone(out as Opened);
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

  const link = done ? `${location.origin}/#/contribute?c=${done.ceremonyId}` : "";
  return (
    <section aria-labelledby="open-h" className="flex min-w-0 flex-col gap-5 rounded-2xl bg-card p-6 ring-1 ring-foreground/8">
      <h2 id="open-h" className="text-base font-medium">Open a ceremony for your circuit</h2>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Circuit</span>
        <label htmlFor="r1cs" className={cn("flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-field-edge bg-background px-4 py-4 text-sm transition-colors hover:border-foreground/40 focus-within:ring-2 focus-within:ring-ring", busy && "pointer-events-none opacity-60")}>
          <Upload className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate">{file ? file.name : "Choose your circuit's .r1cs file (circom --r1cs)"}</span>
          <input id="r1cs" type="file" accept=".r1cs" className="sr-only" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
        </label>
        <p className="text-xs text-muted-foreground">Read in this browser. Only the file itself is stored, under its hash, so contributors can check they work on the same circuit.</p>
      </div>

      {circuit && (
        <Facts rows={[
          ["Constraints", <span className="num">{fmt(circuit.info.nConstraints)}</span>],
          ["Public inputs", <span className="num">{fmt(circuit.info.nPubInputs + circuit.info.nOutputs)}</span>],
          ["Stage one", <span>public file 2<sup>{circuit.power}</sup>, <span className="num">{mb(circuit.ptau.bytes)}</span>, downloaded from PSE and checked</span>],
        ]} />
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <label htmlFor="minc" className="text-sm font-medium">Minimum contributions</label>
          <Input id="minc" type="number" min={1} max={1000} value={minC} onChange={(e) => setMinC(e.target.value)} disabled={busy} className="h-10 border-field-edge bg-background" />
          <p className="text-xs text-muted-foreground">You can only close the ceremony after this many.</p>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="delay" className="text-sm font-medium">Beacon delay</label>
          <select id="delay" value={delay} onChange={(e) => setDelay(Number(e.target.value))} disabled={busy}
            className="h-10 rounded-md border border-field-edge bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {DELAYS.map(([v, l]) => <option key={v} value={v}>{fmt(v)} ledgers, {l}</option>)}
          </select>
          <p className="text-xs text-muted-foreground">When you close it, the beacon is a ledger at least this far ahead.</p>
        </div>
      </div>

      {!supported() && <p role="alert" className="text-sm text-bad">This browser has no passkey support, so it cannot sign.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button className="h-10 rounded-full px-5" onClick={run} disabled={busy || !circuit || !supported()}>
          {me ? "Open the ceremony" : "Create a passkey and open"}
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
              <Icon state={st} />
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      <div className="result flex flex-col gap-2 empty:hidden" aria-live="polite">
        {done && (
          <div className="flex flex-col gap-3 rounded-xl bg-good-wash p-4 text-sm">
            <p className="font-medium text-good">Ceremony {done.ceremonyId} is open on Stellar.</p>
            <p>Transaction <ChainLink kind="tx" id={done.tx} text={`${done.tx.slice(0, 10)}…`} />. You are its opener, signing with this passkey.</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="num min-w-0 truncate rounded-md bg-background px-2 py-1.5 text-xs" data-share>{link}</code>
              <Button variant="outline" className="h-8 rounded-full px-3 text-xs" onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1600); }}>
                <Copy className="size-3.5" aria-hidden />{copied ? "Copied" : "Copy invite link"}
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button className="h-9 rounded-full px-4" nativeButton={false} render={<a href={href(`/contribute?c=${done.ceremonyId}`)} />}>Make the first contribution</Button>
              <Button variant="outline" className="h-9 rounded-full px-4" nativeButton={false} render={<a href={href(`/ceremonies/${done.ceremonyId}`)} />}>Open its page</Button>
            </div>
          </div>
        )}
        {err && <p role="alert" className="rounded-xl bg-bad-wash p-4 text-sm text-bad">{err}</p>}
      </div>
    </section>
  );
}

export default function Open() {
  return (
    <Shell path="/open" crumbs={[{ label: "Start a ceremony" }]}>
      <PageTitle title="Start a ceremony"
        line="Upload your circuit, and your browser makes its first key from the public stage-one file. Your passkey opens the ceremony on Stellar and Pyre pays the fee. Then share the link: each person who contributes makes the key safer." />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <OpenFlow />
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="What happens" id="what-h">
            <ol className="flex list-decimal flex-col gap-2 ps-5 text-sm text-muted-foreground">
              <li>Your circuit is checked: BN254, and small enough for a public stage-one file (up to 2<sup>16</sup>).</li>
              <li>Your browser makes the first key. It holds no secret; the ceremony's contributions add them.</li>
              <li>The circuit and first key are stored under their hashes, and the ceremony contract records those hashes.</li>
              <li>You share the invite link. When enough people have contributed, you close it with a future ledger as the beacon.</li>
            </ol>
          </Panel>
          <Panel title="Pyre pays for" id="pays-h">
            <p className="text-sm text-muted-foreground">The open transaction and every contribution to your ceremony, within the relay's hourly limits. Your passkey signs; Pyre's server never can.</p>
          </Panel>
        </div>
      </div>
    </Shell>
  );
}

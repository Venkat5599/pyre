import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChainLink, Facts, FileLink, PageTitle, Panel, Reading, Shell } from "@/components/pyre";
import { fmt, type Row, short, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";

const lnk = "underline decoration-foreground/20 underline-offset-[3px] transition-colors hover:decoration-amber";

/** README badge for a key, served from /api/badge and read live from the registry. */
function Embed({ vk }: { vk: string }) {
  const [copied, setCopied] = useState(false);
  const base = location.origin;
  const md = `[![pyre key](${base}/api/badge?vk=${vk}&min=2)](${base}/#/check?q=${vk})`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <img src={`/api/badge?vk=${vk}&min=2`} alt="Seal status badge for this key" height={20} />
        <Button variant="outline" className="h-8 rounded-full px-3 text-xs"
          onClick={async () => { await navigator.clipboard.writeText(md); setCopied(true); setTimeout(() => setCopied(false), 1600); }}>
          {copied ? "Copied" : "Copy badge markdown"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        JSON for scripts and CI: <a className={lnk} href={`/api/seal?vk=${vk}&min=2`}><code className="num">/api/seal?vk=…&amp;min=2</code></a>, read from the registry on every request.
      </p>
    </div>
  );
}

function SealCard({ r }: { r: Row }) {
  const { attesters, loadAttesters } = usePyre();
  const s = r.seal!;
  const list = attesters[s.vk_hash];
  useEffect(() => { void loadAttesters(s.vk_hash); }, [s.vk_hash, s.attestations, loadAttesters]);
  return (
    <section aria-labelledby={`seal-${r.id}`} className="flex min-w-0 flex-col gap-5 rounded-2xl bg-card p-6 ring-1 ring-foreground/8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`seal-${r.id}`} className="num truncate text-base font-medium" title={s.vk_hash}>{short(s.vk_hash, 12)}</h2>
          <p className="text-sm text-muted-foreground">Verifying key from <a href={href(`/ceremonies/${r.id}`)} className={lnk}>ceremony {r.id}</a></p>
        </div>
        <Button variant="outline" className="h-9 rounded-full px-4" nativeButton={false} render={<a href={href(`/check?q=${s.vk_hash}`)} />}>Check it</Button>
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-[auto_auto_1fr] sm:gap-x-10">
        <div><p className="text-sm text-muted-foreground">Contributors</p><p className="num text-3xl font-medium">{s.contributors}</p></div>
        <div><p className="text-sm text-muted-foreground">Attestations</p><p className="num text-3xl font-medium">{s.attestations}</p></div>
        <div className="col-span-2 sm:col-span-1"><p className="text-sm text-muted-foreground">Registered at ledger</p><p className="num text-3xl font-medium">{fmt(s.registered_ledger)}</p></div>
      </div>
      <Facts rows={[
        ["Final .zkey", <FileLink cid={s.final_cid} hash={s.final_hash} />],
        ["Beacon", <span>ledger <span className="num">{fmt(s.beacon_ledger)}</span>, hash <span className="num">{short(s.beacon_hash, 6)}</span></span>],
        ["Attested by", list === undefined ? <span className="text-muted-foreground">Reading…</span> : list.length === 0 ? <span className="text-muted-foreground">nobody yet</span> : (
          <span className="flex flex-wrap gap-x-3 gap-y-1">{list.map((a) => <ChainLink key={a} kind="account" id={a} />)}</span>
        )],
      ]} />
      <Embed vk={s.vk_hash} />
      <p className="text-xs text-muted-foreground">Each attester downloaded every key file, checked it against the chain, ran the transcript verification and the beacon step, and got this same key.</p>
    </section>
  );
}

export default function Registry() {
  const { cfg, rows, loaded } = usePyre();
  const sealed = Object.values(rows).filter((r) => r.seal).sort((a, b) => b.id - a.id);
  return (
    <Shell path="/registry" crumbs={[{ label: "Registry" }]}>
      <PageTitle title="Registry"
        line={<>Keys that finished a ceremony. A verifier contract can refuse any key that is not here, or has too few attestations, with one call: <code className="num text-foreground">is_sealed(vk_hash, min)</code>.</>}
        action={cfg ? <span className="text-sm text-muted-foreground">Contract <ChainLink kind="contract" id={cfg.registry} className="text-foreground" /></span> : undefined} />
      {!loaded ? <Reading /> : sealed.length === 0 ? (
        <Panel><p className="text-sm text-muted-foreground">No keys are registered yet.</p></Panel>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">{sealed.map((r) => <SealCard key={r.id} r={r} />)}</div>
      )}
    </Shell>
  );
}

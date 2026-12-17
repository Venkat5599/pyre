import { ArrowRight } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChainLink, Facts, FileLink, PageTitle, Panel, Reading, Shell, Stat, StatusBadge } from "@/components/pyre";
import { ago, fmt, type Row, short, statusOf, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";

/** One box per contribution the ceremony needs; filled boxes are recorded on Stellar. */
export function Tally({ count, min }: { count: number; min: number }) {
  const n = Math.max(min, count);
  return (
    <div className="flex flex-wrap gap-1.5" role="img" aria-label={`${count} of at least ${min} contributions`}>
      {Array.from({ length: n }, (_, k) => (
        <span key={k} className={k < count ? "h-2.5 w-8 rounded-full bg-amber" : "h-2.5 w-8 rounded-full bg-secondary ring-1 ring-foreground/10 ring-inset"} />
      ))}
    </div>
  );
}

function LiveCeremony({ r }: { r: Row }) {
  const ledger = usePyre((s) => s.ledger);
  const st = statusOf(r, ledger);
  const left = Math.max(0, r.c.min_contributors - r.c.count);
  return (
    <section aria-labelledby="live-h" className="flex min-w-0 flex-col gap-5 rounded-2xl bg-card p-6 ring-1 ring-foreground/8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="live-h" className="text-base font-medium">Ceremony {r.id}, taking contributions</h2>
        <StatusBadge status={st} />
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="num text-6xl font-medium tracking-tight">{r.c.count}</span>
        <span className="text-muted-foreground">
          of at least {r.c.min_contributors} contributions{left > 0 ? `, ${left} more before it can close` : ", enough to close"}
        </span>
      </div>
      <Tally count={r.c.count} min={r.c.min_contributors} />
      <Facts rows={[
        ["Current key", <span className="num" title={r.c.head}>{short(r.c.head, 10)}</span>],
        ["Opened", <span>ledger <span className="num">{fmt(r.c.opened_ledger)}</span> <span className="text-muted-foreground">{ago(r.c.opened_ledger, ledger)}</span></span>],
        ["Curve", r.c.curve],
      ]} />
      <div className="flex flex-wrap gap-2">
        <Button className="h-10 rounded-full px-5" nativeButton={false} render={<a href={href("/contribute")} />}>Contribute from this tab</Button>
        <Button variant="outline" className="h-10 rounded-full px-5" nativeButton={false} render={<a href={href(`/ceremonies/${r.id}`)} />}>Every step</Button>
      </div>
    </section>
  );
}

function PerCeremony({ rows, live }: { rows: Row[]; live: number }) {
  const data = rows.map((r) => ({ label: `#${r.id}`, value: r.steps.length, id: r.id }));
  return (
    <Panel title="Contributions per ceremony" id="per-h">
      <ChartContainer config={{ value: { label: "Contributions", color: "var(--chart-2)" } }} className="aspect-auto h-40 w-full">
        <BarChart data={data} margin={{ top: 8, left: -20, right: 4, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--hair)" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} className="num" />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} className="num" />
          <ChartTooltip cursor={false} content={<ChartTooltipContent hideIndicator labelFormatter={(l) => `Ceremony ${String(l).slice(1)}`} />} />
          <Bar dataKey="value" radius={[8, 8, 8, 8]} barSize={28} isAnimationActive={false}>
            {data.map((d) => <Cell key={d.id} fill={d.id === live ? "var(--amber)" : "var(--chart-2)"} />)}
          </Bar>
        </BarChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">Steps each ceremony recorded itself; amber is the open one.</p>
    </Panel>
  );
}

function Seals({ rows }: { rows: Row[] }) {
  const sealed = rows.filter((r) => r.seal);
  return (
    <Panel title="Sealed keys" id="seals-h" action={<a href={href("/registry")} className="text-sm text-muted-foreground transition-colors hover:text-foreground">Registry</a>}>
      {sealed.length === 0 ? <p className="text-sm text-muted-foreground">No ceremony has been finalized yet.</p> : (
        <ul className="flex flex-col divide-y divide-border">
          {sealed.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <a href={href(`/check?q=${r.seal!.vk_hash}`)} className="num text-sm underline decoration-foreground/20 underline-offset-[3px] hover:decoration-amber">{short(r.seal!.vk_hash, 8)}</a>
                <p className="text-xs text-muted-foreground">Ceremony {r.id}, {r.seal!.contributors} contributors</p>
              </div>
              <span className="text-right text-sm"><span className="num">{r.seal!.attestations}</span> <span className="text-muted-foreground">attestation{r.seal!.attestations === 1 ? "" : "s"}</span></span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function Recent({ rows, limit = 10 }: { rows: Row[]; limit?: number }) {
  const ledger = usePyre((s) => s.ledger);
  const all = rows.flatMap((r) => r.steps.map((s) => ({ ...s, id: r.id }))).sort((a, b) => b.ledger - a.ledger).slice(0, limit);
  return (
    <Panel title="Latest contributions" id="recent-h">
      {all.length === 0 ? <p className="text-sm text-muted-foreground">Nothing recorded yet.</p> : (
        <div className="-mx-5 overflow-x-auto">
          <Table className="min-w-[640px]">
            <TableHeader>
              <TableRow>
                <TableHead className="ps-5">Ceremony</TableHead><TableHead>Step</TableHead><TableHead>Contributor</TableHead>
                <TableHead>New key</TableHead><TableHead className="pe-5 text-right">Ledger</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {all.map((s) => (
                <TableRow key={`${s.id}-${s.i}`}>
                  <TableCell className="ps-5"><a href={href(`/ceremonies/${s.id}`)} className="underline decoration-foreground/20 underline-offset-[3px] hover:decoration-amber">#{s.id}</a></TableCell>
                  <TableCell className="num">{s.i}</TableCell>
                  <TableCell><ChainLink kind="account" id={s.contributor} /></TableCell>
                  <TableCell><FileLink cid={s.file_cid} hash={s.new_hash} /></TableCell>
                  <TableCell className="pe-5 text-right"><span className="num">{fmt(s.ledger)}</span> <span className="hidden text-xs text-muted-foreground md:inline">{ago(s.ledger, ledger)}</span></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Panel>
  );
}

export default function Overview() {
  const { cfg, rows, loaded, error, lastId } = usePyre();
  const list = Object.values(rows).sort((a, b) => a.id - b.id);
  const live = cfg ? rows[cfg.ceremonyId] : undefined;
  const steps = list.reduce((n, r) => n + r.steps.length, 0);
  const sealed = list.filter((r) => r.seal);
  const attest = sealed.reduce((n, r) => n + (r.seal?.attestations ?? 0), 0);
  return (
    <Shell path="/" crumbs={[{ label: "Overview" }]}>
      <PageTitle title="Overview" line={cfg ? `Every ceremony on Pyre's ${cfg.network} contract, read from Stellar as you look.` : undefined} />
      {error && <p role="alert" className="rounded-xl bg-bad-wash px-4 py-3 text-sm text-bad">{error}</p>}
      {!loaded ? <Reading /> : (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            {live ? <LiveCeremony r={live} /> : <Panel title="No open ceremony"><p className="text-sm text-muted-foreground">This deployment is not taking contributions right now.</p></Panel>}
            <div className="grid grid-cols-2 gap-4">
              <Stat label="Ceremonies" value={lastId ?? "…"} caption="on this contract" />
              <Stat label="Contributions" value={steps} caption="across all ceremonies" />
              <Stat label="Sealed keys" value={sealed.length} caption="finalized and registered" />
              <Stat label="Attestations" value={attest} caption="transcript re-runs" />
            </div>
          </div>
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
            <div className="min-w-0 lg:col-span-2"><Recent rows={list} /></div>
            <div className="flex min-w-0 flex-col gap-4">
              <Seals rows={list} />
              <PerCeremony rows={list} live={cfg?.ceremonyId ?? 0} />
            </div>
          </div>
          <a href={href("/ceremonies")} className="inline-flex items-center gap-1 self-start text-sm text-muted-foreground transition-colors hover:text-foreground">
            All ceremonies <ArrowRight className="size-3.5" aria-hidden />
          </a>
        </>
      )}
    </Shell>
  );
}

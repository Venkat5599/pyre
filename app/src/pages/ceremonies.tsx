import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChainLink, Facts, FileLink, PageTitle, Panel, Reading, Shell, StatusBadge , Tally } from "@/components/pyre";
import { ago, fmt, liveCeremony, type Row, short, statusOf, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";
import { VerifyPanel } from "@/pages/verify";
import { CeremonyActions } from "@/pages/actions";

const lnk = "underline decoration-foreground/20 underline-offset-[3px] transition-colors hover:decoration-amber";

export function CeremonyList() {
  const { cfg, rows, ledger, loaded } = usePyre();
  const liveId = liveCeremony(cfg, rows)?.id;
  const list = Object.values(rows).sort((a, b) => b.id - a.id);
  return (
    <Shell path="/ceremonies" crumbs={[{ label: "Ceremonies" }]}>
      <PageTitle title="Ceremonies" line="Each one turns a circuit's first key into a final key, one contribution at a time. A fork restarts from an earlier step of another ceremony." />
      {!loaded ? <Reading /> : (
        <Panel>
          <div className="-mx-5 -my-1 overflow-x-auto">
            <Table className="min-w-[480px] md:min-w-[720px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="ps-5">Ceremony</TableHead><TableHead>Status</TableHead><TableHead>Contributions</TableHead>
                  <TableHead className="hidden md:table-cell">Curve</TableHead><TableHead className="pe-5 md:pe-2">Final key</TableHead><TableHead className="hidden pe-5 text-right md:table-cell">Opened</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="ps-5">
                      <a href={href(`/ceremonies/${r.id}`)} className={`font-medium ${lnk}`}>#{r.id}</a>
                      {r.c.parent > 0 && <span className="ms-2 text-xs text-muted-foreground">fork of #{r.c.parent}</span>}
                      {liveId === r.id && <span className="ms-2 text-xs text-amber-ink">contribute here</span>}
                      {Object.values(rows).some((x) => x.c.parent === r.id) && <span className="ms-2 text-xs text-muted-foreground">forked into #{Object.values(rows).filter((x) => x.c.parent === r.id).map((x) => x.id).join(", #")}</span>}
                    </TableCell>
                    <TableCell><StatusBadge status={statusOf(r, ledger)} /></TableCell>
                    <TableCell><span className="num">{r.c.count}</span> <span className="text-muted-foreground">/ {r.c.min_contributors}</span></TableCell>
                    <TableCell className="hidden md:table-cell">{r.c.curve}</TableCell>
                    <TableCell className="pe-5 md:pe-2">{r.fin ? <a href={href(`/check?q=${r.fin.vk_hash}`)} className={`num ${lnk}`}>{short(r.fin.vk_hash, 6)}</a> : <span className="text-muted-foreground">not yet</span>}</TableCell>
                    <TableCell className="hidden pe-5 text-right md:table-cell"><span className="num">{fmt(r.c.opened_ledger)}</span> <span className="hidden text-xs text-muted-foreground md:inline">{ago(r.c.opened_ledger, ledger)}</span></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Panel>
      )}
    </Shell>
  );
}

function StateLine({ r }: { r: Row }) {
  const ledger = usePyre((s) => s.ledger);
  if (r.fin) return <>Finished. The final key was recorded at ledger <span className="num">{fmt(r.fin.ledger)}</span>.</>;
  if (r.c.beacon_ledger) {
    const left = ledger === null ? 0 : r.c.beacon_ledger - ledger;
    return left > 0
      ? <>Closed. Waiting for ledger <span className="num">{fmt(r.c.beacon_ledger)}</span>, about {Math.max(1, Math.round((left * 5) / 60))} min away. Its hash becomes the final step.</>
      : <>Closed. Ledger <span className="num">{fmt(r.c.beacon_ledger)}</span> has passed; the opener can now apply its hash and finalize.</>;
  }
  const enough = r.c.count >= r.c.min_contributors;
  return <>Open. <span className="num">{r.c.count}</span> contribution{r.c.count === 1 ? "" : "s"} so far, {enough ? "enough to close" : <>at least <span className="num">{r.c.min_contributors}</span> needed to close</>}.</>;
}

export function CeremonyDetail({ id }: { id: number }) {
  const { rows, ledger, loaded, cfg } = usePyre();
  const r = rows[id];
  const forks = Object.values(rows).filter((x) => x.c.parent === id);
  const crumbs = [{ label: "Ceremonies", to: "/ceremonies" }, { label: `#${id}` }];
  if (!loaded) return <Shell path="/ceremonies" crumbs={crumbs}><Reading /></Shell>;
  if (!r) return <Shell path="/ceremonies" crumbs={crumbs}><PageTitle title={`Ceremony ${id}`} line="There is no ceremony with this number on the contract." /></Shell>;
  const inherited = r.c.base;
  return (
    <Shell path="/ceremonies" crumbs={crumbs}>
      <PageTitle title={`Ceremony ${id}`} line={<StateLine r={r} />} action={<StatusBadge status={statusOf(r, ledger)} />} />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel title="Every step, as recorded on Stellar" id="steps-h">
          {inherited > 0 && (
            <p className="text-sm text-muted-foreground">
              Steps 1 to {inherited} are inherited from <a href={href(`/ceremonies/${r.c.parent}`)} className={lnk}>ceremony {r.c.parent}</a>; this fork records from step {inherited + 1}.
            </p>
          )}
          {r.c.parent > 0 && inherited === 0 && (
            <p className="text-sm text-muted-foreground">Forked from <a href={href(`/ceremonies/${r.c.parent}`)} className={lnk}>ceremony {r.c.parent}</a> at its first key.</p>
          )}
          {r.steps.length === 0 ? <p className="text-sm text-muted-foreground">No contributions recorded here yet.</p> : (
            <div className="-mx-5 overflow-x-auto">
              <Table className="min-w-[560px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ps-5">Step</TableHead><TableHead>Contributor</TableHead><TableHead>New key</TableHead><TableHead className="pe-5 text-right">Ledger</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...r.steps].reverse().map((s) => (
                    <TableRow key={s.i}>
                      <TableCell className="num ps-5">{s.i}</TableCell>
                      <TableCell><ChainLink kind="account" id={s.contributor} /></TableCell>
                      <TableCell><FileLink cid={s.file_cid} hash={s.new_hash} /></TableCell>
                      <TableCell className="pe-5 text-right"><span className="num">{fmt(s.ledger)}</span> <span className="hidden text-xs text-muted-foreground md:inline">{ago(s.ledger, ledger)}</span></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {forks.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Forked into {forks.map((f, k) => <span key={f.id}>{k > 0 && ", "}<a href={href(`/ceremonies/${f.id}`)} className={lnk}>ceremony {f.id}</a></span>)}. A fork restarts from an earlier key when a later step is bad or missing.
            </p>
          )}
        </Panel>
        <div className="flex min-w-0 flex-col gap-4">
          {r.fin && (
            <Panel title="Final key" id="final-h" className="ring-good/30">
              <Facts rows={[
                ["Verifying key", <a href={href(`/check?q=${r.fin.vk_hash}`)} className={`num ${lnk}`}>{short(r.fin.vk_hash, 8)}</a>],
                ["Final .zkey", <FileLink cid={r.fin.final_cid} hash={r.fin.final_hash} />],
                ["Beacon", <span>ledger <span className="num">{fmt(r.c.beacon_ledger)}</span>, hash <span className="num">{short(r.fin.beacon_hash, 6)}</span></span>],
                ["Registry", r.seal ? <span><span className="num">{r.seal.contributors}</span> contributors, <span className="num">{r.seal.attestations}</span> attestation{r.seal.attestations === 1 ? "" : "s"}</span> : "not registered yet"],
              ]} />
            </Panel>
          )}
          <Panel title="Setup" id="setup-h">
            {!r.fin && <Tally count={r.c.count} min={r.c.min_contributors} />}
            <Facts rows={[
              ["Curve", r.c.curve],
              ["Circuit", <span className="num" title={r.c.circuit_hash}>{short(r.c.circuit_hash, 8)}</span>],
              ["Stage one", <span className="num" title={r.c.ptau_hash}>{short(r.c.ptau_hash, 8)}</span>],
              ["Opener", <ChainLink kind="account" id={r.c.opener} />],
              ["Beacon delay", <span><span className="num">{fmt(r.c.delay)}</span> ledgers</span>],
              ["Opened", <span>ledger <span className="num">{fmt(r.c.opened_ledger)}</span></span>],
              ["Contract", cfg ? <ChainLink kind="contract" id={cfg.ceremony} /> : "…"],
            ]} />
          </Panel>
        </div>
      </div>
      <CeremonyActions r={r} />
      <VerifyPanel id={id} />
    </Shell>
  );
}

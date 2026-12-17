import { Check, Circle, LoaderCircle, Minus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/pyre";
import { type Audit, audit, type CheckState } from "@/lib/audit";
import { usePyre } from "@/lib/pyre";
import { cn } from "@/lib/utils";

function Icon({ state }: { state: CheckState }) {
  if (state === "ok") return <Check className="size-4 text-good" aria-label="passed" />;
  if (state === "fail") return <X className="size-4 text-bad" aria-label="failed" />;
  if (state === "skip") return <Minus className="size-4 text-muted-foreground" aria-label="skipped" />;
  if (state === "run") return <LoaderCircle className="size-4 animate-spin text-amber-ink" aria-label="running" />;
  return <Circle className="size-4 text-foreground/25" aria-hidden />;
}

export function VerifyPanel({ id }: { id: number }) {
  const { cfg, chain } = usePyre();
  const [a, setA] = useState<Audit | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!cfg || !chain) return;
    setBusy(true);
    try { await audit(cfg, chain as never, id, setA); } finally { setBusy(false); }
  };
  return (
    <Panel title="Verify it yourself" id="verify-h"
      action={<Button variant="outline" className="h-9 rounded-full px-4" onClick={run} disabled={busy || !cfg}>{a ? "Run again" : "Run in this browser"}</Button>}>
      {!a && (
        <p className="max-w-[80ch] text-sm text-muted-foreground">
          Downloads every key file, checks each against the hash recorded on Stellar, runs <code className="num text-foreground">snarkjs zkey verify</code> on the whole
          contribution history, applies the beacon from the ledger's own header hash, and recomputes the final key and its verifying key hash. Nothing is taken on trust from Pyre's server.
        </p>
      )}
      {a && (
        <>
          <div className={cn("verify-verdict rounded-xl px-4 py-3 text-sm",
            a.verdict === "pass" ? "bg-good-wash text-good" : a.verdict === "fail" ? "bg-bad-wash text-bad" : "bg-secondary text-ink-2")} role="status" aria-live="polite">
            {a.verdict === "pass" && <>All {a.checks.filter((c) => c.state === "ok").length} checks passed in <span className="num">{(a.ms / 1000).toFixed(1)} s</span>.</>}
            {a.verdict === "fail" && <>Verification failed: {a.checks.find((c) => c.state === "fail")?.detail}</>}
            {a.verdict === null && <>Checking… <span className="num">{(a.ms / 1000).toFixed(1)} s</span></>}
          </div>
          <ol className="verify-checks grid grid-cols-1 gap-x-8 xl:grid-cols-2">
            {a.checks.map((c) => (
              <li key={c.id} data-check={c.id} data-state={c.state} className="flex gap-3 border-b border-border py-2.5">
                <span className="mt-0.5"><Icon state={c.state} /></span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className={cn(c.state === "fail" && "text-bad")}>{c.label}</p>
                  {c.detail && <p className="text-xs text-muted-foreground">{c.detail}</p>}
                  {c.values && (
                    <dl className="mt-1 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 text-xs">
                      {c.values.map(([k, v]) => (
                        <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="num truncate">{v}</dd></div>
                      ))}
                    </dl>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {a.log.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground">snarkjs output ({a.log.length} lines)</summary>
              <pre className="num mt-2 max-h-72 overflow-auto rounded-lg bg-secondary p-3 leading-relaxed whitespace-pre-wrap">{a.log.join("\n")}</pre>
            </details>
          )}
        </>
      )}
    </Panel>
  );
}

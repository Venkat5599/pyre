import { StrKey } from "@stellar/stellar-sdk";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Facts, PageTitle, Panel, Shell, ChainLink } from "@/components/pyre";
import { fromHex, sha256, toHex } from "../cid.js";
import { encodeSnarkjs, findKeys, interfaceOf, parts } from "../vk.js";
import { type Seal, short, usePyre } from "@/lib/pyre";
import { go, href } from "@/lib/router";
import { cn } from "@/lib/utils";

type Level = "good" | "warn" | "bad" | "none";
interface Verdict {
  level: Level; source: string; head: string; body: string;
  facts?: [string, React.ReactNode][]; swappers?: string[];
}

const TONE: Record<Level, string> = {
  good: "bg-good-wash ring-good/25", warn: "bg-amber-wash ring-amber/40", bad: "bg-bad-wash ring-bad/25", none: "bg-card ring-foreground/8",
};
const HEAD: Record<Level, string> = { good: "text-good", warn: "text-amber-ink", bad: "text-bad", none: "text-foreground" };
const lnk = "underline decoration-foreground/20 underline-offset-[3px] transition-colors hover:decoration-amber";

function sealFacts(rec: Seal): [string, React.ReactNode][] {
  return [
    ["Ceremony", <a href={href(`/ceremonies/${rec.ceremony_id}`)} className={lnk}>#{rec.ceremony_id}</a>],
    ["Beacon ledger", <span className="num">{rec.beacon_ledger.toLocaleString("en-US")}</span>],
  ];
}

export default function Check({ initial }: { initial: string }) {
  const { cfg, chain } = usePyre();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<Verdict[] | null>(null);
  const [err, setErr] = useState("");

  async function verdictFor(source: string, key: { curve: string; hex: string }, swappers?: string[]): Promise<Verdict> {
    const hash = toHex(await sha256(fromHex(key.hex)));
    const p = parts(key.curve, key.hex);
    const rec = (await chain!.lookup(hash).catch(() => null)) as Seal | null;
    const facts: [string, React.ReactNode][] = [
      ["Curve", key.curve === "Bn254" ? "BN254" : "BLS12-381"],
      ["Public inputs", <span className="num">{p.inputs}</span>],
      ["Key hash", <span className="num" title={hash}>{short(hash, 12)}</span>],
      ...(rec ? sealFacts(rec) : []),
    ];
    if (p.gamma === p.delta) {
      return { level: "bad", source, head: "Anyone can forge proofs for this key", body: "Its delta equals its gamma, so the per-circuit setup step never ran. This is the mistake behind the first exploits of live ZK apps.", facts, swappers };
    }
    if (rec) {
      return {
        level: rec.attestations > 0 ? "good" : "warn", source, facts, swappers,
        head: `Made by ${rec.contributors} people in Pyre ceremony ${rec.ceremony_id}`,
        body: rec.attestations > 0
          ? `Faking a proof would need every one of them to collude. ${rec.attestations} independent check${rec.attestations === 1 ? "" : "s"} re-ran the whole transcript and got this key.`
          : "Registered, but nobody has attested to re-running the transcript yet. Treat it as unchecked.",
      };
    }
    return { level: "warn", source, facts, swappers, head: "No Pyre seal on this key", body: "There is no public record of who made it. In the keys we could read across Stellar ZK repositories, 74 of 77 were made by one person, who can forge proofs with them." };
  }

  async function run(input: string) {
    const s = input.trim();
    if (!chain || !s) return;
    setBusy(true); setErr(""); setOut(null);
    try {
      let res: Verdict[];
      if (/^C[A-Z2-7]{55}$/.test(s)) {
        if (!StrKey.isValidContract(s)) throw new Error("That contract ID has a typo: its checksum does not match.");
        const inst = await chain.instance(s);
        if (!inst) throw new Error("No contract with that ID on this network.");
        const keys = findKeys(inst.storage);
        const { swappers } = interfaceOf(inst.wasm);
        res = keys.length
          ? await Promise.all(keys.map((k: { name: string; curve: string; hex: string }) => verdictFor(`Key "${k.name}" in ${short(s, 6)}`, k, swappers)))
          : [{ level: "none", source: short(s, 6), head: "No verifying key found in this contract's storage", body: "Some verifiers keep the key elsewhere. Paste its verification_key.json instead.", swappers }];
      } else if (/^[0-9a-f]{64}$/i.test(s)) {
        const rec = (await chain.lookup(s.toLowerCase()).catch(() => null)) as Seal | null;
        res = [rec
          ? { level: rec.attestations ? "good" : "warn", source: "Key hash", head: `Made by ${rec.contributors} people in Pyre ceremony ${rec.ceremony_id}`, body: `${rec.attestations} attestation${rec.attestations === 1 ? "" : "s"}.`, facts: sealFacts(rec) }
          : { level: "warn", source: "Key hash", head: "No Pyre seal on this key hash", body: "The registry has no record of it." }];
      } else if (s.startsWith("{")) {
        let vk;
        try { vk = JSON.parse(s); } catch { throw new Error("That looks like JSON but does not parse."); }
        res = [await verdictFor("Pasted verification key", encodeSnarkjs(vk))];
      } else {
        throw new Error("Paste a contract ID (C…), a 64-character key hash, or a verification_key.json.");
      }
      setOut(res);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(v: string) {
    const t = v.trim();
    if (!t) return;
    // A contract or hash goes into the address, so the verdict can be shared; the effect below runs it.
    if (!t.startsWith("{") && t !== initial) { go(`/check?q=${encodeURIComponent(t)}`); return; }
    void run(t);
  }

  useEffect(() => {
    setText(initial);
    if (initial && chain) void run(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, chain]);

  return (
    <Shell path="/check" crumbs={[{ label: "Check a key" }]}>
      <PageTitle title="Who made this key?" line="Paste a Stellar contract that verifies Groth16 proofs. The checker reads its verifying key from the chain and says whether it came out of a Pyre ceremony, whether its setup step was skipped, and whether its admin can swap it." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel>
          <label htmlFor="q" className="text-sm font-medium">Contract, key hash or verification key</label>
          <textarea id="q" rows={4} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(text); } }}
            placeholder="C… contract ID, key hash, or verification_key.json"
            className="num w-full resize-y rounded-lg border border-field-edge bg-background px-3 py-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />
          <div className="flex flex-wrap items-center gap-2">
            <Button className="h-10 rounded-full px-5" onClick={() => submit(text)} disabled={busy || !cfg}>Check</Button>
            {(cfg?.verifiers ?? []).length > 0 && <span className="ms-1 text-sm text-muted-foreground">Try</span>}
            {(cfg?.verifiers ?? []).map((v) => (
              <Button key={v.id} variant="outline" className="h-9 rounded-full px-3" onClick={() => { setText(v.id); submit(v.id); }}>{v.label}</Button>
            ))}
          </div>
          {cfg && <p className="text-xs text-muted-foreground">Reads the registry at <ChainLink kind="contract" id={cfg.registry} /></p>}
        </Panel>
        <div className="results flex min-w-0 flex-col gap-4" aria-live="polite">
          {busy && <p role="status" className="text-sm text-muted-foreground">Checking…</p>}
          {err && <p role="alert" className="rounded-xl bg-bad-wash p-4 text-sm text-bad">{err}</p>}
          {!busy && !err && !out && (
            <Panel><p className="text-sm text-muted-foreground">The verdict appears here. Nothing you paste leaves this page except the reads it needs from Stellar.</p></Panel>
          )}
          {out?.map((v, k) => (
            <section key={k} className={cn("verdict flex flex-col gap-3 rounded-2xl p-6 ring-1", TONE[v.level])}>
              <p className="text-xs text-muted-foreground">{v.source}</p>
              <h2 className={cn("text-lg font-medium", HEAD[v.level])}>{v.head}</h2>
              <p className="text-sm">{v.body}</p>
              {v.facts && <Facts rows={v.facts} />}
              {v.swappers && v.swappers.length > 0 && (
                <p className="rounded-lg bg-card p-3 text-sm ring-1 ring-amber/40">
                  This contract has function{v.swappers.length > 1 ? "s" : ""} that look able to replace its key or code: <span className="num">{v.swappers.join(", ")}</span>. A ceremony does not protect a key its admin can swap.
                </p>
              )}
            </section>
          ))}
        </div>
      </div>
    </Shell>
  );
}

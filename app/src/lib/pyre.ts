// One store for everything the console reads from Stellar. Steps never change
// once recorded, so they are cached; ceremony headers, final keys and registry
// records are re-read on every poll.
import { create } from "zustand";
import { reader } from "../chain.js";

export type Curve = "BN254" | "BLS12-381";
export interface Config {
  network: string; passphrase: string; rpc: string; explorer: string;
  ceremony: string; registry: string; ceremonyId: number; blobBase: string; k0Cid: string;
  verifiers?: { label: string; id: string }[];
}
export interface Ceremony {
  opener: string; circuit_hash: string; ptau_hash: string; curve: Curve;
  min_contributors: number; delay: number; head: string; count: number;
  parent: number; base: number; beacon_ledger: number; opened_ledger: number;
}
export interface Step { i: number; contributor: string; prev_hash: string; new_hash: string; file_cid: string; ledger: number }
export interface Final { vk_hash: string; final_hash: string; final_cid: string; beacon_hash: string; ledger: number }
export interface Seal {
  ceremony_id: number; vk_hash: string; contributors: number; attestations: number;
  beacon_ledger: number; beacon_hash: string; final_hash: string; final_cid: string; registered_ledger: number;
}
export interface Row { id: number; c: Ceremony; fin: Final | null; seal: Seal | null; steps: Step[] }

/**
 * The ceremony the app contributes to: the newest open one opened by the same
 * opener, for the same circuit, as the deployment's configured ceremony (the
 * relay applies the same rule). Falls back to the configured one, so a page
 * still has something to show when every ceremony is closed.
 */
export function liveCeremony(cfg: Config | null, rows: Record<number, Row>): Row | undefined {
  if (!cfg) return undefined;
  const base = rows[cfg.ceremonyId];
  if (!base) return undefined;
  const open = Object.values(rows)
    .filter((r) => !r.c.beacon_ledger && r.c.opener === base.c.opener && r.c.circuit_hash === base.c.circuit_hash && r.c.ptau_hash === base.c.ptau_hash)
    .sort((a, b) => b.id - a.id);
  return open[0] ?? base;
}
export type Status = "open" | "closing" | "sealed" | "closed";

export interface Me { credentialId: string; publicKey: string; address: string; network: string; ceremony: string }

interface State {
  cfg: Config | null;
  chain: ReturnType<typeof reader> | null;
  ledger: number | null;
  lastId: number | null;
  rows: Record<number, Row>;
  attesters: Record<string, string[]>;
  error: string | null;
  loaded: boolean;
  me: Me | null;
  init: () => Promise<void>;
  refresh: () => Promise<void>;
  loadAttesters: (vkHash: string) => Promise<void>;
  setMe: (me: Me | null) => void;
}

const ME = "pyre.passkey";

async function loadConfig() {
  const r = await fetch("/api/config");
  if (!r.ok) throw new Error("could not load the app's configuration");
  return r.json();
}
const curveOf = (v: unknown): Curve => (v === "Bn254" || (Array.isArray(v) && v[0] === "Bn254") ? "BN254" : "BLS12-381");

function readMe(cfg: Config): Me | null {
  try {
    const v = JSON.parse(localStorage.getItem(ME) ?? "null");
    return v && v.network === cfg.network && v.ceremony === cfg.ceremony ? v : null;
  } catch {
    return null;
  }
}

let timer: number | undefined;

export const usePyre = create<State>((set, get) => ({
  cfg: null, chain: null, ledger: null, lastId: null, rows: {}, attesters: {}, error: null, loaded: false, me: null,

  async init() {
    if (get().cfg) return;
    try {
      const cfg = (await loadConfig()) as Config;
      set({ cfg, chain: reader(cfg), me: readMe(cfg) });
      await get().refresh();
      window.clearInterval(timer);
      timer = window.setInterval(() => void get().refresh(), 15000);
    } catch (e) {
      set({ error: (e as Error).message, loaded: true });
    }
  },

  async refresh() {
    const { chain, rows: old } = get();
    if (!chain) return;
    try {
      const [lastId, ledger] = await Promise.all([chain.lastId(), chain.latestLedger()]);
      const ids = Array.from({ length: Number(lastId) }, (_, k) => k + 1);
      const fresh = await Promise.all(ids.map(async (id): Promise<Row> => {
        const prev = old[id];
        // A finalized ceremony's header and steps never change again; only its
        // registry record (attestations) does.
        if (prev?.fin) {
          const seal = (await chain.lookup(prev.fin.vk_hash).catch(() => prev.seal)) as Seal | null;
          return { ...prev, seal };
        }
        const [raw, fin] = await Promise.all([chain.ceremony(id), chain.finalOf(id)]);
        const c: Ceremony = { ...raw, curve: curveOf(raw.curve) };
        const seal = fin ? ((await chain.lookup(fin.vk_hash).catch(() => null)) as Seal | null) : null;
        const have = new Map((prev?.steps ?? []).map((s) => [s.i, s]));
        const want = [];
        for (let i = c.base + 1; i <= c.count; i++) if (!have.has(i)) want.push(i);
        const got = await Promise.all(want.map(async (i) => ({ i, ...(await chain.step(id, i)) }) as Step));
        const steps = [...have.values(), ...got].sort((a, b) => a.i - b.i);
        return { id, c, fin, seal, steps };
      }));
      set({ lastId: Number(lastId), ledger, rows: Object.fromEntries(fresh.map((r) => [r.id, r])), loaded: true, error: null });
    } catch (e) {
      set({ error: `Could not read Stellar: ${(e as Error).message}`, loaded: true });
    }
  },

  async loadAttesters(vkHash) {
    const { chain } = get();
    if (!chain) return;
    const list = (await chain.attesters(vkHash).catch(() => [])) as string[];
    set((s) => ({ attesters: { ...s.attesters, [vkHash]: list } }));
  },

  setMe(me) {
    if (me) localStorage.setItem(ME, JSON.stringify(me));
    else localStorage.removeItem(ME);
    set({ me });
  },
}));

export function statusOf(r: Row, ledger: number | null): Status {
  if (r.fin) return "sealed";
  if (r.c.beacon_ledger) return ledger !== null && ledger < r.c.beacon_ledger ? "closing" : "closed";
  return "open";
}

export const STATUS_LABEL: Record<Status, string> = {
  open: "Open", closing: "Waiting for beacon", closed: "Ready to finalize", sealed: "Sealed",
};

/** Ledgers close about every 5 seconds; the console says "about" wherever it uses this. */
export function ago(ledger: number, latest: number | null): string {
  if (latest === null) return "";
  const s = Math.max(0, (latest - ledger) * 5);
  if (s < 90) return "about a minute ago";
  if (s < 5400) return `about ${Math.round(s / 60)} min ago`;
  if (s < 129600) return `about ${Math.round(s / 3600)} h ago`;
  return `about ${Math.round(s / 86400)} days ago`;
}

export const short = (s: string | undefined | null, n = 6) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s ?? "");
export const fmt = (n: number) => n.toLocaleString("en-US");

// Limits on what the fee sponsor pays for. Stateless: every limit is read
// from Stellar (the sponsor's own history on Horizon, the ceremony's steps), so
// they hold across every serverless instance without a database.
//
//   - a floor on the sponsor's balance, so it is never drained to zero
//   - hourly caps on account deploys and on contributions the sponsor sent
//   - one passkey account cannot appear twice in a ceremony's last 10 steps
//   - account creation needs a proof-of-work stamp (src/stamp.js)
import { HttpError } from "./errors.js";

const HORIZON = { testnet: "https://horizon-testnet.stellar.org", mainnet: "https://horizon.stellar.org" };
const HOUR = 3600 * 1000;
export const RECENT_STEPS = 10;

export function limits(env = process.env) {
  const n = (k, d) => (env[k] === undefined || env[k] === "" ? d : Number(env[k]));
  return {
    floorXlm: n("PYRE_SPONSOR_FLOOR_XLM", 50),
    accountsPerHour: n("PYRE_MAX_ACCOUNTS_PER_HOUR", 60),
    contributionsPerHour: n("PYRE_MAX_CONTRIBUTIONS_PER_HOUR", 120),
  };
}

const kindOf = (op) => (/CreateContract/i.test(op.function ?? "") ? "account" : /InvokeContract/i.test(op.function ?? "") ? "invoke" : null);

/**
 * Count what the sponsor sent in the last hour, from its Horizon operations
 * (failed ones too: they cost fees). Pure over the records, so it is tested
 * without the network.
 */
export function countRecent(records, now = Date.now()) {
  const out = { account: 0, invoke: 0 };
  for (const op of records) {
    if (op.type !== "invoke_host_function") continue;
    if (now - Date.parse(op.created_at) > HOUR) break; // records are newest first
    const k = kindOf(op);
    if (k) out[k]++;
  }
  return out;
}

async function getJson(url, fetchImpl) {
  const r = await fetchImpl(url);
  if (!r.ok) throw new HttpError(503, `could not read the sponsor's state (${r.status})`);
  return r.json();
}

/** Throws 503/429 if the sponsor should not pay for one more `kind` ("account" | "invoke"). */
export async function checkSponsor(c, sponsorPub, kind, env = process.env, fetchImpl = fetch) {
  const L = limits(env);
  const base = HORIZON[c.network];
  const [acct, ops] = await Promise.all([
    getJson(`${base}/accounts/${sponsorPub}`, fetchImpl),
    getJson(`${base}/accounts/${sponsorPub}/operations?order=desc&limit=200`, fetchImpl),
  ]);
  const xlm = Number(acct.balances?.find((b) => b.asset_type === "native")?.balance ?? 0);
  if (xlm < L.floorXlm) throw new HttpError(503, "the fee sponsor is low on funds; contributions are paused until it is topped up");
  const recent = countRecent(ops._embedded?.records ?? []);
  const cap = kind === "account" ? L.accountsPerHour : L.contributionsPerHour;
  if (recent[kind] >= cap) {
    throw new HttpError(429, kind === "account"
      ? "too many new passkeys in the last hour; try again later"
      : "too many contributions in the last hour; try again later");
  }
  return { xlm, recent };
}

/** Refuse a second contribution from the same account within the ceremony's last steps. */
export async function checkRecentContributor(chain, id, count, account) {
  const from = Math.max(1, count - RECENT_STEPS + 1);
  const idx = [];
  for (let i = from; i <= count; i++) idx.push(i);
  const steps = await Promise.all(idx.map((i) => chain.step(id, i)));
  if (steps.some((s) => s.contributor === account)) {
    throw new HttpError(429, "this passkey contributed to this ceremony recently; let others go first");
  }
}

// Read-only contract calls, simulated with a throwaway source account so no
// wallet or funded account is needed to look at a ceremony.
import { Account, Address, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";

const hexify = (v) => {
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  if (Array.isArray(v)) return v.map(hexify);
  if (typeof v === "bigint") return Number(v);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hexify(x)]));
  return v;
};

export class ContractError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function reader(cfg) {
  const server = new rpc.Server(cfg.rpc);
  const source = new Account(Keypair.random().publicKey(), "0");

  async function call(contract, fn, ...args) {
    const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: cfg.passphrase })
      .addOperation(new Contract(contract).call(fn, ...args)).setTimeout(30).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const m = sim.error.match(/Error\(Contract, #(\d+)\)/);
      throw new ContractError(m ? Number(m[1]) : null, m ? `contract error #${m[1]}` : sim.error.split("\n")[0]);
    }
    return hexify(scValToNative(sim.result.retval));
  }
  const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
  const u32 = (n) => nativeToScVal(n, { type: "u32" });
  const b32 = (h) => nativeToScVal(Buffer.from(h, "hex"));

  return {
    server,
    call,
    ceremony: (id) => call(cfg.ceremony, "ceremony", u64(id)),
    step: (id, i) => call(cfg.ceremony, "step", u64(id), u32(i)),
    hashAt: (id, i) => call(cfg.ceremony, "hash_at", u64(id), u32(i)),
    finalOf: async (id) => {
      try { return await call(cfg.ceremony, "final_of", u64(id)); } catch (e) { if (e.code === 14) return null; throw e; }
    },
    lookup: (vkHash) => call(cfg.registry, "lookup", b32(vkHash)),
    attesters: (vkHash) => call(cfg.registry, "attesters", b32(vkHash), u32(0)),
    lastId: () => call(cfg.ceremony, "last_id"),
    latestLedger: async () => (await server.getLatestLedger()).sequence,
    /** Contract instance storage plus the WASM it runs, for the checker. */
    async instance(contractId) {
      const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }));
      const r = await server.getLedgerEntries(key);
      if (!r.entries.length) return null;
      const inst = r.entries[0].val.contractData().val().instance();
      const exe = inst.executable();
      let wasm = null;
      if (exe.switch().name === "contractExecutableWasm") {
        const ck = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: exe.wasmHash() }));
        const c = await server.getLedgerEntries(ck);
        if (c.entries.length) wasm = new Uint8Array(c.entries[0].val.contractCode().code());
      }
      return { storage: inst.storage() ?? [], wasm };
    },
  };
}

export const short = (s, n = 6) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);

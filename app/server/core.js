// Server side of the contribution app: the fee sponsor deploys passkey accounts
// and relays contributions so contributors need no XLM. The sponsor never signs
// for a contributor: it only pays fees, and it refuses to pay for anything but
// a pyre-ceremony `contribute` whose key file it has checked.
//
// Used by the Vercel functions in api/ and by server/dev.js for local tests.
import {
  Address, BASE_FEE, Contract, Keypair, Operation, StrKey, TransactionBuilder, hash, nativeToScVal,
  rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { reader } from "../src/chain.js";
import { cidFromSha256, fromHex, toHex } from "../src/cid.js";
import { EntryError, assertContributeEntry as checkEntry, contributeArgs, signaturePayload, signatureScVal } from "../src/entry.js";
import { stampOk } from "../src/stamp.js";
import { HttpError } from "./errors.js";
import { checkRecentContributor, checkSponsor } from "./limits.js";

export { HttpError, signaturePayload };

const sha256 = (b) => new Uint8Array(createHash("sha256").update(b).digest());
export const sha256Hex = (b) => toHex(sha256(b));
export const cidRaw = (b) => cidFromSha256(sha256(b));

const NETWORKS = {
  testnet: { passphrase: "Test SDF Network ; September 2015", rpc: "https://soroban-testnet.stellar.org", explorer: "https://stellar.expert/explorer/testnet" },
  mainnet: { passphrase: "Public Global Stellar Network ; September 2015", rpc: "https://mainnet.sorobanrpc.com", explorer: "https://stellar.expert/explorer/public" },
};
// Key files go straight from the browser to storage (see uploadRules), so their
// size is bounded by this, not by the function body limit.
export const MAX_KEY_BYTES = 512 * 1024 * 1024;
const SIG_LEDGERS = 60; // a passkey signature is valid for about 5 minutes
const UPLOAD_TOKEN_MS = 10 * 60 * 1000;

export function config(env = process.env) {
  const network = env.PYRE_NETWORK || "testnet";
  const net = NETWORKS[network];
  if (!net) throw new Error(`PYRE_NETWORK must be testnet or mainnet, got ${network}`);
  for (const k of ["PYRE_CEREMONY", "PYRE_REGISTRY", "PYRE_ACCOUNT_WASM", "PYRE_CEREMONY_ID", "PYRE_BLOB_BASE"]) {
    if (!env[k]) throw new Error(`missing env ${k}`);
  }
  return {
    network, ...net,
    rpc: env.PYRE_RPC || net.rpc,
    ceremony: env.PYRE_CEREMONY,
    registry: env.PYRE_REGISTRY,
    accountWasm: env.PYRE_ACCOUNT_WASM,
    ceremonyId: Number(env.PYRE_CEREMONY_ID),
    blobBase: env.PYRE_BLOB_BASE.replace(/\/$/, ""),
    k0Cid: env.PYRE_K0_CID || null,
    verifiers: env.PYRE_VERIFIERS ? JSON.parse(env.PYRE_VERIFIERS) : [],
  };
}

/** What the browser needs. Never includes a secret. */
export function publicConfig(c) {
  const { network, passphrase, rpc: rpcUrl, explorer, ceremony, registry, ceremonyId, blobBase, k0Cid, verifiers } = c;
  return { network, passphrase, rpc: rpcUrl, explorer, ceremony, registry, ceremonyId, blobBase, k0Cid, verifiers };
}

const sponsorKey = (env = process.env) => {
  if (!env.PYRE_SPONSOR_SECRET) throw new Error("missing env PYRE_SPONSOR_SECRET");
  return Keypair.fromSecret(env.PYRE_SPONSOR_SECRET);
};

const isHex = (s, n) => typeof s === "string" && new RegExp(`^[0-9a-f]{${n}}$`).test(s);
const CID_RE = /^bafkrei[a-z2-7]{52}$/;
export const fileUrl = (c, cid) => `${c.blobBase}/zkeys/${cid}.zkey`;

/** Contract address the sponsor's deploy of this passkey's account lands at. */
export function accountAddress(c, sponsorPub, credentialId) {
  const salt = hash(Buffer.from(`pyre-account:${credentialId}`));
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(c.passphrase)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({
      address: new Address(sponsorPub).toScAddress(), salt,
    })),
  }));
  return { salt, address: StrKey.encodeContract(hash(preimage.toXDR())) };
}

async function send(server, c, kp, build) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const src = await server.getAccount(kp.publicKey());
    const tx = build(new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: c.passphrase })).setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new HttpError(400, `refused in simulation: ${sim.error.split("\n")[0]}`);
    const ready = rpc.assembleTransaction(tx, sim).build();
    ready.sign(kp);
    const sent = await server.sendTransaction(ready);
    const code = sent.errorResult?.result().switch().name;
    if (sent.status === "TRY_AGAIN_LATER" || (sent.status === "ERROR" && code === "txBadSeq")) continue;
    if (sent.status === "ERROR") throw new HttpError(502, `rejected: ${code ?? "error"}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (done.status !== "SUCCESS") throw new HttpError(502, `transaction ${sent.hash} ${done.status}`);
    return { hash: sent.hash, returnValue: done.returnValue ? scValToNative(done.returnValue) : null };
  }
  throw new HttpError(503, "network busy, try again");
}

async function contractExists(server, address) {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(address).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }));
  return (await server.getLedgerEntries(key)).entries.length > 0;
}

/** Deploy (once) the passkey account for this credential. Idempotent. */
export async function createAccount(c, body, env = process.env) {
  const { publicKey, credentialId, stamp } = body ?? {};
  if (!isHex(publicKey, 130) || !publicKey.startsWith("04")) throw new HttpError(400, "publicKey must be an uncompressed P-256 point (65 bytes hex, 04...)");
  if (typeof credentialId !== "string" || !/^[A-Za-z0-9_-]{16,1400}$/.test(credentialId)) throw new HttpError(400, "credentialId must be base64url");
  const kp = sponsorKey(env);
  const server = new rpc.Server(c.rpc);
  const { salt, address } = accountAddress(c, kp.publicKey(), credentialId);
  if (await contractExists(server, address)) return { address, created: false };
  if (!stampOk(publicKey, credentialId, stamp)) throw new HttpError(400, "missing or wrong proof-of-work stamp for this passkey");
  await checkSponsor(c, kp.publicKey(), "account", env);
  const r = await send(server, c, kp, (b) => b.addOperation(Operation.createCustomContract({
    address: new Address(kp.publicKey()), wasmHash: Buffer.from(c.accountWasm, "hex"), salt,
    constructorArgs: [nativeToScVal(Buffer.from(publicKey, "hex"))],
  })));
  return { address, created: true, tx: r.hash };
}

/**
 * What a browser may upload directly to storage: one key file, at the path
 * named by its content address, never overwriting an existing file, within
 * MAX_KEY_BYTES. The bytes are not seen here; `prepare` downloads the stored
 * file and checks it hashes to the contribution's new key before anything is
 * signed or paid for, so a file that does not match its name is never used.
 */
export function uploadRules(pathname, clientPayload, now = Date.now()) {
  const m = /^zkeys\/(bafkrei[a-z2-7]{52})\.zkey$/.exec(pathname ?? "");
  if (!m) throw new HttpError(400, "uploads go to zkeys/<cid>.zkey only");
  let p;
  try { p = JSON.parse(clientPayload ?? ""); } catch { throw new HttpError(400, "upload payload must be JSON"); }
  if (!isHex(p?.sha256, 64) || cidFromSha256(fromHex(p.sha256)) !== m[1]) throw new HttpError(400, "the path is not the content address of this key's hash");
  if (!Number.isSafeInteger(p.bytes) || p.bytes < 4 || p.bytes > MAX_KEY_BYTES) throw new HttpError(413, `key files must be at most ${MAX_KEY_BYTES} bytes`);
  return {
    allowedContentTypes: ["application/octet-stream"],
    maximumSizeInBytes: p.bytes,
    addRandomSuffix: false,
    allowOverwrite: false,
    validUntil: now + UPLOAD_TOKEN_MS,
  };
}

function contributeOp(c, a, ceremonyId = c.ceremonyId) {
  const [id, prev, next, cid] = contributeArgs(ceremonyId, a);
  return new Contract(c.ceremony).call("contribute", id, new Address(a.account).toScVal(), prev, next, cid);
}

function checkArgs(c, a) {
  if (!StrKey.isValidContract(a?.account ?? "")) throw new HttpError(400, "account must be a C... contract address");
  if (!isHex(a.prevHash, 64) || !isHex(a.newHash, 64)) throw new HttpError(400, "hashes must be 32 bytes hex");
  if (!CID_RE.test(a.cid ?? "")) throw new HttpError(400, "cid must be a raw sha2-256 CIDv1");
  if (cidFromSha256(fromHex(a.newHash)) !== a.cid) throw new HttpError(400, "cid is not the content address of newHash");
}

/** The one invocation the sponsor pays for: contribute on this ceremony, nothing else. */
export function assertContributeEntry(c, entry, a, ceremonyId = c.ceremonyId) {
  try {
    checkEntry(c.ceremony, ceremonyId, entry, a);
  } catch (e) {
    if (e instanceof EntryError) throw new HttpError(400, e.message);
    throw e;
  }
}

async function fetchKey(c, cid) {
  const r = await fetch(fileUrl(c, cid));
  if (!r.ok) throw new HttpError(400, `key file ${cid} is not stored (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

/**
 * Which ceremony a contribution goes to. Any open ceremony on this contract
 * qualifies if it was opened by the same opener as the deployment's ceremony
 * and is for the same circuit and stage one (the app serves those files), so
 * a new ceremony needs no redeploy, and the sponsor never pays for a
 * stranger's ceremony.
 */
export async function contributable(c, chain, requested) {
  const id = requested ?? c.ceremonyId;
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "ceremonyId must be a positive integer");
  const [base, cer] = await Promise.all([
    chain.ceremony(c.ceremonyId),
    id === c.ceremonyId ? null : chain.ceremony(id).catch(() => { throw new HttpError(400, `ceremony ${id} does not exist`); }),
  ]);
  const target = cer ?? base;
  if (target.opener !== base.opener) throw new HttpError(400, `ceremony ${id} was not opened by this deployment's opener`);
  if (target.circuit_hash !== base.circuit_hash || target.ptau_hash !== base.ptau_hash) throw new HttpError(400, `ceremony ${id} is for a different circuit`);
  if (Number(target.beacon_ledger) !== 0) throw new HttpError(400, `ceremony ${id} is closed`);
  return { id, cer: target };
}

/** Build the contribution, simulate it, and hand back the auth entry to sign. */
export async function prepare(c, body, env = process.env) {
  checkArgs(c, body);
  const kp = sponsorKey(env);
  const chain = reader(c);
  const { id, cer } = await contributable(c, chain, body.ceremonyId);
  await Promise.all([
    checkSponsor(c, kp.publicKey(), "invoke", env),
    checkRecentContributor(chain, id, Number(cer.count), body.account),
  ]);
  const file = await fetchKey(c, body.cid);
  if (Buffer.from(file.subarray(0, 4)).toString() !== "zkey") throw new HttpError(400, "the stored file is not a .zkey");
  if (sha256Hex(file) !== body.newHash) throw new HttpError(400, "stored file does not hash to newHash");
  const server = new rpc.Server(c.rpc);
  const src = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: c.passphrase })
    .addOperation(contributeOp(c, body, id)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new HttpError(400, `refused in simulation: ${sim.error.split("\n")[0]}`);
  const auth = sim.result?.auth ?? [];
  if (auth.length !== 1) throw new HttpError(500, `expected one auth entry, got ${auth.length}`);
  const entry = auth[0];
  assertContributeEntry(c, entry, body, id);
  entry.credentials().address().signatureExpirationLedger(sim.latestLedger + SIG_LEDGERS);
  return { entry: entry.toXDR("base64"), expiration: sim.latestLedger + SIG_LEDGERS };
}

/** Attach the passkey signature and submit, paid by the sponsor. */
export async function submit(c, body, env = process.env) {
  checkArgs(c, body);
  let entry;
  try { entry = xdr.SorobanAuthorizationEntry.fromXDR(body.entry, "base64"); } catch { throw new HttpError(400, "entry is not a valid auth entry"); }
  const { id } = await contributable(c, reader(c), body.ceremonyId);
  assertContributeEntry(c, entry, body, id);
  try {
    entry.credentials().address().signature(signatureScVal(body.signature));
  } catch (e) {
    throw new HttpError(400, e.message);
  }
  const kp = sponsorKey(env);
  await checkSponsor(c, kp.publicKey(), "invoke", env);
  const server = new rpc.Server(c.rpc);
  const op = contributeOp(c, body, id);
  const r = await send(server, c, kp, (b) => b.addOperation(Operation.invokeHostFunction({
    func: op.body().invokeHostFunctionOp().hostFunction(), auth: [entry],
  })));
  return { tx: r.hash, index: r.returnValue };
}

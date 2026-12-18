// Server side of the app: the fee sponsor deploys passkey accounts, relays
// contributions, and relays a team's `open`, so nobody needs XLM. The sponsor
// never signs for anyone: it only pays fees, and only for a pyre-ceremony
// `contribute` or `open` whose files it has checked.
//
// Used by the Vercel functions in api/ and by server/dev.js for local tests.
import {
  Address, BASE_FEE, Contract, Keypair, Operation, StrKey, TransactionBuilder, hash, nativeToScVal,
  rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { reader } from "../src/chain.js";
import { cidFromSha256, fromHex, toHex } from "../src/cid.js";
import { EntryError, assertContributeEntry as checkEntry, assertOpenEntry as checkOpenEntry, assertCallEntry, contributeArgs, openArgs, signaturePayload, signatureScVal } from "../src/entry.js";
import { PTAU, ptauByHash } from "../src/ptau.js";
import { ActionError, actionCall, checkAction } from "../src/actions.js";
import { circuitPath } from "../src/files.js";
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

function instanceKey(address) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(address).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }));
}

async function contractExists(server, address) {
  return (await server.getLedgerEntries(instanceKey(address))).entries.length > 0;
}

/** True if `address` is a deployed pyre-account (runs the account WASM this deployment uses). */
export async function isPasskeyAccount(c, address, server = new rpc.Server(c.rpc)) {
  if (!StrKey.isValidContract(address ?? "")) return false;
  const r = await server.getLedgerEntries(instanceKey(address));
  if (!r.entries.length) return false;
  const exe = r.entries[0].val.contractData().val().instance().executable();
  return exe.switch().name === "contractExecutableWasm" && Buffer.from(exe.wasmHash()).toString("hex") === c.accountWasm;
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
  const m = /^(?:zkeys\/(bafkrei[a-z2-7]{52})\.zkey|circuits\/(bafkrei[a-z2-7]{52})\.r1cs)$/.exec(pathname ?? "");
  if (!m) throw new HttpError(400, "uploads go to zkeys/<cid>.zkey or circuits/<cid>.r1cs only");
  m[1] = m[1] ?? m[2];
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
 * Which ceremony a contribution goes to. The sponsor pays for an open ceremony
 * if it was opened either by this deployment's opener (the ceremony in
 * PYRE_CEREMONY_ID) or by a Pyre passkey account (a team that opened it from
 * the console), and if its stage one is a public file Pyre knows, so the
 * contributor's browser can fetch and check every input. It never pays for a
 * ceremony a stranger opened with an ordinary account.
 */
export async function contributable(c, chain, requested, isAccount = (a) => isPasskeyAccount(c, a)) {
  const id = requested ?? c.ceremonyId;
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "ceremonyId must be a positive integer");
  const [base, cer] = await Promise.all([
    chain.ceremony(c.ceremonyId),
    id === c.ceremonyId ? null : chain.ceremony(id).catch(() => { throw new HttpError(400, `ceremony ${id} does not exist`); }),
  ]);
  const target = cer ?? base;
  if (target.opener !== base.opener && !(await isAccount(target.opener))) {
    throw new HttpError(400, `ceremony ${id} was not opened through Pyre`);
  }
  if (!ptauByHash(target.ptau_hash)) throw new HttpError(400, `ceremony ${id} starts from a stage-one file Pyre does not know`);
  if (Number(target.beacon_ledger) !== 0) throw new HttpError(400, `ceremony ${id} is closed`);
  return { id, cer: target };
}

const MAX_MIN_CONTRIBUTORS = 1000;
const MAX_DELAY = 17_280 * 7; // a week of ledgers

function checkOpenArgs(a) {
  if (!StrKey.isValidContract(a?.account ?? "")) throw new HttpError(400, "account must be a C... contract address");
  for (const k of ["circuitHash", "k0Hash", "ptauHash"]) if (!isHex(a[k], 64)) throw new HttpError(400, `${k} must be 32 bytes hex`);
  if (!ptauByHash(a.ptauHash)) throw new HttpError(400, `ptauHash must be one of the public stage-one files (powers ${Object.keys(PTAU).join(", ")})`);
  if (!Number.isInteger(a.minContributors) || a.minContributors < 1 || a.minContributors > MAX_MIN_CONTRIBUTORS) throw new HttpError(400, `minContributors must be 1 to ${MAX_MIN_CONTRIBUTORS}`);
  if (!Number.isInteger(a.delay) || a.delay < 12 || a.delay > MAX_DELAY) throw new HttpError(400, `delay must be 12 to ${MAX_DELAY} ledgers`);
}

async function fetchStored(c, path, want, magic) {
  const r = await fetch(`${c.blobBase}/${path}`);
  if (!r.ok) throw new HttpError(400, `${path} is not stored (${r.status})`);
  const b = new Uint8Array(await r.arrayBuffer());
  if (Buffer.from(b.subarray(0, 4)).toString() !== magic) throw new HttpError(400, `${path} is not a .${magic} file`);
  if (sha256Hex(b) !== want) throw new HttpError(400, `${path} does not hash to the value given`);
  return b;
}

function openOp(c, a) {
  return new Contract(c.ceremony).call("open", ...openArgs(a));
}

/**
 * Open a ceremony for a team, signed by their passkey account, paid by the
 * sponsor. The circuit and first key must already be stored under their
 * content addresses; the first contributor's browser checks the key really
 * comes from that circuit and stage one before building on it.
 */
export async function openPrepare(c, body, env = process.env) {
  checkOpenArgs(body);
  const kp = sponsorKey(env);
  const server = new rpc.Server(c.rpc);
  if (!(await isPasskeyAccount(c, body.account, server))) throw new HttpError(400, "account must be a Pyre passkey account");
  await checkSponsor(c, kp.publicKey(), "invoke", env);
  await fetchStored(c, circuitPath(cidFromSha256(fromHex(body.circuitHash))), body.circuitHash, "r1cs");
  await fetchStored(c, `zkeys/${cidFromSha256(fromHex(body.k0Hash))}.zkey`, body.k0Hash, "zkey");
  const src = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: c.passphrase })
    .addOperation(openOp(c, body)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new HttpError(400, `refused in simulation: ${sim.error.split("\n")[0]}`);
  const auth = sim.result?.auth ?? [];
  if (auth.length !== 1) throw new HttpError(500, `expected one auth entry, got ${auth.length}`);
  const entry = auth[0];
  assertOpen(c, entry, body);
  entry.credentials().address().signatureExpirationLedger(sim.latestLedger + SIG_LEDGERS);
  return { entry: entry.toXDR("base64"), expiration: sim.latestLedger + SIG_LEDGERS };
}

function assertOpen(c, entry, a) {
  try { checkOpenEntry(c.ceremony, entry, a); } catch (e) {
    if (e instanceof EntryError) throw new HttpError(400, e.message);
    throw e;
  }
}

/** Attach the passkey signature to the open and submit it; returns the new ceremony id. */
export async function openSubmit(c, body, env = process.env) {
  checkOpenArgs(body);
  let entry;
  try { entry = xdr.SorobanAuthorizationEntry.fromXDR(body.entry, "base64"); } catch { throw new HttpError(400, "entry is not a valid auth entry"); }
  assertOpen(c, entry, body);
  try { entry.credentials().address().signature(signatureScVal(body.signature)); } catch (e) { throw new HttpError(400, e.message); }
  const kp = sponsorKey(env);
  await checkSponsor(c, kp.publicKey(), "invoke", env);
  const server = new rpc.Server(c.rpc);
  const op = openOp(c, body);
  const r = await send(server, c, kp, (b) => b.addOperation(Operation.invokeHostFunction({
    func: op.body().invokeHostFunctionOp().hostFunction(), auth: [entry],
  })));
  return { tx: r.hash, ceremonyId: Number(r.returnValue) };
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

/**
 * After open: the opener closes (commit_beacon) and finalizes; anyone attests.
 * The contracts enforce who may do what (opener.require_auth, attester auth,
 * one attestation each); the relay only checks the request, that the signer
 * is a Pyre passkey account, and for finalize that the final key is stored.
 */
function validAction(a) {
  try { checkAction(a); } catch (e) { if (e instanceof ActionError) throw new HttpError(400, e.message); throw e; }
  if (!StrKey.isValidContract(a.account ?? "")) throw new HttpError(400, "account must be a C... contract address");
}

function assertAction(c, entry, a) {
  const call = actionCall(c, a);
  try { assertCallEntry(call.contract, call.fn, call.args, entry, a.account); } catch (e) {
    if (e instanceof EntryError) throw new HttpError(400, e.message);
    throw e;
  }
}

export async function actPrepare(c, body, env = process.env) {
  validAction(body);
  const kp = sponsorKey(env);
  const server = new rpc.Server(c.rpc);
  if (!(await isPasskeyAccount(c, body.account, server))) throw new HttpError(400, "account must be a Pyre passkey account");
  await checkSponsor(c, kp.publicKey(), "invoke", env);
  if (body.action === "finalize") await fetchStored(c, `zkeys/${body.finalCid}.zkey`, body.finalHash, "zkey");
  const call = actionCall(c, body);
  const src = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: c.passphrase })
    .addOperation(new Contract(call.contract).call(call.fn, ...call.args)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new HttpError(400, `refused in simulation: ${sim.error.split("\n")[0]}`);
  const auth = sim.result?.auth ?? [];
  if (auth.length !== 1) throw new HttpError(500, `expected one auth entry, got ${auth.length}`);
  const entry = auth[0];
  assertAction(c, entry, body);
  entry.credentials().address().signatureExpirationLedger(sim.latestLedger + SIG_LEDGERS);
  return { entry: entry.toXDR("base64"), expiration: sim.latestLedger + SIG_LEDGERS };
}

export async function actSubmit(c, body, env = process.env) {
  validAction(body);
  let entry;
  try { entry = xdr.SorobanAuthorizationEntry.fromXDR(body.entry, "base64"); } catch { throw new HttpError(400, "entry is not a valid auth entry"); }
  assertAction(c, entry, body);
  try { entry.credentials().address().signature(signatureScVal(body.signature)); } catch (e) { throw new HttpError(400, e.message); }
  const kp = sponsorKey(env);
  await checkSponsor(c, kp.publicKey(), "invoke", env);
  const server = new rpc.Server(c.rpc);
  const call = actionCall(c, body);
  const op = new Contract(call.contract).call(call.fn, ...call.args);
  const r = await send(server, c, kp, (b) => b.addOperation(Operation.invokeHostFunction({
    func: op.body().invokeHostFunctionOp().hostFunction(), auth: [entry],
  })));
  const out = { tx: r.hash, action: body.action };
  if (body.action === "finalize") {
    // Registering needs no signature: the registry copies the record from the ceremony contract.
    out.vkHash = Buffer.from(r.returnValue).toString("hex");
    const reg = await send(server, c, kp, (b) => b.addOperation(new Contract(c.registry).call("register", nativeToScVal(BigInt(body.id), { type: "u64" }))));
    out.registerTx = reg.hash;
  }
  if (body.action === "attest") out.attestations = Number(r.returnValue);
  return out;
}

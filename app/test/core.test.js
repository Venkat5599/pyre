import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { Address, Keypair, StrKey, authorizeEntry, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import * as snarkjs from "snarkjs";
import { cidRaw, config, contributable, sha256Hex, uploadRules, assertContributeEntry, accountAddress, MAX_KEY_BYTES } from "../server/core.js";
import { countRecent, checkSponsor, limits } from "../server/limits.js";
import { makeStamp, stampOk } from "../src/stamp.js";
import { handle } from "../server/routes.js";
import { badgeSvg } from "../server/seal.js";
import { signaturePayload, signatureScVal, contributeArgs } from "../src/entry.js";
import { checkAssertion, derToLowS } from "../src/passkey.js";
import { encodeSnarkjs, findKeys, parts, interfaceOf } from "../src/vk.js";

const R = new URL("../../rehearsal/", import.meta.url);
// snarkjs keeps its curve's worker threads alive; close them so the run ends.
after(async () => { await globalThis.curve_bn128?.terminate(); });
const run = JSON.parse(readFileSync(new URL("run.json", R)));
const CEREMONY = StrKey.encodeContract(Buffer.alloc(32, 1));
const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 2));
const env = {
  PYRE_NETWORK: "testnet", PYRE_CEREMONY: CEREMONY, PYRE_REGISTRY: StrKey.encodeContract(Buffer.alloc(32, 3)),
  PYRE_ACCOUNT_WASM: "ab".repeat(32), PYRE_CEREMONY_ID: "7", PYRE_BLOB_BASE: "https://blob.example/",
};
const cfg = config(env);
const a = { account: ACCOUNT, prevHash: "11".repeat(32), newHash: "22".repeat(32), cid: "bafkreigrif3dngvm75anvibzoimsdt3r2up4eqht54zs7bl3kinhw7qini" };

function entryFor(over = {}) {
  const x = { ...a, ...over };
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(x.account).toScAddress(), nonce: xdr.Int64.fromString("12345"),
      signatureExpirationLedger: 900, signature: xdr.ScVal.scvVoid(),
    })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
        contractAddress: new Address(over.contract ?? CEREMONY).toScAddress(),
        functionName: over.fn ?? "contribute",
        args: over.args ?? contributeArgs(over.id ?? 7, x),
      })),
      subInvocations: over.sub ?? [],
    }),
  });
}

test("key files are named by the same CID the rehearsal recorded on chain", () => {
  const k1 = readFileSync(new URL("keys/k1.zkey", R));
  const step = run.steps.find((s) => s.what === "contribute" && s.index === 1);
  assert.equal(cidRaw(k1), step.cid);
  assert.equal(sha256Hex(k1), step.new);
});

test("a browser may upload one key file only to its own content address", () => {
  const k1 = new Uint8Array(readFileSync(new URL("keys/k1.zkey", R)));
  const cid = cidRaw(k1), sha = sha256Hex(k1);
  const ok = uploadRules(`zkeys/${cid}.zkey`, JSON.stringify({ sha256: sha, bytes: k1.length }), 1000);
  assert.deepEqual(ok.allowedContentTypes, ["application/octet-stream"]);
  assert.equal(ok.maximumSizeInBytes, k1.length);
  assert.equal(ok.allowOverwrite, false);
  assert.equal(ok.addRandomSuffix, false);
  assert.equal(ok.validUntil, 1000 + 10 * 60 * 1000);
  const p = (o) => JSON.stringify({ sha256: sha, bytes: k1.length, ...o });
  assert.throws(() => uploadRules(`files/${cid}.zkey`, p()), /zkeys/);
  assert.throws(() => uploadRules(`zkeys/${cid}.zkey/../x`, p()), /zkeys/);
  assert.throws(() => uploadRules(`zkeys/${cid}.zkey`, "nope"), /JSON/);
  assert.throws(() => uploadRules(`zkeys/${cid}.zkey`, p({ sha256: "00".repeat(32) })), /content address/);
  assert.throws(() => uploadRules(`zkeys/${cidRaw(new Uint8Array([1]))}.zkey`, p()), /content address/);
  assert.throws(() => uploadRules(`zkeys/${cid}.zkey`, p({ bytes: MAX_KEY_BYTES + 1 })), /at most/);
  assert.throws(() => uploadRules(`zkeys/${cid}.zkey`, p({ bytes: 0 })), /at most/);
  // Large keys are allowed now: the limit is storage's, not the function body's.
  assert.equal(uploadRules(`zkeys/${cid}.zkey`, p({ bytes: 300 * 1024 * 1024 })).maximumSizeInBytes, 300 * 1024 * 1024);
});

test("an account stamp is bound to its credential and key", async () => {
  const pk = "04" + "ab".repeat(64), cred = "Y3JlZGVudGlhbC1vbmUtdGVzdA";
  const nonce = await makeStamp(pk, cred, 12);
  assert.ok(stampOk(pk, cred, nonce, 12));
  assert.ok(!stampOk(pk, cred + "x", nonce, 12) || !stampOk(pk, cred + "y", nonce, 12));
  assert.ok(!stampOk("04" + "cd".repeat(64), cred, nonce, 20));
  assert.ok(!stampOk(pk, cred, -1, 12));
  assert.ok(!stampOk(pk, cred, "7", 12));
  assert.ok(!stampOk(pk, cred, undefined, 12));
});

test("the sponsor counts its own last hour of deploys and contributions from Horizon records", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const op = (min, fn, type = "invoke_host_function") => ({ type, function: fn, created_at: new Date(now - min * 60000).toISOString() });
  const recs = [
    op(1, "HostFunctionTypeHostFunctionTypeInvokeContract"),
    op(5, "HostFunctionTypeHostFunctionTypeCreateContractV2"),
    op(9, "HostFunctionTypeHostFunctionTypeInvokeContract"),
    op(20, "", "payment"),
    op(59, "HostFunctionTypeHostFunctionTypeCreateContractV2"),
    op(61, "HostFunctionTypeHostFunctionTypeInvokeContract"),
    op(90, "HostFunctionTypeHostFunctionTypeCreateContractV2"),
  ];
  assert.deepEqual(countRecent(recs, now), { account: 2, invoke: 2 });
  assert.deepEqual(limits({}), { floorXlm: 50, accountsPerHour: 60, contributionsPerHour: 120 });
});

test("the sponsor refuses to pay when it is low or over its hourly cap", async () => {
  const now = new Date().toISOString();
  const fake = (xlm, n, fn) => async (url) => ({
    ok: true,
    json: async () => (url.includes("/operations")
      ? { _embedded: { records: Array.from({ length: n }, () => ({ type: "invoke_host_function", function: fn, created_at: now })) } }
      : { balances: [{ asset_type: "native", balance: String(xlm) }] }),
  });
  const env = { PYRE_SPONSOR_FLOOR_XLM: "50", PYRE_MAX_ACCOUNTS_PER_HOUR: "3", PYRE_MAX_CONTRIBUTIONS_PER_HOUR: "4" };
  const G = Keypair.random().publicKey();
  await assert.doesNotReject(checkSponsor(cfg, G, "account", env, fake(100, 2, "CreateContractV2")));
  await assert.rejects(checkSponsor(cfg, G, "account", env, fake(49.9, 0, "")), (e) => e.status === 503);
  await assert.rejects(checkSponsor(cfg, G, "account", env, fake(100, 3, "CreateContractV2")), (e) => e.status === 429 && /passkeys/.test(e.message));
  await assert.doesNotReject(checkSponsor(cfg, G, "invoke", env, fake(100, 3, "InvokeContract")));
  await assert.rejects(checkSponsor(cfg, G, "invoke", env, fake(100, 4, "InvokeContract")), (e) => e.status === 429 && /contributions/.test(e.message));
  await assert.rejects(checkSponsor(cfg, G, "invoke", env, async () => ({ ok: false, status: 500 })), (e) => e.status === 503);
});

test("the relay accepts only an entry for exactly this contribution", () => {
  assert.doesNotThrow(() => assertContributeEntry(cfg, entryFor(), a));
  const bad = {
    "another account": entryFor({ account: StrKey.encodeContract(Buffer.alloc(32, 9)) }),
    "another contract": entryFor({ contract: StrKey.encodeContract(Buffer.alloc(32, 8)) }),
    "another function": entryFor({ fn: "fork" }),
    "another ceremony": entryFor({ id: 8 }),
    "another prev hash": entryFor({ prevHash: "33".repeat(32) }),
    "another new hash": entryFor({ newHash: "44".repeat(32) }),
    "another file": entryFor({ cid: "bafkreia5ec3ndpir2begwhtp2j647nmish7np6wjnxcjoz6xqr7uiprtlu" }),
    "extra argument": entryFor({ args: [...contributeArgs(7, a), nativeToScVal(1)] }),
    "sub-invocation": entryFor({ sub: [entryFor().rootInvocation()] }),
  };
  for (const [name, e] of Object.entries(bad)) {
    // The entry names its own account; assert it against the contribution `a`.
    assert.throws(() => assertContributeEntry(cfg, e, a), (err) => err.status === 400, name);
  }
});

test("the payload the passkey signs is the one stellar-sdk's own signer gets", async () => {
  const e = entryFor();
  const mine = signaturePayload(cfg.passphrase, e);
  let theirs;
  await authorizeEntry(e, async (preimage) => { theirs = hash(preimage.toXDR()); return Buffer.alloc(64); }, 900, cfg.passphrase).catch(() => {});
  assert.ok(theirs, "stellar-sdk did not call the signer");
  assert.equal(Buffer.from(mine).toString("hex"), Buffer.from(theirs).toString("hex"));
  // And it changes with anything signed.
  const other = entryFor({ newHash: "55".repeat(32) });
  assert.notEqual(Buffer.from(signaturePayload(cfg.passphrase, other)).toString("hex"), Buffer.from(mine).toString("hex"));
});

test("the signature struct is a sorted map with the contract's field names", () => {
  const v = signatureScVal({ authenticatorData: "aa", clientDataJSON: "bb", signature: "cc".repeat(64) });
  assert.deepEqual(v.map().map((e) => e.key().sym().toString()), ["authenticator_data", "client_data_json", "signature"]);
  assert.throws(() => signatureScVal({ authenticatorData: "aa", clientDataJSON: "bb", signature: "cc" }), /64 bytes/);
  assert.throws(() => signatureScVal({ authenticatorData: "zz", clientDataJSON: "bb", signature: "cc".repeat(64) }), /hex/);
  assert.throws(() => signatureScVal({ authenticatorData: "a", clientDataJSON: "bb", signature: "cc".repeat(64) }), /hex/);
});

test("the browser runs the account contract's signature checks on a real Chrome assertion", async () => {
  const fx = JSON.parse(readFileSync(new URL("../../contracts/account/fixtures/webauthn.json", import.meta.url)));
  const pk = fx.spki.slice(-130);
  const payload = Uint8Array.from(Buffer.from(fx.challenge_hex, "hex"));
  const sig = { authenticatorData: fx.authData, clientDataJSON: fx.cdj, signature: derToLowS(Buffer.from(fx.sig, "hex")) };
  await assert.doesNotReject(checkAssertion(pk, payload, sig));
  const flip = (h, i, x) => h.slice(0, 2 * i) + (parseInt(h.slice(2 * i, 2 * i + 2), 16) ^ x).toString(16).padStart(2, "0") + h.slice(2 * i + 2);
  await assert.rejects(checkAssertion(pk, payload, { ...sig, authenticatorData: flip(fx.authData, 32, 0x04) }), /UV flag/);
  await assert.rejects(checkAssertion(pk, payload, { ...sig, authenticatorData: flip(fx.authData, 32, 0x01) }), /UP flag/);
  await assert.rejects(checkAssertion(pk, new Uint8Array(32), sig), /challenge/);
  await assert.rejects(checkAssertion(pk, payload, { ...sig, authenticatorData: flip(fx.authData, 36, 0x01) }), /does not verify/);
  await assert.rejects(checkAssertion("04" + "11".repeat(64), payload, sig), /./);
});

test("DER signatures become r|s with low S", () => {
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  const enc = (x) => { let h = x.toString(16); if (h.length % 2) h = "0" + h; if (parseInt(h[0], 16) >= 8) h = "00" + h; return h; };
  const der = (r, s) => { const R = enc(r), S = enc(s); const body = `02${(R.length / 2).toString(16).padStart(2, "0")}${R}02${(S.length / 2).toString(16).padStart(2, "0")}${S}`; return Buffer.from(`30${(body.length / 2).toString(16).padStart(2, "0")}${body}`, "hex"); };
  const r = 0x1234n, highS = n - 5n;
  const out = derToLowS(der(r, highS));
  assert.equal(out.length, 128);
  assert.equal(BigInt("0x" + out.slice(64)), 5n);
  assert.equal(BigInt("0x" + out.slice(0, 64)), r);
  assert.equal(BigInt("0x" + derToLowS(der(r, 7n)).slice(64)), 7n);
});

test("account addresses are derived from the sponsor and the credential", () => {
  const kp = Keypair.random();
  const x = accountAddress(cfg, kp.publicKey(), "credential-one-aaaa");
  assert.ok(StrKey.isValidContract(x.address));
  assert.equal(accountAddress(cfg, kp.publicKey(), "credential-one-aaaa").address, x.address);
  assert.notEqual(accountAddress(cfg, kp.publicKey(), "credential-two-aaaa").address, x.address);
  assert.notEqual(accountAddress(config({ ...env, PYRE_NETWORK: "mainnet" }), kp.publicKey(), "credential-one-aaaa").address, x.address);
});

test("the browser encoder matches the contract fixtures made from real keys", async () => {
  for (const [file, fx] of [["keys/final.zkey", "bn254-sealed"], ["keys/k0.zkey", "bn254-nophase2"]]) {
    const vk = await snarkjs.zKey.exportVerificationKey(new URL(file, R).pathname);
    const want = readFileSync(new URL(`../../contracts/ceremony/fixtures/${fx}.hex`, import.meta.url), "utf8").trim();
    assert.equal(encodeSnarkjs(vk).hex, want);
  }
  const p = parts("Bn254", readFileSync(new URL("../../contracts/ceremony/fixtures/bn254-nophase2.hex", import.meta.url), "utf8").trim());
  assert.equal(p.gamma, p.delta);
  assert.equal(p.inputs, 1);
});

test("verifying keys are found in contract storage shaped like Soroban verifiers", () => {
  const vkHex = readFileSync(new URL("../../contracts/ceremony/fixtures/bn254-sealed.hex", import.meta.url), "utf8").trim();
  const p = parts("Bn254", vkHex);
  const b = (h) => xdr.ScVal.scvBytes(Buffer.from(h, "hex"));
  const ics = [vkHex.slice(896, 1024), vkHex.slice(1024)];
  const struct = xdr.ScVal.scvMap(["alpha", "beta", "delta", "gamma", "ic"].map((k) => new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(k), val: k === "ic" ? xdr.ScVal.scvVec(ics.map(b)) : b(p[k]),
  })));
  const storage = [
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("Admin"), val: nativeToScVal(1) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("InsertVk")]), val: struct }),
  ];
  const keys = findKeys(storage);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].name, "InsertVk");
  assert.equal(keys[0].curve, "Bn254");
  assert.equal(keys[0].hex, vkHex);
});

test("the contract interface is read from WASM and key-swapping functions are flagged", () => {
  const wasm = readFileSync(new URL("../../contracts/target/wasm32v1-none/release/pyre_ceremony.wasm", import.meta.url));
  const i = interfaceOf(wasm);
  assert.ok(i.functions.includes("contribute"));
  assert.deepEqual(i.swappers, []);
  assert.deepEqual(interfaceOf(null), { functions: [], swappers: [] });

  // A minimal WASM whose contract interface declares verify, set_vk and upgrade.
  const fn = (name) => xdr.ScSpecEntry.scSpecEntryFunctionV0(new xdr.ScSpecFunctionV0({ doc: "", name, inputs: [], outputs: [] })).toXDR();
  const spec = Buffer.concat(["verify", "set_vk", "upgrade", "__constructor"].map(fn));
  const name = Buffer.from("contractspecv0");
  const leb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };
  const body = Buffer.concat([leb(name.length), name, spec]);
  const fake = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0]), leb(body.length), body]);
  const j = interfaceOf(fake);
  assert.deepEqual(j.functions, ["verify", "set_vk", "upgrade", "__constructor"]);
  assert.deepEqual(j.swappers, ["set_vk", "upgrade"]);
});

test("the API answers config without secrets and refuses bad input before touching the network", async () => {
  const e = { ...env, PYRE_SPONSOR_SECRET: Keypair.random().secret() };
  const call = (method, path, body) => handle(new Request(`http://x${path}`, { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" } }), e);
  const c = await (await call("GET", "/api/config")).json();
  assert.equal(c.ceremony, CEREMONY);
  assert.ok(!JSON.stringify(c).includes(e.PYRE_SPONSOR_SECRET));
  assert.ok(!("accountWasm" in c));
  assert.equal((await call("GET", "/api/nope")).status, 404);
  assert.equal((await call("POST", "/api/account", { publicKey: "02" + "ab".repeat(32), credentialId: "x".repeat(20) })).status, 400);
  assert.equal((await call("POST", "/api/account", { publicKey: "04" + "ab".repeat(64), credentialId: "bad id!" })).status, 400);
  assert.equal((await call("POST", "/api/prepare", { ...a, account: Keypair.random().publicKey() })).status, 400);
  assert.equal((await call("POST", "/api/prepare", { ...a, prevHash: "xyz" })).status, 400);
  assert.equal((await call("POST", "/api/prepare", { ...a, cid: "QmNotRaw" })).status, 400);
  assert.equal((await call("POST", "/api/submit", { ...a, entry: "AAAA", signature: {} })).status, 400);
  // The cid must be the content address of newHash, so a file can't be named for another key.
  const other = cidRaw(new Uint8Array([7, 7, 7]));
  const r = await call("POST", "/api/prepare", { ...a, cid: other });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /content address/);
  // Upload tokens: only the client-token handshake, only for a key's own address.
  assert.equal((await call("POST", "/api/blob", { type: "blob.upload-completed", payload: {} })).status, 400);
  const tok = await call("POST", "/api/blob", { type: "blob.generate-client-token", payload: { pathname: "zkeys/evil.html", clientPayload: "{}", multipart: false } });
  assert.equal(tok.status, 400);
  assert.match((await tok.json()).error, /zkeys/);

  const notJson = await handle(new Request("http://x/api/prepare", { method: "POST", body: "{" }), e);
  assert.equal(notJson.status, 400);
});

test("seal status and badge: JSON and SVG from the registry record, bad input refused", async () => {
  const vk = "ab".repeat(32);
  const rec = { ceremony_id: 4, contributors: 6, attestations: 2, beacon_ledger: 6297690, beacon_hash: "cd".repeat(32), final_hash: "ef".repeat(32), final_cid: "bafkreiexample", registered_ledger: 6297700 };
  const fake = (r) => ({ lookup: async () => r, latestLedger: async () => 6300000 });
  const get = (path, reader) => handle(new Request(`http://x${path}`), env, { reader });

  const s = await (await get(`/api/seal?vk=${vk}&min=2`, fake(rec))).json();
  assert.equal(s.sealed, true);
  assert.equal(s.contributors, 6);
  assert.equal(s.read_at_ledger, 6300000);
  assert.match(s.final_url, /zkeys\/bafkreiexample\.zkey$/);
  assert.equal((await (await get(`/api/seal?vk=${vk}&min=3`, fake(rec))).json()).sealed, false);
  const none = await (await get(`/api/seal?vk=0x${vk.toUpperCase()}`, fake(null))).json();
  assert.deepEqual([none.registered, none.sealed, none.vk_hash], [false, false, vk]);

  const b = await get(`/api/badge?vk=${vk}&min=2`, fake(rec));
  assert.equal(b.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.equal(b.headers.get("access-control-allow-origin"), "*");
  const svg = await b.text();
  assert.match(svg, /sealed · 6 contributors · 2 attestations/);
  assert.match(svg, /#1d7a3a/);
  assert.match(await (await get(`/api/badge?vk=${vk}&min=5`, fake(rec))).text(), /2\/5 attestations/);
  assert.match(await (await get(`/api/badge?vk=${vk}`, fake(null))).text(), /not registered/);
  assert.doesNotMatch(badgeSvg({ registered: true, sealed: true, contributors: "<x>", attestations: 1, network: "t", read_at_ledger: 1 }), /<x>/);

  for (const q of ["", "?vk=xyz", `?vk=${vk}&min=-1`, `?vk=${vk}&min=1.5`]) {
    assert.equal((await get(`/api/seal${q}`, fake(rec))).status, 400, q);
  }
});

test("the relay pays for open ceremonies opened through Pyre, and nothing else", async () => {
  const c = config(env);
  const PT8 = "5c411c13838e8e3ff80b6f87b81a0a92a66d2e64e82dd6af88ffc8ea89a548f6";
  const base = { opener: "GOPENER", circuit_hash: "aa", ptau_hash: PT8, beacon_ledger: 6297690, count: 6 };
  const table = {
    [c.ceremonyId]: base,
    10: { ...base, beacon_ledger: 0, count: 0 },                     // deployment opener, new circuit is fine
    11: { ...base, beacon_ledger: 0, opener: "GSTRANGER" },          // ordinary account: refused
    12: { ...base, beacon_ledger: 0, opener: "CTEAMPASSKEY" },       // a team's passkey account: accepted
    13: { ...base, beacon_ledger: 0, opener: "CTEAMPASSKEY", ptau_hash: "ff".repeat(32) }, // unknown stage one
  };
  const chain = { ceremony: async (id) => { if (!table[id]) throw new Error("#1"); return table[id]; } };
  const isAccount = async (a) => a === "CTEAMPASSKEY";
  assert.equal((await contributable(c, chain, 10, isAccount)).id, 10);
  assert.equal((await contributable(c, chain, 12, isAccount)).id, 12);
  await assert.rejects(contributable(c, chain, undefined, isAccount), /closed/);
  await assert.rejects(contributable(c, chain, 11, isAccount), /not opened through Pyre/);
  await assert.rejects(contributable(c, chain, 13, isAccount), /stage-one file/);
  await assert.rejects(contributable(c, chain, 99, isAccount), /does not exist/);
  await assert.rejects(contributable(c, chain, 0, isAccount), /positive integer/);
  await assert.rejects(contributable(c, chain, "10", isAccount), /positive integer/);
});

test("open: the entry must be exactly the ceremony asked for, and bad parameters never reach the network", async () => {
  const e = { ...env, PYRE_SPONSOR_SECRET: Keypair.random().secret() };
  const call = (path, body) => handle(new Request(`http://x${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), e);
  const ok = { account: StrKey.encodeContract(Buffer.alloc(32, 3)), circuitHash: "11".repeat(32), k0Hash: "22".repeat(32),
    ptauHash: "5c411c13838e8e3ff80b6f87b81a0a92a66d2e64e82dd6af88ffc8ea89a548f6", minContributors: 3, delay: 720 };
  for (const bad of [{ ptauHash: "33".repeat(32) }, { minContributors: 0 }, { delay: 5 }, { account: "GABC" }, { k0Hash: "zz" }]) {
    const r = await call("/api/open-prepare", { ...ok, ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  // The browser-side check: an entry for other parameters is refused before signing.
  const { openArgs, assertOpenEntry } = await import("../src/entry.js");
  const ceremony = config(env).ceremony;
  const mk = (a) => new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(ok.account).toScAddress(), nonce: xdr.Int64.fromString("1"), signatureExpirationLedger: 10, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
        contractAddress: new Address(ceremony).toScAddress(), functionName: "open", args: openArgs(a) })),
      subInvocations: [] }),
  });
  assert.doesNotThrow(() => assertOpenEntry(ceremony, mk(ok), ok));
  assert.throws(() => assertOpenEntry(ceremony, mk({ ...ok, minContributors: 1 }), ok), /arguments differ/);
  assert.throws(() => assertOpenEntry(ceremony, mk({ ...ok, k0Hash: "44".repeat(32) }), ok), /arguments differ/);
});

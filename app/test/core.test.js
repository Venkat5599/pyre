import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { Address, Keypair, StrKey, authorizeEntry, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import * as snarkjs from "snarkjs";
import { cidRaw, config, sha256Hex, storeKey, assertContributeEntry, accountAddress } from "../server/core.js";
import { handle } from "../server/routes.js";
import { signaturePayload, signatureScVal, contributeArgs } from "../src/entry.js";
import { derToLowS } from "../src/passkey.js";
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

test("storeKey keeps only real .zkey files under their CID", async () => {
  const k1 = new Uint8Array(readFileSync(new URL("keys/k1.zkey", R)));
  let stored;
  const r = await storeKey(cfg, k1, async (path, b) => { stored = { path, n: b.length }; return `https://x/${path}`; });
  assert.equal(stored.path, `zkeys/${r.cid}.zkey`);
  assert.equal(stored.n, k1.length);
  await assert.rejects(storeKey(cfg, new Uint8Array(0), async () => ""), /empty/);
  await assert.rejects(storeKey(cfg, new TextEncoder().encode("hello world"), async () => ""), /not a .zkey/);
  const big = new Uint8Array(4 * 1024 * 1024 + 1); big.set(new TextEncoder().encode("zkey"));
  await assert.rejects(storeKey(cfg, big, async () => ""), /above/);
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
  const notJson = await handle(new Request("http://x/api/prepare", { method: "POST", body: "{" }), e);
  assert.equal(notJson.status, 400);
});

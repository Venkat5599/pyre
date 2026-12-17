import "./style.css";
import { StrKey } from "@stellar/stellar-sdk";
import { reader, short } from "./chain.js";
import { sha256, fromHex, toHex } from "./cid.js";
import { contractLink, el, link, loadConfig, nav } from "./ui.js";
import { encodeSnarkjs, findKeys, interfaceOf, parts } from "./vk.js";

const root = document.getElementById("app");
let cfg, chain, out;

async function verdict(source, key, swappers) {
  const hash = toHex(await sha256(fromHex(key.hex)));
  const p = parts(key.curve, key.hex);
  const rec = await chain.lookup(hash).catch(() => null);
  const noPhase2 = p.gamma === p.delta;
  let level, head, body;
  if (noPhase2) {
    level = "bad"; head = "Anyone can forge proofs for this key";
    body = "Its delta equals its gamma, so the per-circuit setup step never ran. This is the mistake behind the first exploits of live ZK apps.";
  } else if (rec) {
    level = rec.attestations > 0 ? "good" : "warn";
    head = `Made by ${rec.contributors} people in Pyre ceremony ${rec.ceremony_id}`;
    body = rec.attestations > 0
      ? `Faking a proof would need every one of them to collude. ${rec.attestations} independent check${rec.attestations === 1 ? "" : "s"} re-ran the whole transcript and got this key.`
      : "Registered, but nobody has attested to re-running the transcript yet. Treat it as unchecked.";
  } else {
    level = "warn"; head = "No Pyre seal on this key";
    body = "There is no public record of who made it. In the keys we could read across Stellar ZK repositories, 74 of 77 were made by one person, who can forge proofs with them.";
  }
  const card = el("section", { class: `card verdict ${level}` },
    el("p", { class: "eyebrow" }, source),
    el("h2", {}, head), el("p", {}, body),
    el("dl", {},
      el("dt", {}, "Curve"), el("dd", {}, key.curve === "Bn254" ? "BN254" : "BLS12-381"),
      el("dt", {}, "Public inputs"), el("dd", {}, String(p.inputs)),
      el("dt", {}, "Key hash"), el("dd", { class: "mono" }, short(hash, 12)),
      rec ? [el("dt", {}, "Beacon ledger"), el("dd", {}, String(rec.beacon_ledger)),
        el("dt", {}, "Ceremony"), el("dd", {}, link(`/?c=${rec.ceremony_id}`, `#${rec.ceremony_id}`, false))] : null));
  if (swappers?.length) {
    card.append(el("p", { class: "flag" }, `This contract has function${swappers.length > 1 ? "s" : ""} that look able to replace its key or code: ${swappers.join(", ")}. A ceremony does not protect a key its admin can swap.`));
  }
  return card;
}

async function checkContract(id) {
  const inst = await chain.instance(id);
  if (!inst) return [el("p", { class: "err", role: "alert" }, "No contract with that ID on this network.")];
  const keys = findKeys(inst.storage);
  const { swappers } = interfaceOf(inst.wasm);
  if (!keys.length) {
    return [el("section", { class: "card" }, el("h2", {}, "No verifying key found in this contract's storage"),
      el("p", {}, "Some verifiers keep the key elsewhere. Paste its verification_key.json below instead."),
      swappers.length ? el("p", { class: "flag" }, `Functions that look able to replace its key or code: ${swappers.join(", ")}.`) : null)];
  }
  return Promise.all(keys.map((k) => verdict(`Key "${k.name}" in ${short(id, 6)}`, k, swappers)));
}

async function run(input) {
  out.replaceChildren(el("p", { class: "muted", role: "status" }, "Checking…"));
  try {
    const s = input.trim();
    let cards;
    if (/^C[A-Z2-7]{55}$/.test(s)) {
      if (!StrKey.isValidContract(s)) throw new Error("That contract ID has a typo: its checksum does not match.");
      cards = await checkContract(s);
    }
    else if (/^[0-9a-f]{64}$/i.test(s)) {
      const rec = await chain.lookup(s.toLowerCase()).catch(() => null);
      cards = [rec
        ? el("section", { class: `card verdict ${rec.attestations ? "good" : "warn"}` }, el("h2", {}, `Made by ${rec.contributors} people in Pyre ceremony ${rec.ceremony_id}`), el("p", {}, `${rec.attestations} attestation${rec.attestations === 1 ? "" : "s"}.`))
        : el("section", { class: "card verdict warn" }, el("h2", {}, "No Pyre seal on this key hash"))];
    } else if (s.startsWith("{")) cards = [await verdict("Pasted verification key", encodeSnarkjs(JSON.parse(s)))];
    else throw new Error("Paste a contract ID (C…), a 64-character key hash, or a verification_key.json.");
    out.replaceChildren(...cards);
  } catch (e) {
    out.replaceChildren(el("p", { class: "err", role: "alert" }, e.message));
  }
}

(async () => {
  try {
    cfg = await loadConfig();
    chain = reader(cfg);
  } catch (e) {
    root.replaceChildren(nav("check"), el("main", { id: "main" }, el("p", { class: "err" }, e.message)));
    return;
  }
  const input = el("textarea", { id: "q", rows: 3, spellcheck: "false", placeholder: "C… contract ID, key hash, or verification_key.json" });
  const go = el("button", { class: "primary", type: "button", onclick: () => run(input.value) }, "Check");
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); run(input.value); } });
  out = el("div", { class: "results", "aria-live": "polite" });
  const examples = (cfg.verifiers ?? []).map((v) => el("button", { type: "button", class: "chip", onclick: () => { input.value = v.id; run(v.id); } }, v.label));
  root.replaceChildren(nav("check"), el("main", { id: "main" },
    el("p", { class: "eyebrow" }, `Checker · ${cfg.network}`),
    el("h1", {}, "Who made this key?"),
    el("p", { class: "lede" }, "Paste a Stellar contract that verifies Groth16 proofs. The checker reads its verifying key from the chain and tells you whether it came out of a Pyre ceremony, whether its setup step was skipped, and whether its admin can swap it."),
    el("section", { class: "card" }, el("label", { for: "q" }, "Contract, key hash or verification key"), input,
      el("div", { class: "row" }, go, examples.length ? el("span", { class: "muted" }, "Try:") : null, examples)),
    out,
    el("p", { class: "muted small" }, "Registry: ", contractLink(cfg, cfg.registry))));
  const q = new URLSearchParams(location.search).get("q");
  if (q) { input.value = q; run(q); }
})();

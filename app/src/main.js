import "./style.css";
import { reader, short } from "./chain.js";
import { contribute, keyUrl } from "./contribute.js";
import { createPasskey, supported } from "./passkey.js";
import { contractLink, el, link, loadConfig, nav, txLink } from "./ui.js";

const STAGES = [
  ["download", "Download the current key and check it against Stellar"],
  ["verify", "Verify the key builds on the circuit and public stage one"],
  ["contribute", "Mix in your randomness, then throw it away"],
  ["upload", "Store your new key under its content address"],
  ["prepare", "Build the Stellar transaction and check what you will sign"],
  ["sign", "Sign it with your passkey"],
  ["submit", "Record it on Stellar"],
];
const ME = "pyre.passkey";

const root = document.getElementById("app");
let cfg, chain, viewId;

function mine() {
  try {
    const v = JSON.parse(localStorage.getItem(ME) ?? "null");
    return v && v.network === cfg.network && v.ceremony === cfg.ceremony ? v : null;
  } catch { return null; }
}

async function ensureAccount(status) {
  let me = mine();
  if (me) return me;
  status("Creating a passkey on this device…");
  const pk = await createPasskey();
  status("Setting up your Stellar account (paid for by Pyre)…");
  const r = await fetch("/api/account", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pk) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || "account setup failed");
  me = { ...pk, address: j.address, network: cfg.network, ceremony: cfg.ceremony };
  localStorage.setItem(ME, JSON.stringify(me));
  return me;
}

function stateLine(c, fin, latest) {
  if (fin) return ["sealed", "Finished. The final key is recorded on Stellar."];
  if (c.beacon_ledger) {
    const left = c.beacon_ledger - latest;
    return ["closed", left > 0
      ? `Closed. Waiting for ledger ${c.beacon_ledger} (about ${Math.max(1, Math.round(left * 5 / 60))} min), whose hash becomes the final step.`
      : `Closed. Ledger ${c.beacon_ledger} has passed; its hash is the final step.`];
  }
  return ["open", `Open. ${c.count} of at least ${c.min_contributors} contributions so far.`];
}

async function steps(c) {
  const rows = [];
  for (let i = c.count; i >= Math.max(1, c.count - 49); i--) rows.push(chain.step(viewId, i).then((s) => ({ i, ...s })));
  return Promise.all(rows);
}

function contributePanel(c) {
  const box = el("section", { class: "card", "aria-labelledby": "contrib-h" });
  if (c.beacon_ledger) {
    box.append(el("h2", { id: "contrib-h" }, "Contributions are closed"),
      el("p", { class: "muted" }, "This ceremony stopped taking contributions when its beacon ledger was fixed."));
    return box;
  }
  const me = mine();
  const typed = el("input", { id: "typed", type: "text", autocomplete: "off", spellcheck: "false", placeholder: "Optional: type anything. It adds to the randomness." });
  const go = el("button", { class: "primary", type: "button" }, me ? "Contribute" : "Create a passkey and contribute");
  const status = el("p", { class: "status", role: "status", "aria-live": "polite" });
  const list = el("ol", { class: "stages" }, STAGES.map(([k, label]) => el("li", { "data-stage": k }, label)));
  const result = el("div", { class: "result" });

  go.addEventListener("click", async () => {
    go.disabled = true;
    result.replaceChildren();
    list.querySelectorAll("li").forEach((li) => li.removeAttribute("data-state"));
    try {
      const acct = await ensureAccount((t) => (status.textContent = t));
      status.textContent = "";
      let seen = [];
      const r = await contribute(cfg, chain, acct, { typed: typed.value, name: "pyre web" }, (stage) => {
        seen.push(stage);
        list.querySelectorAll("li").forEach((li) => {
          const k = li.dataset.stage;
          li.dataset.state = k === stage ? "now" : seen.includes(k) ? "done" : "";
        });
      });
      list.querySelectorAll("li").forEach((li) => (li.dataset.state = "done"));
      typed.value = "";
      result.append(
        el("p", { class: "ok" }, `Contribution #${r.index} is on Stellar.`),
        el("p", {}, "Transaction ", txLink(cfg, r.tx), " · your key ", link(keyUrl(cfg, r.cid), short(r.newHash, 8))),
        el("p", { class: "muted" }, "The randomness you added existed only inside a worker on this page, and that worker has closed."));
      setTimeout(render, 1500);
    } catch (e) {
      const cur = list.querySelector('li[data-state="now"]');
      if (cur) cur.dataset.state = "failed";
      result.append(el("p", { class: "err", role: "alert" }, e.name === "NotAllowedError" ? "The passkey prompt was cancelled or timed out." : e.message));
    } finally {
      go.disabled = false;
    }
  });

  box.append(...[
    el("h2", { id: "contrib-h" }, "Add your contribution"),
    el("p", {}, "Your browser downloads the current key, checks it, mixes in fresh randomness and throws that randomness away. Your passkey signs the step, and Pyre pays the network fee."),
    me ? el("p", { class: "muted" }, "Your account: ", contractLink(cfg, me.address)) : null,
    supported() ? null : el("p", { class: "err" }, "This browser has no passkey support."),
    el("label", { for: "typed", class: "sr" }, "Extra randomness"), typed,
    el("div", { class: "row" }, go), status, list, result,
  ].filter(Boolean));
  return box;
}

async function render() {
  const [c, fin, latest] = await Promise.all([chain.ceremony(viewId), chain.finalOf(viewId), chain.latestLedger()]);
  const [state, line] = stateLine(c, fin, latest);
  const rows = await steps(c);
  const reg = fin ? await chain.lookup(fin.vk_hash).catch(() => null) : null;

  const page = el("main", { id: "main" },
    el("p", { class: "eyebrow" }, `Ceremony ${viewId} · ${cfg.network} · ${c.curve === "Bn254" || c.curve?.[0] === "Bn254" ? "BN254" : "BLS12-381"}`),
    el("h1", {}, "Make this key together"),
    el("p", { class: "lede" }, "Each person mixes randomness into the key from a browser tab and throws it away. If even one of them was honest, nobody can ever fake a proof with the finished key."),
    el("section", { class: `card state ${state}` },
      el("p", { class: "big" }, line),
      el("dl", {},
        el("dt", {}, "Contributions"), el("dd", {}, String(c.count)),
        el("dt", {}, fin || c.beacon_ledger ? "Last contributed key" : "Current key"), el("dd", { class: "mono" }, short(c.head, 10)),
        el("dt", {}, "Contract"), el("dd", {}, contractLink(cfg, cfg.ceremony)),
        c.beacon_ledger ? [el("dt", {}, "Beacon ledger"), el("dd", {}, String(c.beacon_ledger))] : null,
        fin ? [el("dt", {}, "Final verifying key"), el("dd", { class: "mono" }, link(`/check?q=${fin.vk_hash}`, short(fin.vk_hash, 10), false))] : null,
        reg ? [el("dt", {}, "Registry"), el("dd", {}, `${reg.contributors} contributors · ${reg.attestations} attestation${reg.attestations === 1 ? "" : "s"}`)] : null)),
    viewId === cfg.ceremonyId ? contributePanel(c) : el("p", { class: "muted" }, "Viewing an earlier ceremony. ", link("/", "Go to the open one", false)),
    el("section", { class: "card", "aria-labelledby": "log-h" },
      el("h2", { id: "log-h" }, "Every step, as recorded on Stellar"),
      rows.length ? el("table", {},
        el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "#"), el("th", { scope: "col" }, "Contributor"), el("th", { scope: "col" }, "New key"), el("th", { scope: "col" }, "Ledger"))),
        el("tbody", {}, rows.map((s) => el("tr", {},
          el("td", {}, String(s.i)),
          el("td", { class: "mono" }, contractLink(cfg, s.contributor, short(s.contributor, 5))),
          el("td", { class: "mono" }, link(keyUrl(cfg, s.file_cid), short(s.new_hash, 8))),
          el("td", {}, String(s.ledger))))))
        : el("p", { class: "muted" }, "No contributions yet. Be the first.")));
  root.replaceChildren(nav("ceremony"), page);
}

(async () => {
  try {
    cfg = await loadConfig();
    chain = reader(cfg);
    const q = Number(new URLSearchParams(location.search).get("c"));
    viewId = Number.isInteger(q) && q > 0 ? q : cfg.ceremonyId;
    await render();
  } catch (e) {
    root.replaceChildren(nav("ceremony"), el("main", { id: "main" }, el("p", { class: "err", role: "alert" }, `Could not load the ceremony: ${e.message}`)));
  }
})();

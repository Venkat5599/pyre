// Small DOM helpers. Text goes in through textContent only.
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid instanceof Node ? kid : String(kid));
  return n;
}

export function link(href, text, ext = true) {
  return el("a", { href, ...(ext ? { target: "_blank", rel: "noopener" } : {}) }, text);
}

export function nav(active) {
  const item = (href, label, key) => el("a", { href, class: active === key ? "on" : null, "aria-current": active === key ? "page" : null }, label);
  return el("header", { class: "top" },
    el("a", { href: "/", class: "brand", "aria-label": "Pyre home" }, el("img", { src: "/brand/pyre-symbol.svg", alt: "", width: 26, height: 26 }), el("span", {}, "pyre")),
    el("nav", {}, item("/", "Ceremony", "ceremony"), item("/check", "Check a key", "check")));
}

export async function loadConfig() {
  const r = await fetch("/api/config");
  if (!r.ok) throw new Error("could not load the app's configuration");
  return r.json();
}

export const txLink = (cfg, hash, text) => link(`${cfg.explorer}/tx/${hash}`, text ?? `${hash.slice(0, 10)}…`);
export const contractLink = (cfg, id, text) => link(`${cfg.explorer}/contract/${id}`, text ?? `${id.slice(0, 6)}…${id.slice(-6)}`);

// A small hash router: #/path?query. Old addresses (/check?q=…, /?c=N) are
// moved into the hash once, on load.
import { useSyncExternalStore } from "react";

function migrate() {
  const { pathname, search, hash } = window.location;
  if (hash) return;
  const q = new URLSearchParams(search);
  if (pathname.replace(/\/$/, "") === "/check") history.replaceState(null, "", `/#/check${search}`);
  else if (q.get("c")) history.replaceState(null, "", `/#/ceremonies/${q.get("c")}`);
}
migrate();

const read = () => window.location.hash.replace(/^#/, "") || "/";
const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

export function useRoute() {
  const raw = useSyncExternalStore(subscribe, read, () => "/");
  const [path, query = ""] = raw.split("?");
  return { path: path || "/", query: new URLSearchParams(query) };
}

export const href = (path: string) => `#${path}`;
export const go = (path: string) => { window.location.hash = path; };

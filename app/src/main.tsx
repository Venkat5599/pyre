import "./index.css";
import { lazy, StrictMode, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { PageTitle, Reading, Shell } from "@/components/pyre";
import { usePyre } from "@/lib/pyre";
import { useRoute } from "@/lib/router";
// Each page loads on first visit; the shell and the chain reader are shared.
const Overview = lazy(() => import("@/pages/overview"));
const Contribute = lazy(() => import("@/pages/contribute"));
const Registry = lazy(() => import("@/pages/registry"));
const Check = lazy(() => import("@/pages/check"));
const Open = lazy(() => import("@/pages/open"));
const CeremonyList = lazy(() => import("@/pages/ceremonies").then((m) => ({ default: m.CeremonyList })));
const CeremonyDetail = lazy(() => import("@/pages/ceremonies").then((m) => ({ default: m.CeremonyDetail })));

const TITLES: Record<string, string> = {
  "/": "Overview", "/contribute": "Contribute", "/ceremonies": "Ceremonies", "/registry": "Registry", "/check": "Check a key",
};

function Page() {
  const { path, query } = useRoute();
  const init = usePyre((s) => s.init);
  useEffect(() => { void init(); }, [init]);
  useEffect(() => {
    const m = path.match(/^\/ceremonies\/(\d+)$/);
    document.title = `${m ? `Ceremony ${m[1]}` : TITLES[path] ?? "Not found"} · Pyre`;
    window.scrollTo(0, 0);
  }, [path]);

  const m = path.match(/^\/ceremonies\/(\d+)$/);
  if (m) return <CeremonyDetail id={Number(m[1])} />;
  switch (path) {
    case "/": return <Overview />;
    case "/contribute": return <Contribute />;
    case "/open": return <Open />;
    case "/ceremonies": return <CeremonyList />;
    case "/registry": return <Registry />;
    case "/check": return <Check initial={query.get("q") ?? ""} />;
    default:
      return (
        <Shell path={path} crumbs={[{ label: "Not found" }]}>
          <PageTitle title="Nothing here" line={<>This address is not a page of the app. <a className="underline" href="#/">Go to the overview</a>.</>} />
        </Shell>
      );
  }
}

function App() {
  const { path } = useRoute();
  return (
    <Suspense fallback={<Shell path={path} crumbs={[{ label: "Loading" }]}><Reading what="Loading" /></Shell>}>
      <Page />
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);

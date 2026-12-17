import "./index.css";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { PageTitle, Shell } from "@/components/pyre";
import { usePyre } from "@/lib/pyre";
import { useRoute } from "@/lib/router";
import Check from "@/pages/check";
import { CeremonyDetail, CeremonyList } from "@/pages/ceremonies";
import Contribute from "@/pages/contribute";
import Overview from "@/pages/overview";
import Registry from "@/pages/registry";

const TITLES: Record<string, string> = {
  "/": "Overview", "/contribute": "Contribute", "/ceremonies": "Ceremonies", "/registry": "Registry", "/check": "Check a key",
};

function App() {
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

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);

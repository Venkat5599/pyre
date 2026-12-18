import { CirclePlus, ArrowUpRight, FlameKindling, Home, KeyRound, LayoutGrid, ListOrdered, ScrollText, ShieldCheck } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import { fmt, short, STATUS_LABEL, type Status, usePyre } from "@/lib/pyre";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

const LANDING = "https://pyre-gray.vercel.app";

export const NAV: { path: string; title: string; icon: ComponentType<{ className?: string }> }[] = [
  { path: "/", title: "Overview", icon: LayoutGrid },
  { path: "/contribute", title: "Contribute", icon: FlameKindling },
  { path: "/open", title: "Start a ceremony", icon: CirclePlus },
  { path: "/ceremonies", title: "Ceremonies", icon: ListOrdered },
  { path: "/registry", title: "Registry", icon: ShieldCheck },
  { path: "/check", title: "Check a key", icon: KeyRound },
];

function Symbol({ className }: { className?: string }) {
  return <img src="/brand/pyre-symbol.svg" alt="" width={20} height={20} className={cn("size-5 shrink-0", className)} />;
}

function NavItems({ path }: { path: string }) {
  const { setOpenMobile } = useSidebar();
  const active = (p: string) => (p === "/" ? path === "/" : path === p || path.startsWith(`${p}/`));
  return (
    <SidebarMenu className="gap-0.5">
      {NAV.map(({ path: p, title, icon: Icon }) => (
        <SidebarMenuItem key={p}>
          <SidebarMenuButton isActive={active(p)} tooltip={title} render={<a href={href(p)} onClick={() => setOpenMobile(false)} />}>
            <Icon />
            <span>{title}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

export function Shell({ path, crumbs, children }: { path: string; crumbs: { label: string; to?: string }[]; children: ReactNode }) {
  const { cfg, ledger } = usePyre();
  return (
    <SidebarProvider>
      <Sidebar variant="inset" collapsible="icon">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" tooltip="Pyre home page" render={<a href={LANDING} aria-label="Pyre home page" />}>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] ring-1 ring-foreground/10">
                  <Symbol />
                </span>
                <span className="flex min-w-0 flex-col leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="text-[15px] font-semibold">pyre</span>
                  <span className="truncate text-xs text-muted-foreground">Key ceremonies on Stellar</span>
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
            <SidebarGroup>
              <SidebarGroupContent>
                <NavItems path={path} />
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup className="mt-auto">
              <SidebarGroupContent>
                <SidebarMenu className="gap-0.5">
                  <SidebarMenuItem>
                    <SidebarMenuButton size="sm" tooltip="Back to the site" render={<a href={LANDING} />}>
                      <Home />
                      <span>Back to the site</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton size="sm" tooltip="Source on GitHub" render={<a href="https://github.com/Venkat5599/pyre" target="_blank" rel="noopener" />}>
                      <ScrollText />
                      <span>Source and evidence</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </nav>
        </SidebarContent>
        <SidebarFooter>
          <div className="rounded-lg px-2 py-1.5 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
            <div className="flex items-center justify-between gap-2">
              <span>Network</span>
              <span className="font-medium text-foreground capitalize">{cfg?.network ?? "…"}</span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span>Ceremony contract</span>
              {cfg ? <ChainLink kind="contract" id={cfg.ceremony} className="text-foreground" /> : <span>…</span>}
            </div>
          </div>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur md:rounded-t-xl">
          <SidebarTrigger className="-ms-1" />
          <Separator orientation="vertical" className="me-1 data-vertical:h-4 data-vertical:self-center" />
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex min-w-0 items-center gap-1.5 text-sm">
              {crumbs.map((c, k) => (
                <li key={k} className="flex min-w-0 items-center gap-1.5">
                  {k > 0 && <span aria-hidden className="text-muted-foreground">/</span>}
                  {c.to ? (
                    <a href={href(c.to)} className="truncate text-muted-foreground transition-colors hover:text-foreground">{c.label}</a>
                  ) : (
                    <span aria-current="page" className="truncate font-medium">{c.label}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground" title="Latest closed ledger on this network">
            <span className="hidden sm:inline">Ledger</span>
            <span className="num text-sm text-foreground">{ledger ? fmt(ledger) : "…"}</span>
          </div>
        </header>
        <div className="mx-auto flex w-full max-w-[1400px] min-w-0 flex-1 flex-col gap-6 p-4 md:p-6">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}

export function PageTitle({ title, line, action }: { title: string; line?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {line && <p className="mt-1 max-w-[68ch] text-sm text-muted-foreground">{line}</p>}
      </div>
      {action}
    </div>
  );
}

const TONE: Record<Status, string> = {
  open: "bg-amber-wash text-amber-ink",
  closing: "bg-secondary text-ink-2",
  closed: "bg-secondary text-ink-2",
  sealed: "bg-good-wash text-good",
};

export function StatusBadge({ status }: { status: Status }) {
  return <Badge className={cn("rounded-full px-2 font-medium", TONE[status])}>{STATUS_LABEL[status]}</Badge>;
}

export function ChainLink({ kind, id, text, className }: { kind: "contract" | "tx" | "account"; id: string; text?: string; className?: string }) {
  const cfg = usePyre((s) => s.cfg);
  if (!cfg) return <span className="num">{short(id)}</span>;
  const path = kind === "account" ? (id.startsWith("C") ? "contract" : "account") : kind;
  return (
    <a href={`${cfg.explorer}/${path}/${id}`} target="_blank" rel="noopener"
      className={cn("num inline-flex items-center gap-0.5 underline decoration-foreground/20 underline-offset-[3px] transition-colors hover:decoration-amber", className)}>
      {text ?? short(id, 5)}
      <ArrowUpRight className="size-3 opacity-60" aria-hidden />
    </a>
  );
}

export function FileLink({ cid, hash }: { cid: string; hash: string }) {
  const cfg = usePyre((s) => s.cfg);
  return (
    <a href={cfg ? `${cfg.blobBase}/zkeys/${cid}.zkey` : undefined} target="_blank" rel="noopener"
      className="num underline decoration-foreground/20 underline-offset-[3px] transition-colors hover:decoration-amber" title={`SHA-256 ${hash}`}>
      {short(hash, 6)}
    </a>
  );
}

/** Label / value pairs in two columns, stacked on phones. */
export function Facts({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="mb-2 min-w-0 break-words sm:mb-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Stat({ label, value, caption }: { label: string; value: ReactNode; caption?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-2xl bg-card p-5 ring-1 ring-foreground/8">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="num text-3xl font-medium tracking-tight">{value}</span>
      {caption && <span className="truncate text-xs text-muted-foreground">{caption}</span>}
    </div>
  );
}

export function Panel({ title, action, children, className, id }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section aria-labelledby={title && id ? id : undefined} className={cn("flex min-w-0 flex-col gap-4 rounded-2xl bg-card p-5 ring-1 ring-foreground/8", className)}>
      {(title || action) && (
        <div className="flex items-center justify-between gap-3">
          {title && <h2 id={id} className="text-base font-medium">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Reading({ what = "Reading from Stellar" }: { what?: string }) {
  return <p role="status" className="text-sm text-muted-foreground">{what}…</p>;
}

/** One box per contribution the ceremony needs; filled boxes are recorded on Stellar. */
export function Tally({ count, min }: { count: number; min: number }) {
  const n = Math.max(min, count);
  return (
    <div className="flex flex-wrap gap-1.5" role="img" aria-label={`${count} of at least ${min} contributions`}>
      {Array.from({ length: n }, (_, k) => (
        <span key={k} className={k < count ? "h-2.5 w-8 rounded-full bg-amber" : "h-2.5 w-8 rounded-full bg-secondary ring-1 ring-foreground/10 ring-inset"} />
      ))}
    </div>
  );
}

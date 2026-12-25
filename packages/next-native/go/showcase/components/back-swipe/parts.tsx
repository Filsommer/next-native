import Link from "next/link";
import { BackButton } from "./back-button";
import { lab } from "@/lib/back-swipe";

const top = { paddingTop: "calc(env(safe-area-inset-top) + 8px)" };
const bottom = { paddingBottom: "calc(env(safe-area-inset-bottom) + 8px)" };

// A layout's band: blue, labelled as staying. `safe`: it is the screen's top (or bottom) edge.
export function Band({ label, safe, sticky, className = "", children }: { label: string; safe?: "top" | "bottom"; sticky?: "top" | "bottom"; className?: string; children?: React.ReactNode }) {
  const pos = sticky === "top" ? "sticky top-0 z-10" : sticky === "bottom" ? "sticky bottom-0 z-10" : "";
  return (
    <div className={`${pos} bg-blue-600 px-4 py-2.5 text-white ${className}`} style={safe === "top" ? top : safe === "bottom" ? bottom : undefined}>
      <p className="text-[11px] font-bold uppercase tracking-wide opacity-80">Layout · stays</p>
      <p className="text-[17px] font-semibold">{label}</p>
      {children}
    </div>
  );
}

// A case's page: amber (page 1) or green (page 2), labelled as sliding; page 1 pushes page 2 inside the same layouts.
export function LabPage({ id, page, next, safeTop, rows = 6, children }: { id: string; page: 1 | 2; next?: string; safeTop?: boolean; rows?: number; children?: React.ReactNode }) {
  const c = lab(id);
  const tint = page === 1 ? "bg-amber-100 text-amber-950 dark:bg-amber-900 dark:text-amber-50" : "bg-emerald-100 text-emerald-950 dark:bg-emerald-900 dark:text-emerald-50";
  return (
    <main className={`min-h-full flex-1 px-4 pb-6 pt-3 ${tint}`} style={safeTop ? top : undefined}>
      <div className="flex items-center justify-between">
        <BackButton from={page} />
        <span className="text-[11px] font-bold uppercase tracking-wide opacity-70">Page · slides</span>
      </div>
      <h1 className="pt-3 text-[26px] font-bold leading-tight">{c.n}. {c.title}: page {page}</h1>
      <p className="pt-2 text-[15px] leading-snug"><b>Stays:</b> {c.stays}</p>
      <p className="pt-1 text-[15px] leading-snug"><b>Slides:</b> {c.slides}</p>
      {next && (
        <Link href={next} className="mt-4 block rounded-xl bg-black/80 px-4 py-3 text-center text-[17px] font-semibold text-white dark:bg-white/90 dark:text-black">
          Push page 2
        </Link>
      )}
      {page === 2 && <p className="pt-4 text-[14px] leading-snug opacity-80">Swipe from the left edge: let go past half to go back, before half to stay. Or tap ‹ Back.{c.how && ` ${c.how}`}</p>}
      {children}
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="mt-2 rounded-lg bg-black/5 px-3 py-2.5 text-[15px] dark:bg-white/10">Page {page} row {i + 1}</div>
      ))}
    </main>
  );
}

// A full-height column: the layout's bands around the page.
export function Column({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh flex-col">{children}</div>;
}

export { bottom as safeBottom, top as safeTop };

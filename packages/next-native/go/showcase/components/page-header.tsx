import Link from "next/link";

// Every entry's top: back to the showcase's list, the title, and its source.
export function PageHeader({ id, title, children }: { id: string; title: string; children?: React.ReactNode }) {
  return (
    <header className="px-4 pb-3" style={{ paddingTop: "calc(env(safe-area-inset-top) + 12px)" }}>
      <div className="flex items-center justify-between text-[15px]">
        <Link href="/" className="text-accent">‹ Showcase</Link>
        <Link href={`/source/${id}`} className="text-accent">View source</Link>
      </div>
      <h1 className="pt-3 text-[28px] font-bold leading-tight">{title}</h1>
      {children && <p className="pt-1 text-[15px] leading-snug text-muted">{children}</p>}
    </header>
  );
}

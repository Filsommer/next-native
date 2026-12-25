// Row markup shared by the server lists and the client list (no hooks, no "use client": it renders wherever it is
// imported): a coloured tile, two lines, a badge; or one line for the 100,000-row page.
import type { Row } from "@/lib/rows";

export function RichRow({ row }: { row: Row }) {
  return (
    <li className="flex items-center gap-3 border-b border-line bg-card px-4 py-2.5">
      <div className="grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold text-white" style={{ backgroundColor: `hsl(${row.hue} 60% 50%)` }}>
        {row.title[0]}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-medium">{row.title}</p>
        <p className="truncate text-[13px] text-muted">{row.subtitle}</p>
      </div>
      <span className="shrink-0 rounded-full bg-chip px-2 py-0.5 text-[12px] font-medium">{row.badge}</span>
    </li>
  );
}

export function PlainRow({ row }: { row: Row }) {
  return <li className="border-b border-line bg-card px-4 py-3 text-[15px]">{row.title}</li>;
}

export function ListRow({ row, plain }: { row: Row; plain?: boolean }) {
  return plain ? <PlainRow row={row} /> : <RichRow row={row} />;
}

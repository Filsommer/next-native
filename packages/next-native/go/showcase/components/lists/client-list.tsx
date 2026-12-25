"use client";
import { useLayoutEffect, useState } from "react";
import type { Row } from "@/lib/rows";
import { ListRow } from "./rows";

// (b) the same rows mapped by a "use client" component: React renders them in JavaScript before anything shows.
let started = 0;
export function ClientList({ data, plain }: { data: Row[]; plain?: boolean }) {
  if (!started) started = performance.now();
  const [ms, setMs] = useState<number | null>(null);
  useLayoutEffect(() => { setMs(performance.now() - started); started = 0; }, [data]);
  return (
    <>
      <p className="px-4 pb-2 text-[13px] text-muted">{ms === null ? "Rendering in JavaScript…" : `Rendered in JavaScript in ${Math.round(ms)} ms`}</p>
      <ul>{data.map((r) => <ListRow key={r.id} row={r} plain={plain} />)}</ul>
    </>
  );
}

"use client";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { loadRows } from "@/app/lists/actions";
import { PAGE } from "@/lib/rows";

// Infinite scroll: the server renders the first page; when the sentinel nears the screen (IntersectionObserver) a
// Server Action returns the next page of server-rendered rows, appended here.
export function Infinite({ first }: { first: ReactNode }) {
  const [pages, setPages] = useState<ReactNode[]>([]);
  const [next, setNext] = useState<number | null>(PAGE);
  const sentinel = useRef<HTMLLIElement>(null);
  const busy = useRef(false);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || next === null) return;
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting || busy.current) return;
      busy.current = true;
      const page = await loadRows(next);
      setPages((p) => [...p, page.rows]);
      setNext(page.next);
      busy.current = false;
    }, { rootMargin: "0px 0px 800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [next]);
  return (
    <>
      {first}
      {pages.map((p, i) => <Fragment key={i}>{p}</Fragment>)}
      {next !== null && <li ref={sentinel} className="px-4 py-6 text-center text-[14px] text-muted">Loading…</li>}
    </>
  );
}

"use client";
// Effects of a page the user leaves and comes back to (islands.js __nnParkIslands / __nnParkScreen): each run and
// cleanup is logged, as's probe does in Chrome.
import Link from "next/link";
import { createPortal } from "react-dom";
import { Activity, startTransition, use, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const log = ((globalThis as unknown as { __fx?: string[] }).__fx ??= []);

export default function Revisit({ name, children }: { name: string; children?: ReactNode }) {
  const [n, setN] = useState(0);
  const [tab, setTab] = useState(true);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    log.push(name + " L+" + (ref.current ? "" : " no ref"));
    return () => { log.push(name + " L-"); };
  }, [name]);
  useEffect(() => {
    log.push(name + " E+" + n);
    return () => { log.push(name + " E-"); };
  }, [name]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <p ref={ref}>{name} {n}</p>
      <button onClick={() => setN(n + 1)}>add</button>
      <button onClick={() => setTab(!tab)}>tab</button>
      <Activity mode={tab ? "visible" : "hidden"}><i>inner</i></Activity>
      {children}
    </div>
  );
}

// Elements an update removes while a transition stays pending (the Link's navigation, or the app's own), as the page is left.
export function Inbox() {
  const [unread, setUnread] = useState(true);
  const [later, setLater] = useState<Promise<string> | null>(null);
  const [n, setN] = useState(0);
  return (
    <main>
      <header><h1>Inbox</h1>{unread && <b>1 new</b>}<span>{`clicks ${n}`}</span></header>
      <section>{[0, 1, 2].map((i) => <p key={i}>{unread && i === 0 && <i>[selected]</i>}{`row ${i} `}<em>{`n ${n}`}</em></p>)}</section>
      <button onClick={() => setN(n + 1)}>inc</button>
      <Link href="/slow" prefetch={false} onClick={() => setUnread(false)}>card</Link>
      <button onClick={() => { setUnread(false); startTransition(() => setLater((globalThis as unknown as { __later: Promise<string> }).__later)); }}>later</button>
      {later && <Later promise={later} />}
    </main>
  );
}
function Later({ promise }: { promise: Promise<string> }) {
  return <u>{use(promise)}</u>;
}

// Portals of a page whose route is frozen (shims/react-dom.js Parked): into an element of its own (recharts 3 draws its
// layers through portals into <g>s of its svg) and into an element of another island (a layout's slot).
let slot: HTMLElement | null = null;
const slotListeners = new Set<() => void>();
export function Slot() {
  return <aside ref={(el) => { slot = el; slotListeners.forEach((l) => l()); }}>slot</aside>;
}
export function Layers() {
  const [g, setG] = useState<SVGGElement | null>(null);
  const [s, setS] = useState<HTMLElement | null>(slot);
  useEffect(() => {
    const l = () => setS(slot);
    slotListeners.add(l);
    l();
    return () => { slotListeners.delete(l); };
  }, []);
  return (
    <div>
      <svg width="10" height="10"><g ref={setG} /></svg>
      {g && createPortal(<text>own layer</text>, g)}
      {s && createPortal(<b>in the slot</b>, s)}
    </div>
  );
}

// What a page shown again reads of the window's scroll in its effects (window-scroll.js: a back swipe's end reads the
// page left's offsets, as Chrome runs a traversal's effects before it restores the page's scroll; racketshop-followups).
export function ScrollRead() {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    log.push("read " + window.scrollY + " " + ref.current?.getBoundingClientRect().top);
    window.scrollBy(0, 10);
    const onScroll = () => { log.push("scroll " + window.scrollY); };
    window.addEventListener("scroll", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); };
  }, []);
  return <p ref={ref}>reads</p>;
}

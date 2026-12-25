"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { Reel } from "@/lib/reels-data";
import { CommentsSheet } from "./comments";

type Load = (offset: number) => Promise<{ items: Reel[]; next: number }>;

// The feed: a vertical scroll-snap box of 100dvh items (scroll-snap-type: y mandatory, scroll-snap-stop: always).
// An IntersectionObserver picks the item at least 60 % on screen: it plays, every other one is paused; the next two
// preload, the rest wait (preload="none" + poster). Three items before the end the next page comes from a Server Action.
export function Feed({ initial, next, load }: { initial: Reel[]; next: number; load: Load }) {
  const [items, setItems] = useState(initial);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(true);
  const [sheet, setSheet] = useState<number | null>(null); // the reel whose comments are open
  const [counts, setCounts] = useState<Record<number, number>>({});
  const onCount = useCallback((id: number, n: number) => setCounts((c) => (c[id] === n ? c : { ...c, [id]: n })), []);
  const closeSheet = useCallback(() => setSheet(null), []);
  const cursor = useRef(next);
  const loading = useRef(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = box.current!;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.index));
    }, { root, threshold: 0.6 });
    root.querySelectorAll("[data-index]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items.length]);

  // Chrome on Android: the keyboard (the comments field) resizes the viewport, the 100dvh items change height and the box
  // is left between two clips: it does not snap again by itself. Back on the nearest clip when the viewport resizes.
  useEffect(() => {
    const snap = () => {
      const el = box.current;
      if (!el || !el.clientHeight) return;
      const top = Math.round(el.scrollTop / el.clientHeight) * el.clientHeight;
      if (Math.abs(el.scrollTop - top) > 1) el.scrollTo({ top });
    };
    const vv = window.visualViewport;
    window.addEventListener("resize", snap);
    vv?.addEventListener("resize", snap);
    return () => { window.removeEventListener("resize", snap); vv?.removeEventListener("resize", snap); };
  }, []);

  useEffect(() => {
    if (active < items.length - 3 || loading.current) return;
    loading.current = true;
    load(cursor.current).then((r) => {
      cursor.current = r.next;
      setItems((p) => [...p, ...r.items]);
      loading.current = false;
    });
  }, [active, items.length, load]);

  const toggleSound = useCallback(() => {
    const m = !muted;
    // in the tap itself (Safari lets a tap unmute a playing video; after it, unmuting pauses it)
    box.current?.querySelectorAll("video").forEach((v) => { v.muted = m; });
    setMuted(m);
  }, [muted]);

  return (
    <div className="relative h-dvh w-full bg-black text-white">
      <div ref={box} className="h-dvh w-full snap-y snap-mandatory overflow-y-scroll overscroll-contain">
        {items.map((r, i) => (
          <ReelItem key={r.id} reel={r} index={i} active={i === active}
            preload={i >= active - 1 && i <= active + 2 ? "auto" : "none"} muted={muted}
            comments={counts[r.id] ?? r.comments} onComments={() => setSheet(r.id)} />
        ))}
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-3"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 8px)" }}>
        <Link href="/" aria-label="Back" className="pointer-events-auto grid size-10 place-items-center rounded-full bg-black/30 text-2xl">‹</Link>
        <p className="text-base font-semibold drop-shadow">For You</p>
        <button type="button" onClick={toggleSound} aria-label={muted ? "Sound on" : "Sound off"}
          className="pointer-events-auto grid size-10 place-items-center rounded-full bg-black/30">
          <Icon d={muted ? MUTED : SOUND} className="size-6" />
        </button>
      </div>
      <CommentsSheet reelId={sheet} onClose={closeSheet} onCount={onCount} />
    </div>
  );
}

function ReelItem({ reel, index, active, preload, muted, comments, onComments }: {
  reel: Reel; index: number; active: boolean; preload: "auto" | "none"; muted: boolean;
  comments: number; onComments: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(false);
  const [liked, setLiked] = useState(false);
  const [hearts, setHearts] = useState<{ id: number; x: number; y: number; r: number }[]>([]);
  const tap = useRef<{ t: number; timer?: ReturnType<typeof setTimeout> }>({ t: 0 });

  useEffect(() => {
    const v = video.current!;
    v.muted = muted;
    if (active && !paused) v.play().catch(() => {});
    else v.pause();
  }, [active, paused, muted]);

  useEffect(() => {
    if (active) return;
    setPaused(false);
    const v = video.current;
    if (v && v.currentTime > 0) v.currentTime = 0; // back to the start when it comes back, as the apps do
  }, [active]);

  const onTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const now = performance.now(), last = tap.current.t;
    tap.current.t = now;
    if (now - last < 280) { // double tap: like + a heart where the finger was
      clearTimeout(tap.current.timer);
      tap.current.t = 0;
      const rect = e.currentTarget.getBoundingClientRect();
      setLiked(true);
      const h = { id: now, x: e.clientX - rect.left, y: e.clientY - rect.top, r: Math.round(Math.random() * 40 - 20) };
      setHearts((p) => [...p, h]);
      return;
    }
    tap.current.timer = setTimeout(() => setPaused((p) => !p), 280);
  };

  const likes = reel.likes + (liked ? 1 : 0);
  return (
    <section data-index={index} className="relative h-dvh w-full snap-start snap-always overflow-hidden"
      style={{ backgroundColor: `hsl(${reel.hue} 40% 12%)` }}>
      <video ref={video} src={reel.src} poster={reel.poster} preload={preload} autoPlay={index === 0} muted loop playsInline className="absolute inset-0 h-full w-full object-cover" />
      <div className="absolute inset-0" onClick={onTap} />
      {paused && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Icon d={PLAY} className="size-20 opacity-80" />
        </div>
      )}
      <AnimatePresence>
        {hearts.map((h) => (
          <motion.div key={h.id} className="pointer-events-none absolute text-red-500"
            style={{ left: h.x - 48, top: h.y - 48, rotate: h.r }}
            initial={{ scale: 0, opacity: 1 }} animate={{ scale: [0, 1.3, 1], opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -120, scale: 1.6, transition: { duration: 0.5 } }}
            transition={{ duration: 0.35 }}
            onAnimationComplete={() => setTimeout(() => setHearts((p) => p.filter((x) => x.id !== h.id)), 150)}>
            <Icon d={HEART} className="size-24 drop-shadow-lg" />
          </motion.div>
        ))}
      </AnimatePresence>
      <aside className="absolute right-2 flex flex-col items-center gap-5" style={{ bottom: "calc(env(safe-area-inset-bottom) + 96px)" }}>
        <div className="grid size-12 place-items-center rounded-full border-2 border-white text-lg font-bold"
          style={{ backgroundColor: `hsl(${reel.hue} 70% 45%)` }}>{reel.author[0].toUpperCase()}</div>
        <RailButton label={fmt(likes)} onClick={() => setLiked((l) => !l)} aria={liked ? "Unlike" : "Like"}>
          <Icon d={HEART} className={`size-9 ${liked ? "text-red-500" : ""}`} />
        </RailButton>
        <RailButton label={fmt(comments)} aria="Comments" onClick={onComments}><Icon d={COMMENT} className="size-9" /></RailButton>
        <RailButton label={fmt(reel.shares)} aria="Share"><Icon d={SHARE} className="size-9" /></RailButton>
      </aside>
      <div className="pointer-events-none absolute left-3 right-20 flex flex-col gap-1.5"
        style={{ bottom: "calc(env(safe-area-inset-bottom) + 24px)" }}>
        <p className="font-semibold drop-shadow">@{reel.author}</p>
        <p className="text-sm leading-snug drop-shadow">{reel.caption}</p>
        <p className="text-xs opacity-90 drop-shadow">♫ {reel.song}</p>
      </div>
    </section>
  );
}

function RailButton({ label, aria, onClick, children }: { label: string; aria: string; onClick?: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={aria} className="flex flex-col items-center gap-1 drop-shadow">
      {children}
      <span className="text-xs font-semibold">{label}</span>
    </button>
  );
}

const fmt = (n: number) => (n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}K` : n.toLocaleString("en-US"));

function Icon({ d, className }: { d: string; className?: string }) {
  return <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden><path d={d} /></svg>;
}
const HEART = "M12 21.35 10.55 20C5.4 15.36 2 12.27 2 8.5 2 5.41 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.08C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.41 22 8.5c0 3.77-3.4 6.86-8.55 11.53L12 21.35z";
const COMMENT = "M12 3C6.5 3 2 6.58 2 11c0 2.13 1.04 4.06 2.74 5.5L4 21l4.6-2.3c1.07.29 2.2.45 3.4.45 5.5 0 10-3.58 10-8.15S17.5 3 12 3z";
const SHARE = "M14 4l8 7.5-8 7.5v-4.6c-5.2 0-8.7 1.6-11.2 5.1C3.9 14.4 7 9.6 14 8.6V4z";
const PLAY = "M8 5v14l11-7z";
const SOUND = "M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z";
const MUTED = "M16.5 12A4.5 4.5 0 0 0 14 8v2.18l2.45 2.45c.03-.2.05-.41.05-.63zM19 12c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a9 9 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z";

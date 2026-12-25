"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useDragControls } from "motion/react";
import { getComments, postComment, type CommentsState } from "@/app/reels/actions";
import type { Comment } from "@/lib/reels-comments";

// The comments sheet, as TikTok / Reels have it: it slides up over the playing clip (the clip keeps playing, dimmed),
// a scrolling list (avatar, name, text, time, like), a field at the bottom that posts through a Server Action
// (useActionState). Drag the top bar down, tap the dimmed clip or × to close. Light and dark follow the system.
export function CommentsSheet({ reelId, onClose, onCount }: {
  reelId: number | null; onClose: () => void; onCount: (id: number, count: number) => void;
}) {
  return (
    <AnimatePresence>
      {reelId !== null && <Sheet key={reelId} reelId={reelId} onClose={onClose} onCount={onCount} />}
    </AnimatePresence>
  );
}

function Sheet({ reelId, onClose, onCount }: { reelId: number; onClose: () => void; onCount: (id: number, count: number) => void }) {
  const drag = useDragControls();
  const list = useRef<HTMLUListElement>(null);
  const [loaded, setLoaded] = useState<CommentsState | null>(null);
  const [posted, post, posting] = useActionState(postComment.bind(null, reelId), null as unknown as CommentsState);
  const state = posted ?? loaded;

  useEffect(() => {
    let live = true;
    getComments(reelId).then((s) => { if (live) { setLoaded(s); onCount(reelId, s.count); } });
    return () => { live = false; };
  }, [reelId, onCount]);

  useEffect(() => {
    if (!posted) return;
    onCount(reelId, posted.count);
    if (!posted.error) list.current?.scrollTo({ top: 0, behavior: "smooth" }); // yours is the first one
  }, [posted, reelId, onCount]);

  return (
    <>
      <motion.div className="fixed inset-0 z-40 bg-black/50" onClick={onClose}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} />
      <motion.div role="dialog" aria-label="Comments"
        className="fixed inset-x-0 bottom-0 z-50 flex h-[68dvh] flex-col rounded-t-2xl bg-white text-neutral-900 shadow-2xl dark:bg-neutral-900 dark:text-neutral-100"
        initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 34, stiffness: 340 }}
        drag="y" dragListener={false} dragControls={drag} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 1 }}
        onDragEnd={(_, i) => { if (i.offset.y > 120 || i.velocity.y > 600) onClose(); }}>
        <header className="relative shrink-0 touch-none select-none px-4 pb-3 pt-2 text-center" onPointerDown={(e) => drag.start(e)}>
          <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-neutral-300 dark:bg-neutral-600" />
          <p className="text-sm font-semibold">{state ? `${state.count.toLocaleString("en-US")} comments` : "Comments"}</p>
          <button type="button" onClick={onClose} aria-label="Close comments"
            className="absolute right-2 top-1.5 grid size-9 place-items-center rounded-full text-xl text-neutral-500">×</button>
        </header>
        <ul ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
          {state ? state.items.map((c) => <Row key={c.id} c={c} />) : Array.from({ length: 6 }, (_, k) => <Placeholder key={k} />)}
        </ul>
        <form action={post} className="flex shrink-0 items-center gap-2 border-t border-neutral-200 px-3 dark:border-neutral-800 pt-2"
          style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 8px)" }}>
          <div className="grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold text-white" style={{ backgroundColor: "hsl(200 70% 45%)" }}>Y</div>
          <input name="text" autoComplete="off" enterKeyHint="send" maxLength={300} placeholder="Add a comment…"
            className="min-w-0 flex-1 rounded-full bg-neutral-100 px-4 py-2 text-base outline-none dark:bg-neutral-800" />
          <button type="submit" disabled={posting} className="px-2 text-sm font-semibold text-rose-500 disabled:opacity-40">Post</button>
        </form>
      </motion.div>
    </>
  );
}

function Row({ c }: { c: Comment }) {
  const [liked, setLiked] = useState(false);
  return (
    <li className="flex gap-3 py-3">
      <div className="grid size-9 shrink-0 place-items-center rounded-full text-sm font-bold text-white"
        style={{ backgroundColor: `hsl(${c.hue} 65% 50%)` }}>{c.author[0].toUpperCase()}</div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">{c.author}</p>
        <p className="text-[15px] leading-snug">{c.text}</p>
        <p className="mt-1 text-xs text-neutral-400">{ago(c.at)} · Reply</p>
      </div>
      <button type="button" onClick={() => setLiked((l) => !l)} aria-label={liked ? "Unlike comment" : "Like comment"}
        className="flex w-8 shrink-0 flex-col items-center pt-1 text-neutral-400">
        <svg viewBox="0 0 24 24" className={`size-5 ${liked ? "text-rose-500" : ""}`} fill={liked ? "currentColor" : "none"} stroke="currentColor" strokeWidth={liked ? 0 : 2} aria-hidden>
          <path d="M12 21.35 10.55 20C5.4 15.36 2 12.27 2 8.5 2 5.41 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.08C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.41 22 8.5c0 3.77-3.4 6.86-8.55 11.53L12 21.35z" />
        </svg>
        <span className="text-[11px]">{c.likes + (liked ? 1 : 0) || ""}</span>
      </button>
    </li>
  );
}

function Placeholder() {
  return (
    <li className="flex gap-3 py-3">
      <div className="size-9 shrink-0 rounded-full bg-neutral-200 dark:bg-neutral-800" />
      <div className="flex-1 space-y-2 pt-1"><div className="h-3 w-24 rounded bg-neutral-200" /><div className="h-3 w-3/4 rounded bg-neutral-100" /></div>
    </li>
  );
}

function ago(at: number) {
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

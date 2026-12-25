"use client";
import Link from "next/link";
import { useChat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const text = (m: UIMessage) => m.parts.flatMap((p) => (p.type === "text" && p.text ? [p.text] : [])).join("\n\n");
const words = (e: Error) => { try { return (JSON.parse(e.message) as { error?: string }).error || "Something went wrong."; } catch { return e.message || "Something went wrong."; } };
const PROMPTS = ["What is next-native?", "How do server components render natively?", "Write a haiku about phones"];

// The AI SDK's useChat (POST /api/chat): the reply streams in; the list follows its end unless the reader scrolled up;
// the composer sits at the bottom of a full-height column, so it rides the keyboard (interactive-widget=resizes-content).
export function Chat({ real }: { real: boolean }) {
  const { messages, sendMessage, status, stop, error } = useChat();
  const [input, setInput] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const busy = status === "submitted" || status === "streaming";

  useLayoutEffect(() => {
    const el = list.current!;
    const onScroll = () => (following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 40);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    const el = list.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [messages, status]);

  const send = (q: string) => {
    if (!q.trim() || busy) return;
    following.current = true;
    void sendMessage({ text: q.trim().slice(0, 1000) });
    setInput("");
  };

  return (
    <div className="flex h-dvh flex-col">
      <header className="shrink-0 border-b border-line px-4 pb-2.5" style={{ paddingTop: "calc(env(safe-area-inset-top) + 10px)" }}>
        <div className="flex items-center justify-between text-[15px]">
          <Link href="/" className="text-accent">‹ Showcase</Link>
          <Link href="/source/assistant" className="text-accent">View source</Link>
        </div>
        <p className="pt-2 text-[17px] font-semibold">AI assistant</p>
        <p className="text-[12px] text-muted">{real ? "Claude Haiku through the AI Gateway" : "Test model (no key on this server)"} · a few questions an hour per device</p>
      </header>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {messages.length === 0 && (
          <div className="flex flex-col gap-2 pt-6">
            <p className="pb-2 text-center text-[15px] text-muted">Ask something. The answer streams in as it is written.</p>
            {PROMPTS.map((p) => (
              <button key={p} type="button" onClick={() => send(p)} className="rounded-2xl bg-card px-4 py-3 text-left text-[15px]">{p}</button>
            ))}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`mb-2 flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <p className={`max-w-[82%] whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-[16px] leading-snug ${m.role === "user" ? "bg-accent text-white" : "bg-card"}`}>{text(m) || "…"}</p>
          </div>
        ))}
        {status === "submitted" && <p className="text-[14px] text-muted">Thinking…</p>}
        {error && <p role="alert" className="mt-2 rounded-xl bg-red-500/10 px-3 py-2 text-[14px] text-red-600 dark:text-red-400">{words(error)}</p>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="flex shrink-0 items-center gap-2 border-t border-line bg-background px-3 pt-2"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 8px)" }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Message" enterKeyHint="send" maxLength={1000} autoComplete="off"
          className="min-w-0 flex-1 rounded-full bg-card px-4 py-2.5 text-[16px] outline-none" />
        {busy
          ? <button type="button" onClick={() => stop()} className="rounded-full bg-chip px-4 py-2.5 text-[15px] font-semibold">Stop</button>
          : <button type="submit" disabled={!input.trim()} className="rounded-full bg-accent px-4 py-2.5 text-[15px] font-semibold text-white disabled:opacity-40">Send</button>}
      </form>
    </div>
  );
}

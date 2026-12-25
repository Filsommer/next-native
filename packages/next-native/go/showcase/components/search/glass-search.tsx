"use client";
import { useEffect, useRef } from "react";

// A search button that stretches into a search field, as in iOS 26's Music, Photos and App Store. Plain web code: a
// pill whose width animates with a CSS transition, and a close button tucked under it that slides out as it opens.
// `native-glass` makes both Liquid Glass on iOS 26; their parent groups them (`--native-glass-spacing`), so the two
// shapes are one while they overlap and pull apart like UIKit's own glass. Elsewhere they draw their CSS: a frosted,
// tinted pill (backdrop-blur), and the hidden close button fades (`not-glass:opacity-0`).
export function GlassSearch({ open, query, onOpenChange, onQueryChange }: {
  open: boolean;
  query: string;
  onOpenChange: (open: boolean) => void;
  onQueryChange: (query: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // tap outside closes when nothing was typed
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) && !query) onOpenChange(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, query, onOpenChange]);

  const close = () => {
    onQueryChange("");
    input.current?.blur();
    onOpenChange(false);
  };

  return (
    <div ref={root} className="flex w-full items-center justify-end [--native-glass-spacing:10px]">
      <div
        className={`relative z-10 flex h-11 items-center overflow-hidden rounded-full bg-white/70 shadow-sm backdrop-blur-xl transition-[width] duration-500 ease-[cubic-bezier(0.25,1.15,0.4,1)] native-glass glass:bg-transparent glass:shadow-none dark:bg-zinc-800/70 ${open ? "w-[calc(100%-56px)]" : "w-11"}`}
      >
        <button
          type="button"
          aria-label="Search"
          className="grid size-11 shrink-0 place-items-center"
          onClick={() => {
            onOpenChange(true);
            input.current?.focus({ preventScroll: true }); // in the tap itself: the keyboard comes up with the field
          }}
        >
          <SearchIcon />
        </button>
        <input
          ref={input}
          type="search"
          value={query}
          placeholder="Artists, albums and songs"
          aria-label="Search the library"
          tabIndex={open ? 0 : -1}
          enterKeyHint="search"
          className="h-full min-w-0 flex-1 bg-transparent pr-4 text-[17px] outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:appearance-none"
          onFocus={() => onOpenChange(true)}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && close()}
        />
      </div>
      <button
        type="button"
        aria-label="Close search"
        tabIndex={open ? 0 : -1}
        onClick={close}
        className={`grid size-11 shrink-0 place-items-center rounded-full bg-white/70 shadow-sm backdrop-blur-xl transition-[margin-left,opacity] duration-500 ease-[cubic-bezier(0.25,1.15,0.4,1)] native-glass glass:bg-transparent glass:shadow-none dark:bg-zinc-800/70 ${open ? "ml-3" : "pointer-events-none -ml-11 not-glass:opacity-0"}`}
      >
        <CloseIcon open={open} />
      </button>
    </div>
  );
}

function SearchIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
    </svg>
  );
}

function CloseIcon({ open }: { open: boolean }) {
  return (
    <svg className={`transition-opacity duration-300 ${open ? "opacity-100 delay-150" : "opacity-0"}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

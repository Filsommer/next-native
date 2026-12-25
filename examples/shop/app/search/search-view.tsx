"use client";

import { useDeferredValue, useRef, useState, useSyncExternalStore } from "react";
import { HistoryIcon, SearchIcon, XIcon } from "lucide-react";
import { ProductRow } from "@/components/product-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ProductSummary } from "@/lib/data";
import { pluralize } from "@/lib/format";
import { matches } from "@/lib/search";

const PAGE = 50;
const SUGGESTIONS = ["Headphones", "Sneakers", "Lamp", "Backpack", "Nimbus", "Watch"];

/**
 * Live search over every product, on the device: the list filters as you type (a deferred value keeps typing
 * responsive), showing 50 matches at a time. Recent searches are kept in localStorage.
 */
export function SearchView({ products }: { products: ProductSummary[] }) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(PAGE);
  const deferredQuery = useDeferredValue(query);
  const recent = useRecentSearches();
  const results = deferredQuery.trim() ? products.filter((p) => matches(p, deferredQuery)) : [];
  // Stale results dim only when they lag (React docs, useDeferredValue, "Indicating that the content is stale"): the
  // opacity transition waits 200 ms, so a deferred render that lands sooner never shows it, on the web and natively.
  // Dimming at once flickered the list on every keystroke.
  const stale = deferredQuery !== query ? "opacity-60 transition-opacity delay-200 duration-200 ease-linear" : undefined;

  function search(text: string) {
    setQuery(text);
    setShown(PAGE);
  }

  return (
    <>
      <form
        role="search"
        className="sticky top-0 z-30 bg-background/80 px-4 pt-[env(safe-area-inset-top)] pb-3 backdrop-blur-xl"
        onSubmit={(event) => {
          event.preventDefault();
          recent.add(query);
          input.current?.blur(); // the search key puts the keyboard away (the results are already live)
        }}
      >
        <div className="relative">
          <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={input}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-label="Search products"
            data-testid="search-input"
            placeholder="Products, brands, categories"
            value={query}
            onChange={(event) => search(event.target.value)}
            className="h-10 rounded-xl border-transparent bg-muted pl-9 text-base"
          />
          {query && (
            <button type="button" aria-label="Clear" onClick={() => search("")} className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-1 text-muted-foreground">
              <XIcon className="size-4" />
            </button>
          )}
        </div>
      </form>

      {!query.trim() ? (
        <div className="space-y-6 px-4 pt-2">
          {recent.list.length > 0 && (
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="font-semibold">Recent</h2>
                <Button variant="ghost" size="sm" onClick={recent.clear}>
                  Clear
                </Button>
              </div>
              <ul className="divide-y">
                {recent.list.map((text) => (
                  <li key={text}>
                    <button type="button" onClick={() => search(text)} className="flex w-full items-center gap-3 py-3 text-left">
                      <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section>
            <h2 className="mb-3 font-semibold">Try</h2>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((text) => (
                <Button key={text} variant="secondary" size="sm" className="rounded-full" onClick={() => search(text)}>
                  {text}
                </Button>
              ))}
            </div>
          </section>
        </div>
      ) : (
        <section aria-live="polite" className={stale}>
          <p className="px-4 pb-1 text-sm text-muted-foreground">{pluralize(results.length, "result")}</p>
          <ul className="divide-y px-4" onClick={() => recent.add(query)}>
            {results.slice(0, shown).map((product) => (
              <ProductRow key={product.id} product={product} />
            ))}
          </ul>
          {results.length > shown && (
            <div className="px-4 pt-3">
              <Button variant="outline" className="w-full rounded-full" onClick={() => setShown(shown + PAGE)}>
                Show more ({results.length - shown} left)
              </Button>
            </div>
          )}
          {results.length === 0 && <p data-testid="search-empty" className="px-4 py-16 text-center text-muted-foreground">No products match “{query}”.</p>}
        </section>
      )}
    </>
  );
}

const KEY = "recent-searches";
const listeners = new Set<() => void>();

function readRecent(): string {
  try {
    return localStorage.getItem(KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function writeRecent(list: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {}
  listeners.forEach((notify) => notify());
}

/** Up to 8 recent searches, newest first (localStorage; empty during server rendering). */
function useRecentSearches() {
  const json = useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    readRecent,
    () => "[]",
  );
  const list: string[] = JSON.parse(json);
  return {
    list,
    add(text: string) {
      const value = text.trim();
      if (value) writeRecent([value, ...list.filter((t) => t.toLowerCase() !== value.toLowerCase())].slice(0, 8));
    },
    clear: () => writeRecent([]),
  };
}

"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { fetchJSON, listUrl, type RecipeSummary } from "@/lib/api";
import { Header } from "@/components/header";
import { ErrorBox } from "@/components/error-box";

export default function RecipesPage() {
  const { data, error, isLoading, mutate } = useSWR<{ recipes: RecipeSummary[] }>(listUrl, fetchJSON);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const recipes = (data?.recipes ?? []).filter((r) => !q || r.name.toLowerCase().includes(q) || r.cuisine.toLowerCase().includes(q));

  return (
    <main className="mx-auto max-w-2xl pb-[env(safe-area-inset-bottom)]">
      <Header title="Recipes" trailing={<Link href="/about" className="text-sm font-medium text-accent">About</Link>} />
      <div className="px-4 pb-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search recipes or cuisines"
          className="w-full rounded-xl border border-line bg-card px-4 py-2.5 text-base outline-none focus:border-accent"
        />
      </div>
      {error ? (
        <ErrorBox error={error} retry={() => mutate()} />
      ) : isLoading ? (
        <ul className="divide-y divide-line" aria-busy="true">
          {Array.from({ length: 8 }, (_, i) => (
            <li key={i} className="flex items-center gap-3 px-4 py-3">
              <div className="size-16 shrink-0 rounded-xl bg-card" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-2/3 rounded bg-card" />
                <div className="h-3 w-1/3 rounded bg-card" />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-line" data-testid="recipe-list">
          {recipes.map((r) => (
            <li key={r.id}>
              <Link href={`/recipes/${r.id}`} className="flex items-center gap-3 px-4 py-3 active:bg-card">
                {/* eslint-disable-next-line @next/next/no-img-element -- a remote image; next/image needs a server or a loader in an export */}
                <img src={r.image} alt="" width={64} height={64} className="size-16 shrink-0 rounded-xl bg-card object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{r.name}</p>
                  <p className="text-sm text-muted">
                    {r.cuisine} · {r.prepTimeMinutes + r.cookTimeMinutes} min · ★ {r.rating.toFixed(1)}
                  </p>
                </div>
              </Link>
            </li>
          ))}
          {recipes.length === 0 && <li className="px-4 py-10 text-center text-muted">No recipe matches “{query}”.</li>}
        </ul>
      )}
    </main>
  );
}

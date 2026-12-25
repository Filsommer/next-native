"use client";

import useSWR from "swr";
import { fetchJSON, recipeUrl, type Recipe } from "@/lib/api";
import { Header } from "@/components/header";
import { ErrorBox } from "@/components/error-box";

export function RecipeDetail({ id }: { id: string }) {
  const { data: r, error, isLoading, mutate } = useSWR<Recipe>(recipeUrl(id), fetchJSON);

  return (
    <main className="mx-auto max-w-2xl pb-[calc(env(safe-area-inset-bottom)+2rem)]">
      <Header title={r?.name ?? "Recipe"} back />
      {error ? (
        <ErrorBox error={error} retry={() => mutate()} />
      ) : isLoading || !r ? (
        <div className="space-y-3 px-4" aria-busy="true">
          <div className="aspect-[4/3] w-full rounded-2xl bg-card" />
          <div className="h-5 w-1/2 rounded bg-card" />
          <div className="h-4 w-3/4 rounded bg-card" />
        </div>
      ) : (
        <article className="px-4" data-testid="recipe">
          {/* eslint-disable-next-line @next/next/no-img-element -- a remote image; next/image needs a server or a loader in an export */}
          <img src={r.image} alt={r.name} className="aspect-[4/3] w-full rounded-2xl bg-card object-cover" />
          <p className="mt-3 text-sm text-muted">
            {r.cuisine} · {r.difficulty} · ★ {r.rating.toFixed(1)} ({r.reviewCount})
          </p>
          <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
            {[
              ["Prep", `${r.prepTimeMinutes} min`],
              ["Cook", `${r.cookTimeMinutes} min`],
              ["Serves", String(r.servings)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-card py-2">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
          <h2 className="mt-6 text-lg font-semibold">Ingredients</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {r.ingredients.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <h2 className="mt-6 text-lg font-semibold">Steps</h2>
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            {r.instructions.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ol>
        </article>
      )}
    </main>
  );
}

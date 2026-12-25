"use client";
import { useState } from "react";
import { GlassSearch } from "./glass-search";

const ALBUMS = [
  ["Midnight Tides", "Sora Lane", "from-indigo-500 to-fuchsia-500"],
  ["Paper Planets", "The Wren", "from-amber-400 to-rose-500"],
  ["Coastline", "Maya Ortiz", "from-sky-400 to-emerald-400"],
  ["Neon Garden", "Kite Club", "from-lime-400 to-teal-500"],
  ["Slow Motion", "Ada Fern", "from-rose-400 to-violet-600"],
  ["Golden Hour", "Lumen", "from-yellow-300 to-orange-500"],
  ["Static Bloom", "Pale Echo", "from-pink-400 to-sky-500"],
  ["Northern", "Ivo Hart", "from-cyan-400 to-blue-700"],
  ["Velvet Room", "June Okafor", "from-purple-500 to-red-500"],
  ["Low Tide", "Sora Lane", "from-teal-300 to-indigo-600"],
  ["Ember", "The Wren", "from-orange-400 to-red-700"],
  ["Daydream", "Kite Club", "from-fuchsia-400 to-amber-300"],
] as const;

// The search's page: a sticky bar with the title and the glass search over a grid of albums the query filters.
export function Library() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = ALBUMS.filter(([title, artist]) => !q || `${title} ${artist}`.toLowerCase().includes(q));
  return (
    <>
      <div className="sticky top-0 z-10 px-4 py-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 8px)" }}>
        <div className="relative flex h-11 items-center">
          <h1 className={`absolute left-0 text-[28px] font-bold transition-opacity duration-300 ${open ? "opacity-0" : "opacity-100"}`}>Library</h1>
          <GlassSearch open={open} query={query} onOpenChange={setOpen} onQueryChange={setQuery} />
        </div>
      </div>
      <ul className="grid grid-cols-2 gap-4 px-4 pt-2">
        {shown.map(([title, artist, colors]) => (
          <li key={title}>
            <div className={`aspect-square rounded-xl bg-linear-to-br ${colors}`} />
            <p className="truncate pt-2 text-[15px] font-semibold">{title}</p>
            <p className="truncate text-[14px] text-muted">{artist}</p>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="px-4 pt-8 text-center text-muted">No results for “{query}”</p>}
    </>
  );
}

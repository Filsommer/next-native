"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

export function Header({ title, back, trailing }: { title: string; back?: boolean; trailing?: ReactNode }) {
  const router = useRouter();
  return (
    <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-background/95 px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-3">
      {back && (
        <button type="button" onClick={() => router.back()} className="text-accent" aria-label="Back">
          ‹ Back
        </button>
      )}
      <h1 className="min-w-0 flex-1 truncate text-xl font-bold">{title}</h1>
      {trailing}
    </header>
  );
}

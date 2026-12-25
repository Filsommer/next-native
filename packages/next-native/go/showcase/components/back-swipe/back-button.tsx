"use client";
import { useRouter } from "next/navigation";

// The tap-back: router.back(), the same pop as the back swipe.
export function BackButton({ from }: { from: number }) {
  const router = useRouter();
  return (
    <button type="button" aria-label={`Back from page ${from}`} onClick={() => router.back()} className="rounded-full bg-black/10 px-3 py-1.5 text-[15px] font-semibold dark:bg-white/15">
      ‹ Back
    </button>
  );
}

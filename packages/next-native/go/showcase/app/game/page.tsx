import type { Viewport } from "next";
import Link from "next/link";
import { StackGame } from "@/components/game/stack-game";

export const viewport: Viewport = { themeColor: "#101522" };
export const metadata = { title: "Stack" };

// A small three.js game: tap to drop the sliding slab on the tower. The build finds that three reaches the DOM
// (WebGL's canvas) and runs this component in a web island by itself: no directive.
export default function GamePage() {
  return (
    <main className="flex h-dvh flex-col bg-[#101522] text-white">
      <p className="flex justify-between px-4 pb-2 text-[15px]" style={{ paddingTop: "calc(env(safe-area-inset-top) + 12px)" }}>
        <Link href="/" className="text-white/80">‹ Showcase</Link>
        <span className="text-white/50">Stack · three.js</span>
        <Link href="/source/game" className="text-white/80">View source</Link>
      </p>
      <div className="relative min-h-0 flex-1">
        <StackGame />
      </div>
    </main>
  );
}

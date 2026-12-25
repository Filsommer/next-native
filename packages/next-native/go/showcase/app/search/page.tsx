import Link from "next/link";
import { Library } from "@/components/search/library";

export const metadata = { title: "Glass search" };

export default function SearchPage() {
  return (
    <main className="pb-16">
      <div className="flex items-center justify-between px-4 text-[15px]" style={{ paddingTop: "calc(env(safe-area-inset-top) + 12px)" }}>
        <Link href="/" className="text-accent">‹ Showcase</Link>
        <Link href="/source/search" className="text-accent">View source</Link>
      </div>
      <Library />
    </main>
  );
}

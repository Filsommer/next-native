import Link from "next/link";
import { ENTRIES } from "@/lib/entries";

// The showcase's home: the same entries Next Native Go lists in its Showcase tab (app/showcase.json/route.ts).
export default function Home() {
  return (
    <main className="mx-auto max-w-2xl pb-12">
      <header className="px-5 pb-4" style={{ paddingTop: "calc(env(safe-area-inset-top) + 20px)" }}>
        <h1 className="text-[34px] font-bold leading-tight">Showcase</h1>
        <p className="pt-1 text-[15px] text-muted">One plain Next.js App Router app. On a phone next-native draws it with native views.</p>
      </header>
      <ul className="mx-4 overflow-hidden rounded-2xl bg-card">
        {ENTRIES.map((e) => (
          <li key={e.id} className="border-b border-line last:border-b-0">
            <Link href={e.route} className="block px-4 py-3">
              <p className="text-[17px] font-semibold">{e.title}</p>
              <p className="pt-0.5 text-[14px] leading-snug text-muted">{e.summary}</p>
            </Link>
            <Link href={`/source/${e.id}`} className="block px-4 pb-3 text-[14px] text-accent">View source</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}

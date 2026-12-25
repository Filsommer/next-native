import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { CLIENT_SIZES, SERVER_SIZES } from "@/lib/rows";

const fmt = (n: number) => (n >= 1000 ? `${n / 1000}k` : String(n));

// Big lists: the same rows from a Server Component or from a client component, and the recommended way for long data.
export default function ListsPage() {
  return (
    <main className="pb-10">
      <PageHeader id="lists" title="Big lists">
        next-native draws long lists natively and only keeps the rows near the screen. What costs time is JavaScript:
        server-rendered rows need none, client-rendered rows are rendered by React on the phone first.
      </PageHeader>
      <Section title="Recommended">
        <Link href="/lists/infinite" className="block px-4 py-3">
          <p className="text-[17px] font-semibold">100,000 rows, 50 at a time</p>
          <p className="text-[14px] text-muted">Server-rendered pages, the next one from a Server Action as you scroll.</p>
        </Link>
      </Section>
      <Section title="Rendered by the server">
        <Sizes mode="server" sizes={SERVER_SIZES} />
        <p className="px-4 pb-3 text-[13px] text-muted">Server rows cost no JavaScript at any length; 100,000 rows are one-line rows.</p>
      </Section>
      <Section title="Rendered by a client component">
        <Sizes mode="client" sizes={CLIENT_SIZES} />
        <p className="px-4 pb-3 text-[13px] text-muted">
          React renders every row in JavaScript before the list shows: fine for a hundred rows, seconds for 10,000 on a
          mid-range phone. 100,000 is not offered: use the server or the infinite list.
        </p>
      </Section>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="px-8 pb-1.5 text-[13px] uppercase text-muted">{title}</h2>
      <div className="mx-4 overflow-hidden rounded-2xl bg-card">{children}</div>
    </section>
  );
}

function Sizes({ mode, sizes }: { mode: string; sizes: number[] }) {
  return (
    <div className="flex gap-2 p-3">
      {sizes.map((n) => (
        <Link key={n} href={`/lists/${mode}/${n}`} className="flex-1 rounded-xl bg-chip py-2.5 text-center text-[16px] font-semibold">{fmt(n)}</Link>
      ))}
    </div>
  );
}

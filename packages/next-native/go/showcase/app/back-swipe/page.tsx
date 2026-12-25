import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { CASES } from "@/lib/back-swipe";

export const metadata = { title: "Back swipe lab" };

// The lab's index: each row pushes a case's first page (a whole-screen push); inside, "Push page 2" pushes within the
// case's layouts. Blue = the layout (stays during the back swipe), amber / green = the page (slides).
export default function BackSwipeLab() {
  return (
    <main className="pb-12">
      <PageHeader id="back-swipe" title="Back swipe lab">
        Pushes and backs inside nested layouts. Open a case, push page 2, then go back by swiping from the left edge (let go
        early to cancel) or with ‹ Back. Blue parts belong to the layout and should stay; the page&apos;s colours should slide.
      </PageHeader>
      <ul className="mx-4 overflow-hidden rounded-2xl bg-card">
        {CASES.map((c) => (
          <li key={c.id} className="border-b border-line last:border-b-0">
            <Link href={c.route} className="block px-4 py-3">
              <p className="text-[17px] font-semibold">{c.n}. {c.title}</p>
              <p className="pt-0.5 text-[14px] leading-snug text-muted">Stays: {c.stays}</p>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}

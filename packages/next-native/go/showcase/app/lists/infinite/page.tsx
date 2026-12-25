import { PageHeader } from "@/components/page-header";
import { Infinite } from "@/components/lists/infinite";
import { ListRow } from "@/components/lists/rows";
import { INFINITE_MAX, PAGE, rows } from "@/lib/rows";

// The recommended path for long data: server-rendered rows, 50 at a time, as the list nears its end.
export default function InfinitePage() {
  return (
    <main className="pb-10">
      <PageHeader id="lists" title={`${INFINITE_MAX.toLocaleString("en-US")} rows, 50 at a time`}>
        The recommended path: the server renders each page, a Server Action brings the next one as you scroll.
      </PageHeader>
      <ul><Infinite first={rows(PAGE).map((r) => <ListRow key={r.id} row={r} />)} /></ul>
    </main>
  );
}

import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { ClientList } from "@/components/lists/client-list";
import { ListRow } from "@/components/lists/rows";
import { CLIENT_SIZES, RICH_MAX, rows, SERVER_SIZES } from "@/lib/rows";

// (a) server: the rows are Server Components (no JavaScript draws them). (b) client: the same data passed to a
// "use client" list that maps it.
export default async function ListPage({ params }: PageProps<"/lists/[mode]/[n]">) {
  const { mode, n: raw } = await params;
  const n = Number(raw);
  if (!(mode === "server" ? SERVER_SIZES : mode === "client" ? CLIENT_SIZES : []).includes(n)) notFound();
  const data = rows(n);
  const plain = n > RICH_MAX;
  return (
    <main className="pb-10">
      <PageHeader id="lists" title={`${n.toLocaleString("en-US")} rows`}>
        {mode === "server" ? "Rendered by a Server Component." : "Rendered by a client component."}
      </PageHeader>
      {mode === "client" ? <ClientList data={data} plain={plain} /> : <ul>{data.map((r) => <ListRow key={r.id} row={r} plain={plain} />)}</ul>}
    </main>
  );
}

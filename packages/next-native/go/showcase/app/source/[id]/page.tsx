import { readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { ENTRIES, entry } from "@/lib/entries";

export function generateStaticParams() {
  return ENTRIES.map((e) => ({ id: e.id }));
}

// An entry's files as they are in this app (a Server Component reads them: nothing of it ships to the client).
export default async function Source({ params }: PageProps<"/source/[id]">) {
  const e = entry((await params).id);
  if (!e) notFound();
  const files = await Promise.all(e.files.map(async (f) => ({ f, text: await readFile(path.join(process.cwd(), f), "utf8").catch(() => "(missing)") })));
  return (
    <main className="pb-12">
      <PageHeader id={e.id} title={`${e.title}: source`}>{e.files.length} files of this showcase app, unchanged.</PageHeader>
      {files.map(({ f, text }) => (
        <section key={f} className="mx-4 mb-4 overflow-hidden rounded-2xl bg-card">
          <h2 className="border-b border-line px-4 py-2 font-mono text-[13px] font-semibold">{f}</h2>
          <pre className="overflow-x-auto px-4 py-3 font-mono text-[11px] leading-[1.45]">{text}</pre>
        </section>
      ))}
    </main>
  );
}

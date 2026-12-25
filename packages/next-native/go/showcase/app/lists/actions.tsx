"use server";
import { ListRow } from "@/components/lists/rows";
import { INFINITE_MAX, PAGE, rows } from "@/lib/rows";

// The next page of the infinite list: server-rendered rows (JSX) from a Server Action.
export async function loadRows(offset: number) {
  const page = rows(Math.min(PAGE, INFINITE_MAX - offset), offset);
  const next = offset + page.length < INFINITE_MAX ? offset + page.length : null;
  return { rows: page.map((r) => <ListRow key={r.id} row={r} />), next };
}

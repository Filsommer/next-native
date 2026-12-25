import type { Metadata } from "next";
import { LargeTitle } from "@/components/page-header";
import { allProducts, summarize } from "@/lib/data";
import { SearchView } from "./search-view";

export const metadata: Metadata = { title: "Search" };

/** Static: all 5,000 products go to the client once (in the payload), and filtering is live on the device. */
export default function SearchPage() {
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <LargeTitle title="Search" />
      <SearchView products={allProducts().map(summarize)} />
    </main>
  );
}

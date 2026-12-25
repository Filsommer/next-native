import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { ProductRow } from "@/components/product-row";
import { ProductListSkeleton } from "@/components/skeletons";
import { CATEGORIES, categoryBrands, getCategory, PRODUCT_COUNT, priceRange, queryProducts } from "@/lib/data";
import { activeFilterCount, parseFilters } from "@/lib/filters";
import { pluralize } from "@/lib/format";
import { SORT_LABELS } from "@/lib/sorts";
import { FiltersSheet } from "./filters-sheet";

export function generateStaticParams() {
  return CATEGORIES.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: PageProps<"/category/[slug]">): Promise<Metadata> {
  return { title: getCategory((await params).slug)?.name };
}

/**
 * All products of a category (~420 rows), filtered and sorted by the URL's search params. The navigation bar is part
 * of the static shell; the list reads the search params, so it renders per request inside Suspense.
 */
export default async function CategoryPage({ params, searchParams }: PageProps<"/category/[slug]">) {
  const category = getCategory((await params).slug);
  if (!category) notFound();
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <PageHeader title={category.name} back={{ href: "/", label: "Home" }} />
      <Suspense fallback={<ProductListSkeleton />}>
        <CategoryProducts slug={category.slug} name={category.name} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function CategoryProducts({ slug, name, searchParams }: { slug: string; name: string; searchParams: PageProps<"/category/[slug]">["searchParams"] }) {
  const filters = parseFilters(await searchParams);
  const { items, total } = queryProducts({ ...filters, category: slug, limit: PRODUCT_COUNT });
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <p className="text-sm text-muted-foreground">
          {pluralize(total, "product")} · {SORT_LABELS[filters.sort]}
        </p>
        <FiltersSheet category={name} brands={categoryBrands(slug)} range={priceRange(slug)} filters={filters} />
      </div>
      {items.length > 0 ? (
        <ul className="divide-y px-4">
          {items.map((product) => (
            <ProductRow key={product.id} product={product} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-16 text-center text-muted-foreground">
          No products match {activeFilterCount(filters) === 1 ? "this filter" : "these filters"}.
        </p>
      )}
    </>
  );
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Stars } from "@/components/rating";
import { ReviewListSkeleton } from "@/components/skeletons";
import { getProduct, getReviews, type Product } from "@/lib/data";
import { formatDate, pluralize } from "@/lib/format";
import { isReviewSort } from "@/lib/sorts";
import { SortMenu } from "./sort-menu";

export { generateStaticParams } from "../static-params";

export async function generateMetadata({ params }: PageProps<"/product/[id]/reviews">): Promise<Metadata> {
  const product = getProduct(Number((await params).id));
  return { title: product ? `Reviews of ${product.title}` : "Not found" };
}

/** A product's 50 reviews. The summary is static; the list follows `?sort=` and renders per request. */
export default async function ReviewsPage({ params, searchParams }: PageProps<"/product/[id]/reviews">) {
  const product = getProduct(Number((await params).id));
  if (!product) notFound();
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <PageHeader title="Reviews" back={{ href: `/product/${product.id}`, label: product.title }} />
      <Summary product={product} />
      <Suspense fallback={<ReviewListSkeleton />}>
        <ReviewList productId={product.id} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

function Summary({ product }: { product: Product }) {
  const reviews = getReviews(product.id);
  return (
    <section className="flex items-center gap-6 px-4 py-5">
      <div className="text-center">
        <p className="text-5xl font-bold tabular-nums">{product.rating.toFixed(1)}</p>
        <Stars value={product.rating} className="mt-1" />
        <p className="mt-1 text-xs text-muted-foreground">{pluralize(reviews.length, "review")}</p>
      </div>
      <ul className="flex-1 space-y-1">
        {[5, 4, 3, 2, 1].map((stars) => {
          const count = reviews.filter((r) => r.rating === stars).length;
          return (
            <li key={stars} className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="w-2 tabular-nums">{stars}</span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                <span className="block h-full rounded-full bg-rating" style={{ width: `${(count / reviews.length) * 100}%` }} />
              </span>
              <span className="w-5 text-right tabular-nums">{count}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

async function ReviewList({ productId, searchParams }: { productId: number; searchParams: PageProps<"/product/[id]/reviews">["searchParams"] }) {
  const { sort: param } = await searchParams;
  const sort = isReviewSort(param) ? param : "helpful";
  const reviews = getReviews(productId, sort);
  return (
    <>
      <div className="flex items-center justify-between border-t px-4 py-3">
        <h2 className="font-semibold">{pluralize(reviews.length, "review")}</h2>
        <SortMenu sort={sort} />
      </div>
      <ul className="divide-y px-4">
        {reviews.map((review) => (
          <li key={review.id} data-testid="review" className="space-y-1 py-4">
            <div className="flex items-center justify-between">
              <Stars value={review.rating} />
              <span className="text-xs text-muted-foreground">{formatDate(review.date)}</span>
            </div>
            <p className="font-medium">{review.title}</p>
            <p className="text-sm leading-relaxed text-muted-foreground">{review.body}</p>
            <p className="text-xs text-muted-foreground">
              {review.author} · {review.helpful} found this helpful
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRightIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Rating, Stars } from "@/components/rating";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { getCategory, getProduct, getReviews, type Product } from "@/lib/data";
import { formatDate, formatPrice, imageSrc } from "@/lib/format";
import { AddToCart } from "./add-to-cart";

export { generateStaticParams } from "./static-params";

export async function generateMetadata({ params }: PageProps<"/product/[id]">): Promise<Metadata> {
  return { title: getProduct(Number((await params).id))?.title ?? "Not found" };
}

export default async function ProductPage({ params }: PageProps<"/product/[id]">) {
  const product = getProduct(Number((await params).id));
  if (!product) notFound();
  const category = getCategory(product.category)!;
  const topReviews = getReviews(product.id).slice(0, 2);
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <PageHeader title={product.brand} back={{ href: `/category/${category.slug}`, label: category.name }} />
      <Gallery product={product} />
      <div className="space-y-1 px-4 pt-4">
        <p className="text-sm font-medium text-muted-foreground">{product.brand}</p>
        <h2 className="text-2xl font-semibold tracking-tight">{product.title}</h2>
        <Rating value={product.rating} count={product.reviewCount} className="text-sm" />
        <p className="pt-1 text-2xl font-bold tabular-nums">{formatPrice(product.price)}</p>
      </div>
      <AddToCart productId={product.id} colors={product.colors} sizes={product.sizes} />
      <Accordion defaultValue={["about"]} className="mt-6 px-4">
        <AccordionItem value="about">
          <AccordionTrigger>About this item</AccordionTrigger>
          <AccordionContent className="leading-relaxed text-muted-foreground">{product.description}</AccordionContent>
        </AccordionItem>
        <AccordionItem value="shipping">
          <AccordionTrigger>Shipping &amp; returns</AccordionTrigger>
          <AccordionContent className="leading-relaxed text-muted-foreground">
            Free shipping on orders from $50. Ships within one business day; free returns within 30 days.
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <section className="mt-6 px-4">
        <Link href={`/product/${product.id}/reviews`} data-testid="reviews-link" className="flex items-center justify-between gap-3 rounded-2xl border px-4 py-3">
          <span>
            <span className="block font-semibold">Reviews ({product.reviewCount})</span>
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Stars value={product.rating} /> {product.rating.toFixed(1)} out of 5
            </span>
          </span>
          <ChevronRightIcon aria-hidden className="size-5 text-muted-foreground" />
        </Link>
        <ul className="divide-y">
          {topReviews.map((review) => (
            <li key={review.id} className="space-y-1 py-4">
              <div className="flex items-center justify-between">
                <Stars value={review.rating} />
                <span className="text-xs text-muted-foreground">{formatDate(review.date)}</span>
              </div>
              <p className="font-medium">{review.title}</p>
              <p className="text-sm text-muted-foreground">{review.body}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

/** Horizontal paging (CSS scroll snap), one full-width photo per page. */
function Gallery({ product }: { product: Product }) {
  return (
    <div className="flex snap-x snap-mandatory overflow-x-auto scrollbar-none" aria-label="Photos" data-testid="gallery">
      {product.images.map((image, i) => (
        <div key={i} className="relative w-full shrink-0 snap-center">
          <Image
            src={imageSrc(image)}
            alt={`${product.title}, photo ${i + 1} of ${product.images.length}`}
            width={600}
            height={600}
            sizes="(max-width: 672px) 100vw, 672px"
            preload={i === 0}
            className="aspect-square w-full bg-muted object-cover"
          />
          <span className="absolute right-3 bottom-3 rounded-full bg-background/70 px-2 py-0.5 text-xs font-medium tabular-nums backdrop-blur">
            {i + 1} / {product.images.length}
          </span>
        </div>
      ))}
    </div>
  );
}

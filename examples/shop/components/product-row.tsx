import Image from "next/image";
import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { quickAdd } from "@/app/actions";
import { buttonVariants } from "@/components/ui/button";
import { Rating } from "@/components/rating";
import type { ProductSummary } from "@/lib/data";
import { formatPrice, imageSrc } from "@/lib/format";

/**
 * A list row: 96×96 image, title, brand, rating, price and an add-to-cart button. A server component: the button is
 * a Server Action form (works before and without JavaScript), and a plain <button> with shadcn's buttonVariants,
 * because Base UI's Button is a client component and would make every row hydrate (an island per row natively).
 */
export function ProductRow({ product }: { product: ProductSummary }) {
  return (
    <li className="flex items-center gap-3 py-3">
      <Link href={`/product/${product.id}`} data-testid={`product-${product.id}`} className="flex min-w-0 flex-1 items-center gap-3">
        <Image
          src={imageSrc(product.image)}
          alt=""
          width={96}
          height={96}
          className="size-24 shrink-0 rounded-xl bg-muted object-cover"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{product.title}</p>
          <p className="truncate text-sm text-muted-foreground">{product.brand}</p>
          <Rating value={product.rating} count={product.reviewCount} className="mt-1" />
          <p className="mt-1 font-semibold tabular-nums">{formatPrice(product.price)}</p>
        </div>
      </Link>
      <form action={quickAdd.bind(null, product.id)}>
        <button
          type="submit"
          aria-label={`Add ${product.title} to cart`}
          className={buttonVariants({ variant: "secondary", size: "icon-lg", className: "rounded-full" })}
        >
          <PlusIcon />
        </button>
      </form>
    </li>
  );
}

/** A 160×160 card for horizontal carousels. */
export function ProductCard({ product }: { product: ProductSummary }) {
  return (
    <Link href={`/product/${product.id}`} className="w-40 shrink-0 snap-start">
      <Image
        src={imageSrc(product.image)}
        alt=""
        width={160}
        height={160}
        className="size-40 rounded-2xl bg-muted object-cover"
      />
      <p className="mt-2 truncate text-sm font-medium">{product.title}</p>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold tabular-nums">{formatPrice(product.price)}</span>
        <Rating value={product.rating} />
      </div>
    </Link>
  );
}

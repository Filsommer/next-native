import Image from "next/image";
import Link from "next/link";
import { SearchIcon } from "lucide-react";
import { CategoryIcon } from "@/components/category-icon";
import { LargeTitle } from "@/components/page-header";
import { ProductCard, ProductRow } from "@/components/product-row";
import { CATEGORIES, featuredProducts, PRODUCT_COUNT, popularProducts } from "@/lib/data";
import { imageSrc } from "@/lib/format";

/** Home: static, prerendered at build time (no request data). */
export default function Home() {
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <LargeTitle subtitle="Good to see you" title="Shop" />
      <Link
        href="/search"
        data-testid="home-search"
        className="mx-4 flex h-10 items-center gap-2 rounded-xl bg-muted px-3 text-sm text-muted-foreground"
      >
        <SearchIcon aria-hidden className="size-4" />
        Search {PRODUCT_COUNT.toLocaleString("en-US")} products
      </Link>

      <Section title="Featured">
        <div className="flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 scrollbar-none">
          {featuredProducts().map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      </Section>

      <Section title="Categories">
        <ul className="grid grid-cols-3 gap-3 px-4">
          {CATEGORIES.map((category) => (
            <li key={category.slug}>
              <Link href={`/category/${category.slug}`} data-testid={`category-${category.slug}`} className="group block">
                <div className="relative overflow-hidden rounded-2xl bg-muted">
                  <Image src={imageSrc(category.image)} alt="" width={160} height={160} className="aspect-square w-full object-cover" />
                  <span className="absolute top-2 left-2 flex size-7 items-center justify-center rounded-full bg-background/80 backdrop-blur">
                    <CategoryIcon name={category.icon} aria-hidden className="size-4" />
                  </span>
                </div>
                <p className="mt-1.5 text-center text-sm font-medium">{category.name}</p>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Popular">
        <ul className="divide-y px-4">
          {popularProducts().map((product) => (
            <ProductRow key={product.id} product={product} />
          ))}
        </ul>
      </Section>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-3 px-4 text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

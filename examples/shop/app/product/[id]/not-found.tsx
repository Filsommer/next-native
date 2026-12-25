import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function ProductNotFound() {
  return (
    <main className="mx-auto flex min-h-[70dvh] max-w-2xl flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-2xl font-semibold">Product not found</h1>
      <p className="text-muted-foreground">It may have been removed, or the link is wrong.</p>
      <Link href="/" className={buttonVariants({ variant: "outline", className: "rounded-full" })}>
        Back to the shop
      </Link>
    </main>
  );
}

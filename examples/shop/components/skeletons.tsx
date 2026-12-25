import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder rows shaped like ProductRow. */
export function ProductListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <ul aria-busy className="divide-y px-4">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-3 py-3">
          <Skeleton className="size-24 shrink-0 rounded-xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Placeholder of a pushed screen: navigation bar and rows. */
export function ScreenSkeleton({ rows }: { rows?: number }) {
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <div className="flex h-12 items-center justify-center border-b border-border/60 pt-[env(safe-area-inset-top)]">
        <Skeleton className="h-4 w-32" />
      </div>
      <ProductListSkeleton rows={rows} />
    </main>
  );
}

export function ReviewListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <ul aria-busy className="divide-y px-4">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="space-y-2 py-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </li>
      ))}
    </ul>
  );
}

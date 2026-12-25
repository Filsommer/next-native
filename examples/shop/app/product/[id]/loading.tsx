import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <main aria-busy className="mx-auto max-w-2xl pb-28">
      <div className="flex h-12 items-center justify-center border-b border-border/60 pt-[env(safe-area-inset-top)]">
        <Skeleton className="h-4 w-24" />
      </div>
      <Skeleton className="aspect-square w-full rounded-none" />
      <div className="space-y-3 px-4 pt-4">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-7 w-28" />
        <Skeleton className="mt-6 h-12 w-full rounded-full" />
      </div>
    </main>
  );
}

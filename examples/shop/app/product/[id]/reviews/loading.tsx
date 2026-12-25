import { ReviewListSkeleton } from "@/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <main aria-busy className="mx-auto max-w-2xl pb-28">
      <div className="flex h-12 items-center justify-center border-b border-border/60 pt-[env(safe-area-inset-top)]">
        <Skeleton className="h-4 w-20" />
      </div>
      <div className="flex items-center gap-6 px-4 py-5">
        <Skeleton className="h-20 w-20" />
        <Skeleton className="h-20 flex-1" />
      </div>
      <ReviewListSkeleton />
    </main>
  );
}

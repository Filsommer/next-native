import { StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** "★ 4.5 (50)": one star, for lists. */
export function Rating({ value, count, className }: { value: number; count?: number; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <StarIcon aria-hidden className="size-3.5 fill-rating text-rating" />
      <span className="font-medium text-foreground">{value.toFixed(1)}</span>
      {count !== undefined && <span>({count})</span>}
    </span>
  );
}

/** Five stars, filled up to `value` (whole stars). */
export function Stars({ value, className }: { value: number; className?: string }) {
  return (
    <span role="img" aria-label={`${value} out of 5 stars`} className={cn("inline-flex gap-0.5", className)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <StarIcon key={n} aria-hidden className={cn("size-3.5", n <= Math.round(value) ? "fill-rating text-rating" : "fill-muted text-muted")} />
      ))}
    </span>
  );
}

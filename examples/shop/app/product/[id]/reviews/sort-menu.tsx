"use client";

import { usePathname, useRouter } from "next/navigation";
import { ArrowUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { REVIEW_SORT_LABELS, REVIEW_SORTS, type ReviewSort } from "@/lib/sorts";

/** The reviews' sort order, kept in the URL (`?sort=newest`). */
export function SortMenu({ sort }: { sort: ReviewSort }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" className="rounded-full" />}>
        <ArrowUpDownIcon data-icon="inline-start" />
        {REVIEW_SORT_LABELS[sort]}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={sort}
            onValueChange={(next: ReviewSort) => router.replace(next === "helpful" ? pathname : `${pathname}?sort=${next}`, { scroll: false })}
          >
            {REVIEW_SORTS.map((value) => (
              <DropdownMenuRadioItem key={value} value={value}>
                {REVIEW_SORT_LABELS[value]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

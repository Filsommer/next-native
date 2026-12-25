"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SlidersHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { activeFilterCount, filtersQuery, type Filters } from "@/lib/filters";
import { formatPrice } from "@/lib/format";
import { SORT_LABELS, SORTS, type Sort } from "@/lib/sorts";

const sortItems = SORTS.map((value) => ({ value, label: SORT_LABELS[value] }));

/**
 * The category list's filters in a bottom sheet: brands, price range, sort. Edits stay in the sheet until "Show
 * results" puts them in the URL; the server renders the filtered list. Natively the Dialog-based sheet keeps the
 * `auto` presentation: a sheet with detents from its content height.
 */
export function FiltersSheet({ category, brands, range, filters }: { category: string; brands: string[]; range: [number, number]; filters: Filters }) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(filters);
  const active = activeFilterCount(filters);
  const price = [draft.min ?? range[0], draft.max ?? range[1]];

  function show(next: Filters) {
    setOpen(false);
    router.replace(`${pathname}${filtersQuery(next, range)}`, { scroll: false });
  }

  function toggleBrand(brand: string, checked: boolean) {
    setDraft({ ...draft, brands: checked ? [...draft.brands, brand] : draft.brands.filter((b) => b !== brand) });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(filters);
        setOpen(next);
      }}
    >
      <SheetTrigger render={<Button variant="outline" size="sm" className="rounded-full" data-testid="filters-button" />}>
        <SlidersHorizontalIcon data-icon="inline-start" />
        Filters
        {active > 0 && (
          <span className="ml-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[0.65rem] text-primary-foreground tabular-nums">
            {active}
          </span>
        )}
      </SheetTrigger>
      <SheetContent side="bottom" className="max-h-[85dvh] rounded-t-2xl pb-[env(safe-area-inset-bottom)]">
        <SheetHeader>
          <SheetTitle>Filters</SheetTitle>
          <SheetDescription>Narrow down {category}.</SheetDescription>
        </SheetHeader>
        <div className="space-y-6 overflow-y-auto px-4">
          <fieldset className="space-y-3">
            <legend className="mb-3 text-sm font-medium">Brand</legend>
            <div className="grid grid-cols-2 gap-3">
              {brands.map((brand) => (
                <Label key={brand} className="font-normal">
                  <Checkbox data-testid={`brand-${brand}`} checked={draft.brands.includes(brand)} onCheckedChange={(checked) => toggleBrand(brand, checked)} />
                  {brand}
                </Label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label>Price</Label>
              <span className="text-sm text-muted-foreground tabular-nums">
                {formatPrice(price[0])} – {formatPrice(price[1])}
              </span>
            </div>
            <Slider
              aria-label="Price range"
              min={range[0]}
              max={range[1]}
              step={1}
              minStepsBetweenValues={1}
              value={price}
              onValueChange={(value) => {
                const [min, max] = value as number[];
                setDraft({ ...draft, min, max });
              }}
            />
          </div>
          <div className="space-y-3">
            <Label>Sort by</Label>
            <Select items={sortItems} value={draft.sort} onValueChange={(sort) => setDraft({ ...draft, sort: sort as Sort })}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sortItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <SheetFooter className="flex-row">
          <Button variant="outline" size="lg" className="flex-1" onClick={() => show({ brands: [], sort: "featured" })}>
            Reset
          </Button>
          <Button size="lg" className="flex-1" data-testid="apply-filters" onClick={() => show(draft)}>
            Show results
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

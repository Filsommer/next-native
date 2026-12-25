"use client";

import { InfoIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";

/** An (i) next to Shipping. Natively `auto`: a sheet on iPhone, an anchored popover on iPad. */
export function ShippingInfo({ freeFrom }: { freeFrom: string }) {
  return (
    <Popover>
      <PopoverTrigger aria-label="About shipping" className="rounded-full text-muted-foreground hover:text-foreground">
        <InfoIcon aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent side="top" className="w-64">
        <PopoverHeader>
          <PopoverTitle>Shipping</PopoverTitle>
          <PopoverDescription>
            Free on orders from {freeFrom}, otherwise $4.99. Orders ship within one business day and arrive in 3–5 days.
          </PopoverDescription>
        </PopoverHeader>
      </PopoverContent>
    </Popover>
  );
}

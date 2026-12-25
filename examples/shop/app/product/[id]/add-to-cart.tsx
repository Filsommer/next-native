"use client";

import { useState, useTransition } from "react";
import { addToCart } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Color } from "@/lib/data";

/**
 * Color (toggle group of swatches), size (select) and Add to cart: a Server Action, then a toast.
 */
export function AddToCart({ productId, colors, sizes }: { productId: number; colors: Color[]; sizes: string[] }) {
  const [color, setColor] = useState(colors[0].name);
  const [size, setSize] = useState<string | null>(sizes[0] ?? null);
  const [pending, startTransition] = useTransition();

  function add() {
    startTransition(async () => {
      const result = await addToCart(productId, color, size);
      if (result.ok) {
        toast.add({ type: "success", title: "Added to cart", description: [result.title, color, size].filter(Boolean).join(" · ") });
      } else {
        toast.add({ type: "error", title: result.message });
      }
    });
  }

  return (
    <div className="space-y-5 px-4 pt-5">
      <div className="space-y-2">
        <Label>
          Color <span className="font-normal text-muted-foreground">{color}</span>
        </Label>
        <ToggleGroup
          value={[color]}
          onValueChange={([next]) => next && setColor(next)}
          aria-label="Color"
          spacing={2}
        >
          {colors.map((c) => (
            <ToggleGroupItem key={c.name} value={c.name} aria-label={c.name} variant="outline" className="size-10 rounded-full p-0 data-pressed:ring-2 data-pressed:ring-ring">
              <span className="size-7 rounded-full border border-black/10" style={{ backgroundColor: c.hex }} />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {sizes.length > 0 && (
        <div className="space-y-2">
          <Label>Size</Label>
          <Select value={size} onValueChange={(next) => setSize(next as string)}>
            <SelectTrigger className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sizes.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <Button size="lg" className="h-12 w-full rounded-full text-base" onClick={add} disabled={pending} data-testid="add-to-cart">
        {pending ? "Adding…" : "Add to cart"}
      </Button>
    </div>
  );
}

"use client";

import { useState, useTransition } from "react";
import { placeOrder } from "@/app/actions";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { formatPrice, pluralize } from "@/lib/format";
import { useCartSheet } from "./cart-sheet";

/**
 * Checkout with a confirmation dialog. `data-native-overlay="modal"`: natively a centered alert on iPhone too, as iOS confirms
 * (`auto` would present a Dialog as a sheet on compact widths).
 */
export function CheckoutButton({ count, total }: { count: number; total: number }) {
  const sheet = useCartSheet();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const order = await placeOrder();
      setOpen(false);
      sheet.close();
      toast.add({ type: "success", title: "Order placed", description: `${pluralize(order.count, "item")} · ${formatPrice(order.total)}` });
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button size="lg" className="h-11 w-full rounded-full" />}>Checkout</AlertDialogTrigger>
      <AlertDialogContent data-native-overlay="modal">
        <AlertDialogHeader>
          <AlertDialogTitle>Place your order?</AlertDialogTitle>
          <AlertDialogDescription>
            {pluralize(count, "item")} for {formatPrice(total)}. This is a demo shop: nothing is charged.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={confirm} disabled={pending}>
            {pending ? "Placing…" : "Place order"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

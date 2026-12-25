"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { ShoppingBagIcon } from "lucide-react";
import { TabBar } from "@next-native/core/tab-bar";
import { tabBadgeClass, tabClass } from "@/components/tab";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer";
import { pluralize } from "@/lib/format";

/** Medium and large detents: 60 % of the screen, then full height. */
const SNAP_POINTS = [0.6, 1];

const CartSheetContext = createContext({ close() {} });
/** For controls inside the sheet that finish with it (checkout). */
export const useCartSheet = () => useContext(CartSheetContext);

/**
 * The cart tab: a bottom sheet with detents (Base UI Drawer with snap points) over the current page. `children` is the
 * server-rendered cart. It closes when the page changes (a product link in it). Natively the drawer keeps the `auto`
 * presentation, a sheet with detents. Its trigger is a TabBar.Action: a tab bar item that never
 * becomes the current tab (the system tab bar's action item with `look="system"`).
 */
export function CartSheet({ count, children }: { count: number; children: ReactNode }) {
  const pathname = usePathname();
  // the page the sheet was opened on: navigating elsewhere closes it, without an effect
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  return (
    <Drawer open={open} onOpenChange={(next) => setOpenOn(next ? pathname : null)} snapPoints={SNAP_POINTS} showSwipeHandle>
      <DrawerTrigger
        data-testid="tab-cart"
        className={tabClass(open)}
        aria-label={`Cart, ${pluralize(count, "item")}`}
        render={<TabBar.Action icon={<ShoppingBagIcon aria-hidden />} symbol="bag" badge={count > 0 && <span className={tabBadgeClass}>{count}</span>} />}
      >
        Cart
      </DrawerTrigger>
      {/* the bottom padding follows the detent, so the totals stay on screen at 60 % */}
      <DrawerContent className="pb-[max(env(safe-area-inset-bottom),calc(var(--drawer-snap-point-offset,0px)+var(--drawer-swipe-movement-y,0px)))]">
        <DrawerHeader data-testid="cart-sheet">
          <DrawerTitle className="text-lg font-semibold">Cart</DrawerTitle>
          <DrawerDescription>{count > 0 ? pluralize(count, "item") : "Nothing here yet"}</DrawerDescription>
        </DrawerHeader>
        <CartSheetContext value={{ close: () => setOpenOn(null) }}>{children}</CartSheetContext>
      </DrawerContent>
    </Drawer>
  );
}

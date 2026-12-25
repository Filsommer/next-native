import Image from "next/image";
import Link from "next/link";
import { MinusIcon, PlusIcon, ShoppingBagIcon, Trash2Icon } from "lucide-react";
import { TabBar } from "@next-native/core/tab-bar";
import { changeQuantity } from "@/app/actions";
import { tabClass } from "@/components/tab";
import { buttonVariants } from "@/components/ui/button";
import { DrawerClose } from "@/components/ui/drawer";
import { formatPrice, imageSrc } from "@/lib/format";
import { FREE_SHIPPING_FROM, getCart, MAX_QUANTITY, type Cart, type CartItem } from "@/lib/store";
import { CartSheet } from "./cart-sheet";
import { CheckoutButton } from "./checkout-button";
import { ShippingInfo } from "./shipping-info";

/** The tab bar's cart: read per request (a dynamic hole in every page's static shell). */
export async function CartTab() {
  const cart = await getCart();
  return <CartSheet count={cart.count}>{cart.items.length > 0 ? <CartContents cart={cart} /> : <EmptyCart />}</CartSheet>;
}

/** Shown in the static shell until the cart arrives (its tab bar item, which does nothing yet). */
export function CartTabFallback() {
  return (
    <TabBar.Action icon={<ShoppingBagIcon />} symbol="bag" aria-hidden tabIndex={-1} className={tabClass(false)}>
      Cart
    </TabBar.Action>
  );
}

function CartContents({ cart }: { cart: Cart }) {
  return (
    <>
      <ul className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain px-4">
        {cart.items.map((item) => (
          <CartLine key={item.id} item={item} />
        ))}
      </ul>
      <div className="space-y-1.5 border-t px-4 pt-3 pb-4 text-sm">
        <Row label="Subtotal" value={formatPrice(cart.subtotal)} />
        <Row
          label={
            <span className="flex items-center gap-1">
              Shipping <ShippingInfo freeFrom={formatPrice(FREE_SHIPPING_FROM)} />
            </span>
          }
          value={cart.shipping === 0 ? "Free" : formatPrice(cart.shipping)}
        />
        <Row label="Total" value={formatPrice(cart.total)} strong />
        <CheckoutButton count={cart.count} total={cart.total} />
      </div>
    </>
  );
}

function Row({ label, value, strong }: { label: React.ReactNode; value: string; strong?: boolean }) {
  return (
    <div className={strong ? "flex justify-between pb-2 text-base font-semibold" : "flex justify-between text-muted-foreground"}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

/** Quantity steppers are Server Action forms: they work before JavaScript loads, and natively without it. */
function CartLine({ item }: { item: CartItem }) {
  const { product, quantity } = item;
  const step = buttonVariants({ variant: "ghost", size: "icon-sm", className: "rounded-full" });
  return (
    <li className="flex gap-3 py-3">
      <Image src={imageSrc(product.image)} alt="" width={64} height={64} className="size-16 shrink-0 rounded-lg bg-muted object-cover" />
      <div className="min-w-0 flex-1">
        <Link href={`/product/${product.id}`} className="line-clamp-1 font-medium">
          {product.title}
        </Link>
        <p className="text-xs text-muted-foreground">{[product.brand, item.color, item.size].filter(Boolean).join(" · ")}</p>
        <div className="mt-2 flex items-center justify-between">
          <div className="flex items-center rounded-full border">
            <form action={changeQuantity.bind(null, item.id, quantity - 1)}>
              <button type="submit" className={step} aria-label={quantity === 1 ? `Remove ${product.title}` : `One less ${product.title}`}>
                {quantity === 1 ? <Trash2Icon /> : <MinusIcon />}
              </button>
            </form>
            <span className="w-6 text-center text-sm tabular-nums" aria-label="Quantity">
              {quantity}
            </span>
            <form action={changeQuantity.bind(null, item.id, quantity + 1)}>
              <button type="submit" className={step} disabled={quantity >= MAX_QUANTITY} aria-label={`One more ${product.title}`}>
                <PlusIcon />
              </button>
            </form>
          </div>
          <span className="font-semibold tabular-nums">{formatPrice(item.lineTotal)}</span>
        </div>
      </div>
    </li>
  );
}

function EmptyCart() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center">
      <ShoppingBagIcon aria-hidden className="size-10 text-muted-foreground" />
      <p className="text-muted-foreground">Your cart is empty.</p>
      <DrawerClose className={buttonVariants({ variant: "outline" })}>Continue shopping</DrawerClose>
    </div>
  );
}

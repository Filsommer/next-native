"use server";

import { refresh } from "next/cache";
import { getProduct } from "@/lib/data";
import * as store from "@/lib/store";

// Every action that changes the cart calls refresh(): the client router re-renders the current page, so the tab bar's
// count and the cart sheet (root layout, read per request) show the new cart. Prerendered pages stay cached.

/** `<form action={quickAdd.bind(null, id)}>` in product lists: the product's first color and size. */
export async function quickAdd(productId: number) {
  await store.addToCart(productId);
  refresh();
}

/** The product page's Add to cart. */
export async function addToCart(productId: number, color: string | null, size: string | null) {
  try {
    const cart = await store.addToCart(productId, { color, size });
    refresh();
    return { ok: true as const, title: getProduct(productId)!.title, count: cart.count };
  } catch (error) {
    if (error instanceof store.StoreError) return { ok: false as const, message: error.message };
    throw error;
  }
}

/** Cart steppers: `<form action={changeQuantity.bind(null, line.id, line.quantity + 1)}>`; 0 removes the line. */
export async function changeQuantity(lineId: string, quantity: number) {
  await store.setQuantity(lineId, quantity);
  refresh();
}

export async function placeOrder() {
  const order = await store.checkout();
  refresh();
  return { count: order.count, total: order.total };
}

export type AccountFormState = {
  account?: store.Account;
  errors?: Partial<Record<keyof store.Account, string>>;
  savedAt?: number;
};

/** For `useActionState` on the account form. */
export async function saveAccount(_previous: AccountFormState, formData: FormData): Promise<AccountFormState> {
  const { account, errors } = store.parseAccount(Object.fromEntries(formData));
  if (errors) return { account, errors };
  await store.saveAccount(account);
  return { account, savedAt: Date.now() };
}

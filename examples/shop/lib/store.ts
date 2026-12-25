import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { connection } from "next/server";
import { getProduct, summarize, type ProductSummary } from "./data";

/**
 * The shop's mutable state, one shopper (a demo): the cart and the account, in `.data/shop.json`. The Next pages, the
 * Server Actions and the JSON API (app/api, for the Expo twin) all go through these functions. Where the filesystem is
 * read-only (Cloudflare Workers, serverless functions) the state stays in the server instance's memory (a database there).
 */

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export type Account = { name: string; email: string; newsletter: boolean; theme: Theme };
export type CartLine = { id: string; productId: number; color: string | null; size: string | null; quantity: number };
export type CartItem = CartLine & { product: ProductSummary; lineTotal: number };
export type Cart = { items: CartItem[]; count: number; subtotal: number; shipping: number; total: number };

type State = { cart: CartLine[]; account: Account };

export const MAX_QUANTITY = 10;
export const FREE_SHIPPING_FROM = 50;
const SHIPPING = 4.99;

const FILE = path.join(process.cwd(), ".data", "shop.json");
const initial: State = {
  cart: [],
  account: { name: "Alex Rivera", email: "alex@example.com", newsletter: true, theme: "system" },
};

let memory: State | null = null; // set once a write failed: the filesystem is read-only

async function read(): Promise<State> {
  if (memory) return structuredClone(memory);
  const state = structuredClone(initial);
  try {
    return { ...state, ...JSON.parse(await fs.readFile(FILE, "utf8")) };
  } catch {
    return state;
  }
}

// Writes run one after another, so concurrent actions in this process never lose an update.
let queue: Promise<unknown> = Promise.resolve();
function update<T>(change: (state: State) => T): Promise<T> {
  const run = queue.then(async () => {
    const state = await read();
    const result = change(state);
    try {
      await fs.mkdir(path.dirname(FILE), { recursive: true });
      await fs.writeFile(FILE, JSON.stringify(state, null, 2));
    } catch {
      memory = state;
    }
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

const round = (n: number) => Math.round(n * 100) / 100;

function toCart(lines: CartLine[]): Cart {
  const items = lines.flatMap((line) => {
    const product = getProduct(line.productId);
    return product ? [{ ...line, product: summarize(product), lineTotal: round(product.price * line.quantity) }] : [];
  });
  const subtotal = round(items.reduce((sum, i) => sum + i.lineTotal, 0));
  const shipping = subtotal === 0 || subtotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING;
  return {
    items,
    count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    shipping,
    total: round(subtotal + shipping),
  };
}

/** Per request (the cart changes at runtime). */
export async function getCart(): Promise<Cart> {
  await connection();
  return toCart((await read()).cart);
}

export async function getAccount(): Promise<Account> {
  await connection();
  return (await read()).account;
}

export class StoreError extends Error {}

/** Adds one (or `quantity`) of a product in a color and size; the same variant again raises its quantity. */
export async function addToCart(productId: number, options: { color?: string | null; size?: string | null; quantity?: number } = {}) {
  const product = getProduct(productId);
  if (!product) throw new StoreError(`No product ${productId}`);
  const color = options.color ?? product.colors[0]?.name ?? null;
  const size = options.size ?? product.sizes[0] ?? null;
  if (color && !product.colors.some((c) => c.name === color)) throw new StoreError(`${product.title} does not come in ${color}`);
  if (size && !product.sizes.includes(size)) throw new StoreError(`${product.title} does not come in size ${size}`);
  const id = [productId, color, size].filter(Boolean).join("-");
  return update(({ cart }) => {
    const line = cart.find((l) => l.id === id);
    const quantity = Math.max(1, options.quantity ?? 1);
    if (line) line.quantity = Math.min(MAX_QUANTITY, line.quantity + quantity);
    else cart.unshift({ id, productId, color, size, quantity: Math.min(MAX_QUANTITY, quantity) });
    return toCart(cart);
  });
}

/** 0 removes the line. */
export async function setQuantity(lineId: string, quantity: number) {
  if (!Number.isFinite(quantity)) throw new StoreError(`Invalid quantity ${quantity}`);
  return update((state) => {
    const q = Math.min(MAX_QUANTITY, Math.max(0, Math.floor(quantity)));
    state.cart = state.cart.flatMap((l) => (l.id !== lineId ? [l] : q > 0 ? [{ ...l, quantity: q }] : []));
    return toCart(state.cart);
  });
}

/** Places the order: empties the cart and returns what was ordered. */
export function checkout() {
  return update((state) => {
    const order = toCart(state.cart);
    state.cart = [];
    return order;
  });
}

export function saveAccount(account: Account) {
  return update((state) => {
    state.account = account;
    return account;
  });
}

/** Validates account fields from a form or JSON body; returns errors by field. */
export function parseAccount(input: { name?: unknown; email?: unknown; newsletter?: unknown; theme?: unknown }) {
  const account: Account = {
    name: String(input.name ?? "").trim(),
    email: String(input.email ?? "").trim(),
    newsletter: input.newsletter === true || input.newsletter === "on" || input.newsletter === "true",
    theme: THEMES.includes(input.theme as Theme) ? (input.theme as Theme) : "system",
  };
  const errors: Partial<Record<keyof Account, string>> = {};
  if (!account.name) errors.name = "Enter your name.";
  else if (account.name.length > 60) errors.name = "Keep your name under 60 characters.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)) errors.email = "Enter a valid email address.";
  return { account, errors: Object.keys(errors).length ? errors : undefined };
}

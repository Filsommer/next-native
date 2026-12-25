import { addToCart, checkout, getCart, setQuantity, StoreError } from "@/lib/store";

/** The same cart the pages and Server Actions use (lib/store.ts). Every method answers with the Cart. */

/** GET /api/cart */
export async function GET() {
  return Response.json(await getCart());
}

/** POST /api/cart `{productId, color?, size?, quantity?}`: adds a product. */
export async function POST(request: Request) {
  return respond(async () => {
    const { productId, color, size, quantity } = await request.json();
    return addToCart(Number(productId), { color, size, quantity: quantity === undefined ? undefined : Number(quantity) });
  });
}

/** PATCH /api/cart `{lineId, quantity}`: sets a line's quantity (0 removes it). */
export async function PATCH(request: Request) {
  return respond(async () => {
    const { lineId, quantity } = await request.json();
    return setQuantity(String(lineId), Number(quantity));
  });
}

/** DELETE /api/cart: checkout, empties the cart and answers with the order that was placed. */
export async function DELETE() {
  return respond(checkout);
}

async function respond(run: () => Promise<unknown>) {
  try {
    return Response.json(await run());
  } catch (error) {
    if (error instanceof StoreError || error instanceof SyntaxError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}

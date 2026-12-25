import type { NextRequest } from "next/server";
import { getCategory, getProduct } from "@/lib/data";

/** GET /api/products/:id → the Product, plus `categoryName`; 404 `{error}` for unknown ids. */
export async function GET(_request: NextRequest, ctx: RouteContext<"/api/products/[id]">) {
  const product = getProduct(Number((await ctx.params).id));
  if (!product) return Response.json({ error: "Product not found" }, { status: 404 });
  return Response.json({ ...product, categoryName: getCategory(product.category)?.name });
}

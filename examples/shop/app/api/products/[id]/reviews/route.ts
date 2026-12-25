import type { NextRequest } from "next/server";
import { getProduct, getReviews, type Page, type Review } from "@/lib/data";
import { isReviewSort } from "@/lib/sorts";

/** GET /api/products/:id/reviews?sort=&cursor=&limit= → `{items, total, nextCursor}`; `limit` defaults to all 50. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/products/[id]/reviews">) {
  const id = Number((await ctx.params).id);
  if (!getProduct(id)) return Response.json({ error: "Product not found" }, { status: 404 });
  const params = request.nextUrl.searchParams;
  const sort = params.get("sort") ?? "helpful";
  if (!isReviewSort(sort)) return Response.json({ error: `Unknown sort "${sort}"` }, { status: 400 });
  const reviews = getReviews(id, sort);
  const offset = Math.max(0, Number(params.get("cursor")) || 0);
  const end = offset + Math.max(1, Number(params.get("limit")) || reviews.length);
  const page: Page<Review> = {
    items: reviews.slice(offset, end),
    total: reviews.length,
    nextCursor: end < reviews.length ? String(end) : null,
  };
  return Response.json(page);
}

import type { NextRequest } from "next/server";
import { PRODUCT_COUNT, queryProducts } from "@/lib/data";
import { isSort } from "@/lib/sorts";
import { parseFilters } from "@/lib/filters";

/**
 * GET /api/products?category=&q=&sort=&cursor=&limit=&brand=&min=&max= → `{items, total, nextCursor}` (ProductSummary
 * items). `brand` repeats (or is comma-separated); `limit` defaults to 50, up to all 5,000 (the search screen).
 */
export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const filters = parseFilters(params);
  const limit = Math.min(PRODUCT_COUNT, Math.max(1, Number(params.get("limit")) || 50));
  const sort = params.get("sort");
  if (sort && !isSort(sort)) return Response.json({ error: `Unknown sort "${sort}"` }, { status: 400 });
  return Response.json(
    queryProducts({
      ...filters,
      category: params.get("category") ?? undefined,
      q: params.get("q") ?? undefined,
      cursor: params.get("cursor"),
      limit,
    }),
  );
}

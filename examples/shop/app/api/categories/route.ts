import { allProducts, CATEGORIES } from "@/lib/data";

/** GET /api/categories → `{items: [{slug, name, icon, image, productCount}]}`. Static: prerendered at build time. */
export function GET() {
  const items = CATEGORIES.map((c) => ({ ...c, productCount: allProducts().filter((p) => p.category === c.slug).length }));
  return Response.json({ items });
}

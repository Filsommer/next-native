/**
 * Case-insensitive search over a product's title, brand and category (slugs read like the category names): every word
 * of the query must appear, so "boreal headphones" finds Boreal's headphones.
 */
export function matches(product: { title: string; brand: string; category: string }, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${product.title} ${product.brand} ${product.category}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

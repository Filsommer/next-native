// Sort orders of product lists and reviews: shared by server pages, client controls and the JSON API.

export const SORTS = ["featured", "price-asc", "price-desc", "rating"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABELS: Record<Sort, string> = {
  featured: "Featured",
  "price-asc": "Price: low to high",
  "price-desc": "Price: high to low",
  rating: "Top rated",
};

export const REVIEW_SORTS = ["helpful", "newest", "highest", "lowest"] as const;
export type ReviewSort = (typeof REVIEW_SORTS)[number];
export const REVIEW_SORT_LABELS: Record<ReviewSort, string> = {
  helpful: "Most helpful",
  newest: "Newest",
  highest: "Highest rated",
  lowest: "Lowest rated",
};

export function isSort(value: unknown): value is Sort {
  return SORTS.includes(value as Sort);
}

export function isReviewSort(value: unknown): value is ReviewSort {
  return REVIEW_SORTS.includes(value as ReviewSort);
}

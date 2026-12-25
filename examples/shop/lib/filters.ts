import { isSort, type Sort } from "./sorts";

/** Category list filters, kept in the URL: `?brand=Acme&brand=Ember&min=20&max=200&sort=price-asc`. */
export type Filters = { brands: string[]; min?: number; max?: number; sort: Sort };

type SearchParams = URLSearchParams | Record<string, string | string[] | undefined>;

export function parseFilters(input: SearchParams): Filters {
  const params = input instanceof URLSearchParams ? input : toURLSearchParams(input);
  const number = (key: string) => {
    const value = params.get(key);
    return value === null || value === "" || Number.isNaN(Number(value)) ? undefined : Number(value);
  };
  const sort = params.get("sort");
  return {
    brands: params.getAll("brand").flatMap((b) => b.split(",")).filter(Boolean),
    min: number("min"),
    max: number("max"),
    sort: isSort(sort) ? sort : "featured",
  };
}

/** The query string for `filters` ("" when nothing is filtered). Bounds equal to the category's range are dropped. */
export function filtersQuery({ brands, min, max, sort }: Filters, range?: [number, number]): string {
  const params = new URLSearchParams();
  for (const brand of brands) params.append("brand", brand);
  if (min !== undefined && min !== range?.[0]) params.set("min", String(min));
  if (max !== undefined && max !== range?.[1]) params.set("max", String(max));
  if (sort !== "featured") params.set("sort", sort);
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function activeFilterCount({ brands, min, max }: Filters): number {
  return brands.length + (min !== undefined || max !== undefined ? 1 : 0);
}

function toURLSearchParams(record: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, v);
  }
  return params;
}

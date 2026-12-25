// The data comes from a public API (dummyjson.com: no key, CORS open), fetched by the client: in the browser, in the iOS
// and Android apps alike. No Next server is involved.
export const API = "https://dummyjson.com";

export type Recipe = {
  id: number;
  name: string;
  image: string;
  cuisine: string;
  difficulty: string;
  rating: number;
  reviewCount: number;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  servings: number;
  caloriesPerServing: number;
  ingredients: string[];
  instructions: string[];
  tags: string[];
};

export type RecipeSummary = Pick<Recipe, "id" | "name" | "image" | "cuisine" | "rating" | "prepTimeMinutes" | "cookTimeMinutes">;

/** SWR's fetcher: JSON, or an error naming the status. */
export async function fetchJSON<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText || "error"} from ${new URL(url).host}`);
  return res.json() as Promise<T>;
}

export const listUrl = `${API}/recipes?limit=50&select=id,name,image,cuisine,rating,prepTimeMinutes,cookTimeMinutes`;
export const recipeUrl = (id: string | number) => `${API}/recipes/${id}`;

/** The detail pages a static build makes (the API has 50 recipes): every route must be known at build time. */
export const RECIPE_IDS = Array.from({ length: 50 }, (_, i) => String(i + 1));

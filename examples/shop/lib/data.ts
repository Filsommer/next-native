/**
 * The shop's catalogue: 12 categories, 24 brands, 5,000 products and 50 reviews per product. Everything is generated
 * from fixed seeds, so every server, build and twin app (the Expo version reads it through app/api) sees the same data.
 * Pure TypeScript, no I/O; the product list is built once per process (a few milliseconds).
 */

import { matches } from "./search";
import type { ReviewSort, Sort } from "./sorts";

export const PRODUCT_COUNT = 5000;
export const REVIEWS_PER_PRODUCT = 50;
/** Images in public/img (scripts/generate-images.mjs): 25 per category, `p-000.jpg` … `p-299.jpg`. */
export const IMAGE_COUNT = 300;
const IMAGES_PER_CATEGORY = IMAGE_COUNT / 12;

export type CategoryIcon =
  | "laptop" | "headphones" | "sofa" | "cooking-pot" | "shirt" | "footprints"
  | "sparkles" | "dumbbell" | "tent" | "puzzle" | "book-open" | "watch";

export type Category = { slug: string; name: string; icon: CategoryIcon; image: number };
export type Color = { name: string; hex: string };

export type Product = {
  id: number;
  title: string;
  brand: string;
  /** Category slug. */
  category: string;
  /** US dollars. */
  price: number;
  /** Mean of the product's review ratings, one decimal. */
  rating: number;
  reviewCount: number;
  /** Indices into public/img. */
  images: [number, number, number];
  description: string;
  colors: Color[];
  /** Empty when the product has no sizes. */
  sizes: string[];
};

/** What lists show: no description, colors or sizes. */
export type ProductSummary = Pick<Product, "id" | "title" | "brand" | "category" | "price" | "rating" | "reviewCount"> & {
  image: number;
};

export type Review = {
  id: string;
  productId: number;
  author: string;
  rating: number;
  title: string;
  body: string;
  /** ISO date (yyyy-mm-dd). */
  date: string;
  helpful: number;
};

// ---------------------------------------------------------------------------------------------------------------
// Source tables

type CategorySource = { slug: string; name: string; icon: CategoryIcon; nouns: string[]; price: [number, number]; sizes?: string[] };

const CATEGORY_SOURCES: CategorySource[] = [
  { slug: "electronics", name: "Electronics", icon: "laptop", price: [29, 899],
    nouns: ["Tablet", "Smartwatch", "E-Reader", "Action Camera", "Drone", "Power Bank", "Monitor", "Keyboard", "Mouse", "Webcam"] },
  { slug: "audio", name: "Audio", icon: "headphones", price: [19, 599],
    nouns: ["Headphones", "Earbuds", "Speaker", "Soundbar", "Turntable", "Microphone", "Amplifier", "Radio"] },
  { slug: "home", name: "Home", icon: "sofa", price: [12, 249],
    nouns: ["Lamp", "Throw Blanket", "Cushion", "Vase", "Wall Clock", "Rug", "Candle", "Mirror", "Planter"] },
  { slug: "kitchen", name: "Kitchen", icon: "cooking-pot", price: [9, 349],
    nouns: ["Chef's Knife", "Skillet", "Dutch Oven", "Kettle", "Coffee Grinder", "Blender", "Cutting Board", "French Press"] },
  { slug: "clothing", name: "Clothing", icon: "shirt", price: [15, 229], sizes: ["XS", "S", "M", "L", "XL"],
    nouns: ["T-Shirt", "Hoodie", "Jacket", "Sweater", "Oxford Shirt", "Chinos", "Jeans", "Parka"] },
  { slug: "shoes", name: "Shoes", icon: "footprints", price: [39, 249], sizes: ["39", "40", "41", "42", "43", "44", "45"],
    nouns: ["Sneakers", "Running Shoes", "Boots", "Loafers", "Sandals", "Trail Shoes", "High-Tops"] },
  { slug: "beauty", name: "Beauty", icon: "sparkles", price: [8, 89],
    nouns: ["Face Serum", "Moisturizer", "Cleanser", "Lip Balm", "Sunscreen", "Eye Cream", "Hair Oil", "Face Mask"] },
  { slug: "sports", name: "Sports", icon: "dumbbell", price: [9, 199],
    nouns: ["Yoga Mat", "Dumbbell Set", "Jump Rope", "Resistance Bands", "Water Bottle", "Gym Bag", "Foam Roller"] },
  { slug: "outdoors", name: "Outdoors", icon: "tent", price: [19, 449],
    nouns: ["Tent", "Sleeping Bag", "Backpack", "Headlamp", "Camp Stove", "Hammock", "Trekking Poles", "Cooler"] },
  { slug: "toys", name: "Toys", icon: "puzzle", price: [7, 129],
    nouns: ["Building Set", "Puzzle", "Plush Bear", "Race Car", "Board Game", "Kite", "Robot Kit", "Train Set"] },
  { slug: "books", name: "Books", icon: "book-open", price: [9, 59],
    nouns: ["Cookbook", "Novel", "Field Guide", "Sketchbook", "Journal", "Atlas", "Poetry Collection", "Photo Book"] },
  { slug: "accessories", name: "Accessories", icon: "watch", price: [12, 299],
    nouns: ["Wallet", "Sunglasses", "Watch", "Belt", "Tote Bag", "Scarf", "Cap", "Card Holder"] },
];

export const BRANDS = [
  "Acme", "Aurora", "Boreal", "Cobalt", "Driftwood", "Ember", "Fjord", "Granite", "Halcyon", "Indigo", "Juniper", "Kestrel",
  "Lumen", "Meridian", "Nimbus", "Orchid", "Pinecrest", "Quartz", "Riverstone", "Sable", "Tidewater", "Umbra", "Vantage", "Willow",
] as const;

export const COLORS: Color[] = [
  { name: "Black", hex: "#1f2937" },
  { name: "White", hex: "#f3f4f6" },
  { name: "Graphite", hex: "#6b7280" },
  { name: "Navy", hex: "#1e3a8a" },
  { name: "Sky", hex: "#38bdf8" },
  { name: "Forest", hex: "#166534" },
  { name: "Sage", hex: "#84a98c" },
  { name: "Sand", hex: "#d6c7a1" },
  { name: "Rust", hex: "#b45309" },
  { name: "Rose", hex: "#e11d48" },
];

const ADJECTIVES = [
  "Classic", "Essential", "Pro", "Ultra", "Compact", "Everyday", "Premium", "Lightweight",
  "Heritage", "Studio", "Urban", "Nordic", "Modern", "Vintage", "Smart", "Eco",
];
const SUFFIXES = ["", "", "", " 2", " Plus", " Max", " Mini", " Air", " Mk II", " S"];

const OPENERS = [
  "is built for everyday use and made to last for years",
  "is designed for people who care about the small details",
  "brings a clean, modern look to a classic everyday essential",
  "is our most popular take on a design customers keep coming back to",
  "combines a minimal silhouette with materials chosen for comfort",
];
const SENTENCES = [
  "Every part has been tested in real conditions, from the stitching to the final finish.",
  "Thoughtful touches make it easy to use straight out of the box, with nothing extra to set up.",
  "Our design team spent months refining the shape based on feedback from thousands of customers.",
  "It is backed by a two-year warranty, free shipping on orders over fifty dollars and easy returns.",
  "Responsibly sourced materials keep it light, durable and kind to the planet.",
  "It packs flat and travels well, so it goes wherever your day takes you.",
  "A quiet, understated finish means it fits right in with what you already own.",
];

const FIRST_NAMES = [
  "Ava", "Ben", "Chloe", "Diego", "Emma", "Farah", "Gabriel", "Hana", "Isaac", "Jade", "Kenji", "Lena",
  "Mateo", "Nina", "Omar", "Priya", "Quinn", "Rosa", "Sam", "Tara", "Uma", "Victor", "Wen", "Yusuf",
];
const REVIEW_TITLES: Record<number, string[]> = {
  5: ["Absolutely love it", "Best purchase this year", "Exceeded my expectations", "Perfect in every way"],
  4: ["Really good", "Great value", "Very happy with it", "Solid choice"],
  3: ["Decent, not perfect", "Does the job", "Okay for the price", "Mixed feelings"],
  2: ["Not what I hoped", "Disappointing", "Could be better", "Expected more"],
  1: ["Would not buy again", "Stopped working", "Very disappointed", "Not as described"],
};
const REVIEW_BODIES: Record<number, string[]> = {
  5: [
    "The quality is outstanding and it looks even better in person.",
    "I use it every day and it still feels brand new.",
    "Shipping was fast and the packaging was lovely.",
    "Worth every cent, I already ordered a second one as a gift.",
  ],
  4: [
    "Well made and comfortable, just a little pricier than I wanted.",
    "Does exactly what it promises with only minor quirks.",
    "The color is slightly different from the photos but I like it.",
    "Good build quality and the setup took two minutes.",
  ],
  3: [
    "It works, but the finish feels cheaper than I expected.",
    "Fine for occasional use, not sure about daily use.",
    "Average overall, the instructions could be clearer.",
    "Arrived a few days late but works as described.",
  ],
  2: [
    "The material started to wear after a couple of weeks.",
    "Sizing runs small and the return took a while.",
    "It feels flimsy compared to the previous version.",
    "Customer service was helpful but the product is mediocre.",
  ],
  1: [
    "Broke within the first week of normal use.",
    "Nothing like the photos and it smelled strange.",
    "I returned it the same day it arrived.",
    "Poor quality control, mine came with a scratch.",
  ],
};

// ---------------------------------------------------------------------------------------------------------------
// Generation

/** mulberry32: a tiny, fast, seedable PRNG. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const pick = <T>(rand: Rand, list: readonly T[]): T => list[Math.floor(rand() * list.length)];
const int = (rand: Rand, min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
/** The first `count` items of a Fisher-Yates shuffle (engine-independent, unlike sort with a random comparator). */
function sample<T>(rand: Rand, list: readonly T[], count: number): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

export const CATEGORIES: Category[] = CATEGORY_SOURCES.map(({ slug, name, icon }, i) => ({
  slug,
  name,
  icon,
  image: i * IMAGES_PER_CATEGORY,
}));

/** The six brands a category sells (each brand sells in three categories). */
export function brandsOf(categoryIndex: number): string[] {
  return Array.from({ length: 6 }, (_, j) => BRANDS[(categoryIndex * 2 + j) % BRANDS.length]);
}

/** Review ratings come first from their own stream: the product's rating is their mean. */
function reviewRatings(productId: number): number[] {
  const rand = random(productId * 7919 + 17);
  const quality = rand(); // how good the product is, 0…1
  return Array.from({ length: REVIEWS_PER_PRODUCT }, () =>
    Math.min(5, Math.max(1, Math.round(2.6 + quality * 2.2 + (rand() - 0.5) * 2.4))),
  );
}

function makeProduct(id: number): Product {
  const c = (id - 1) % CATEGORY_SOURCES.length;
  const source = CATEGORY_SOURCES[c];
  const rand = random(id * 2654435761);
  const title = `${pick(rand, ADJECTIVES)} ${pick(rand, source.nouns)}${pick(rand, SUFFIXES)}`;
  const brand = pick(rand, brandsOf(c));
  // log-uniform prices ending in .99
  const [lo, hi] = source.price;
  const price = Math.round(lo * Math.pow(hi / lo, rand())) - 0.01;
  const ratings = reviewRatings(id);
  const rating = Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10;
  const first = c * IMAGES_PER_CATEGORY;
  const start = (id * 7) % IMAGES_PER_CATEGORY;
  const images: Product["images"] = [0, 9, 18].map((k) => first + ((start + k) % IMAGES_PER_CATEGORY)) as Product["images"];
  const colorStart = int(rand, 0, COLORS.length - 1);
  const colors = Array.from({ length: int(rand, 2, 4) }, (_, k) => COLORS[(colorStart + k * 3) % COLORS.length]);
  const sentences = sample(rand, SENTENCES, 3);
  const description = `The ${title} from ${brand} ${pick(rand, OPENERS)}. ${sentences.join(" ")} Available in ${colors.length} colors.`;
  return {
    id,
    title,
    brand,
    category: source.slug,
    price,
    rating,
    reviewCount: REVIEWS_PER_PRODUCT,
    images,
    description,
    colors,
    sizes: source.sizes ?? [],
  };
}

let products: Product[] | undefined;
/** All products, by id (index = id - 1). */
export function allProducts(): Product[] {
  products ??= Array.from({ length: PRODUCT_COUNT }, (_, i) => makeProduct(i + 1));
  return products;
}

export function summarize({ id, title, brand, category, price, rating, reviewCount, images }: Product): ProductSummary {
  return { id, title, brand, category, price, rating, reviewCount, image: images[0] };
}

// ---------------------------------------------------------------------------------------------------------------
// Queries

export function getCategory(slug: string): Category | undefined {
  return CATEGORIES.find((c) => c.slug === slug);
}

export function categoryBrands(slug: string): string[] {
  const i = CATEGORIES.findIndex((c) => c.slug === slug);
  return i < 0 ? [] : brandsOf(i);
}

export function getProduct(id: number): Product | undefined {
  return Number.isInteger(id) && id >= 1 && id <= PRODUCT_COUNT ? allProducts()[id - 1] : undefined;
}

const byRating = (a: Product, b: Product) => b.rating - a.rating || a.id - b.id;

/** The best-rated product of each category. */
export function featuredProducts(): ProductSummary[] {
  return CATEGORIES.map((c) => allProducts().filter((p) => p.category === c.slug).sort(byRating)[0]).map(summarize);
}

/** The 100 best-rated products. */
export function popularProducts(limit = 100): ProductSummary[] {
  return [...allProducts()].sort(byRating).slice(0, limit).map(summarize);
}

export type ProductQuery = {
  category?: string;
  /** Case-insensitive text in the title, brand or category name. */
  q?: string;
  brands?: string[];
  min?: number;
  max?: number;
  sort?: Sort;
  /** Offset into the result, as returned in `nextCursor`. */
  cursor?: string | null;
  limit?: number;
};

export type Page<T> = { items: T[]; total: number; nextCursor: string | null };

export function queryProducts({ category, q, brands, min, max, sort = "featured", cursor, limit = 50 }: ProductQuery): Page<ProductSummary> {
  let list = allProducts().filter(
    (p) =>
      (!category || p.category === category) &&
      (!brands?.length || brands.includes(p.brand)) &&
      (min === undefined || p.price >= min) &&
      (max === undefined || p.price <= max) &&
      (!q || matches(p, q)),
  );
  if (sort === "price-asc") list = list.sort((a, b) => a.price - b.price || a.id - b.id);
  else if (sort === "price-desc") list = list.sort((a, b) => b.price - a.price || a.id - b.id);
  else if (sort === "rating") list = list.sort(byRating);
  const offset = Math.max(0, Number(cursor) || 0);
  const end = offset + Math.max(1, limit);
  return { items: list.slice(offset, end).map(summarize), total: list.length, nextCursor: end < list.length ? String(end) : null };
}

/** Price range of a category, whole dollars. */
export function priceRange(category: string): [number, number] {
  const prices = allProducts().filter((p) => p.category === category).map((p) => p.price);
  return [Math.floor(Math.min(...prices)), Math.ceil(Math.max(...prices))];
}

/** The product's 50 reviews, generated on demand. */
export function getReviews(productId: number, sort: ReviewSort = "helpful"): Review[] {
  const ratings = reviewRatings(productId);
  const day = 24 * 60 * 60 * 1000;
  const newest = Date.UTC(2026, 8, 30);
  const reviews = ratings.map((rating, i): Review => {
    const rand = random(productId * 104729 + i * 31 + 7);
    const author = `${pick(rand, FIRST_NAMES)} ${String.fromCharCode(65 + int(rand, 0, 25))}.`;
    const body = sample(rand, REVIEW_BODIES[rating], int(rand, 1, 3)).join(" ");
    return {
      id: `${productId}-${i + 1}`,
      productId,
      author,
      rating,
      title: pick(rand, REVIEW_TITLES[rating]),
      body,
      date: new Date(newest - (i * 5 + int(rand, 0, 4)) * day).toISOString().slice(0, 10),
      helpful: int(rand, 0, 120),
    };
  });
  const order: Record<ReviewSort, (a: Review, b: Review) => number> = {
    helpful: (a, b) => b.helpful - a.helpful || a.id.localeCompare(b.id),
    newest: (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
    highest: (a, b) => b.rating - a.rating || b.date.localeCompare(a.date),
    lowest: (a, b) => a.rating - b.rating || b.date.localeCompare(a.date),
  };
  return reviews.sort(order[sort]);
}

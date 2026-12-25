import { RECIPE_IDS } from "@/lib/api";
import { RecipeDetail } from "./recipe-detail";

// A static build (an export, or a store app without a server) makes every page at build time: a dynamic route lists
// its params here, and no other id exists (`dynamicParams = false`: a 404 instead of a request-time render).
export function generateStaticParams() {
  return RECIPE_IDS.map((id) => ({ id }));
}
export const dynamicParams = false;

export default async function RecipePage({ params }: PageProps<"/recipes/[id]">) {
  const { id } = await params;
  return <RecipeDetail id={id} />;
}

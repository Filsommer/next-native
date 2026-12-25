import { ENTRIES } from "@/lib/entries";

// What Next Native Go's Showcase tab lists (ios/Runtime/Dev/NNGo.swift, android … dev/NNGo.kt): one row per entry; a
// tap opens the showcase at `route`, "View source" at `source`.
export function GET() {
  return Response.json({
    v: 1,
    entries: ENTRIES.map(({ id, title, summary, route }) => ({ id, title, summary, route, source: `/source/${id}` })),
  });
}

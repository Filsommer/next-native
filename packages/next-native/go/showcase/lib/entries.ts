// The showcase's entries: the home page lists them, /showcase.json gives them to Next Native Go's Showcase tab (one row
// each: title, one sentence, the route it opens, its source page), /source/<id> shows the files named here.
export type Entry = { id: string; title: string; summary: string; route: string; files: string[] };

export const ENTRIES: Entry[] = [
  {
    id: "reels", title: "Reels", route: "/reels",
    summary: "A full-screen video feed: swipe between clips, double-tap to like, comments in a sheet posted by a Server Action.",
    files: ["app/reels/page.tsx", "app/reels/actions.ts", "components/reels/feed.tsx", "components/reels/comments.tsx", "lib/reels-data.ts", "lib/reels-comments.ts"],
  },
  {
    id: "assistant", title: "AI assistant", route: "/assistant",
    summary: "A streaming chat with the AI SDK's useChat; the key stays on the server and every device has a rate limit.",
    files: ["app/assistant/page.tsx", "components/assistant/chat.tsx", "app/api/chat/route.ts", "lib/model.ts", "lib/limits.ts"],
  },
  {
    id: "lists", title: "Big lists", route: "/lists",
    summary: "10 to 100,000 rows rendered by the server or by a client component, and the recommended way for long data.",
    files: ["app/lists/page.tsx", "app/lists/[mode]/[n]/page.tsx", "app/lists/infinite/page.tsx", "app/lists/actions.tsx", "components/lists/infinite.tsx", "components/lists/client-list.tsx", "components/lists/rows.tsx", "lib/rows.ts"],
  },
  {
    id: "reorder", title: "Drag to reorder", route: "/reorder",
    summary: "Hold and drag rows, cards and icons with Motion's Reorder: a vertical list, a horizontal strip and a grid.",
    files: ["app/reorder/page.tsx", "components/reorder/lists.tsx", "components/reorder/lift.tsx"],
  },
  {
    id: "game", title: "Stack (three.js)", route: "/game",
    summary: "A small three.js game: tap to drop each slab on the tower. WebGL runs in a web island the build finds by itself.",
    files: ["app/game/page.tsx", "components/game/stack-game.tsx"],
  },
  {
    id: "controls", title: "Native controls", route: "/controls",
    summary: "Plain HTML switches, selects, date, time and colour inputs, drawn as the phone's own controls.",
    files: ["app/controls/page.tsx", "components/controls/controls.tsx"],
  },
  {
    id: "charts", title: "Charts", route: "/charts",
    summary: "recharts in a client component and a Rosen Chart rendered by the server, both drawn natively.",
    files: ["app/charts/page.tsx", "components/charts/recharts-demo.tsx", "components/charts/rosen-line.tsx", "components/charts/client-tooltip.tsx"],
  },
  {
    id: "search", title: "Glass search", route: "/search",
    summary: "A search button that stretches into a search field: one CSS width transition, Liquid Glass on iOS 26.",
    files: ["app/search/page.tsx", "components/search/library.tsx", "components/search/glass-search.tsx"],
  },
  {
    id: "back-swipe", title: "Back swipe lab", route: "/back-swipe",
    summary: "Twelve nested-layout cases to push and go back by swipe or tap: what the layout draws stays, the page slides.",
    files: ["app/back-swipe/page.tsx", "lib/back-swipe.ts", "components/back-swipe/parts.tsx", "components/back-swipe/back-button.tsx", "app/back-swipe/header-footer/layout.tsx", "app/back-swipe/sidebar/layout.tsx", "app/back-swipe/nested/inner/layout.tsx", "app/back-swipe/swap/two/layout.tsx", "app/back-swipe/composer/2/page.tsx", "app/back-swipe/avatar/2/page.tsx"],
  },
];

export const entry = (id: string) => ENTRIES.find((e) => e.id === id);

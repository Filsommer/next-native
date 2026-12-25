// The Back swipe lab's cases (app/back-swipe): each one a small nested route. Its index pushes the case's first page;
// "Push page 2" pushes the second page inside the same layouts, so a back swipe (or "‹ Back") pops inside them.
// What the layouts draw (blue) should stay; what the page draws (amber, green) should slide.
export type Case = { n: number; id: string; title: string; route: string; stays: string; slides: string; how?: string };

export const CASES: Case[] = [
  { n: 1, id: "header", title: "Layout header", route: "/back-swipe/header", stays: "The blue header (the layout's, sticky).", slides: "Everything under it." },
  { n: 2, id: "footer", title: "Layout footer", route: "/back-swipe/footer", stays: "The blue tab bar at the bottom (the layout's, fixed).", slides: "Everything above it." },
  { n: 3, id: "header-footer", title: "Header + footer", route: "/back-swipe/header-footer", stays: "The blue header and the blue footer.", slides: "Only the band between them." },
  { n: 4, id: "banner", title: "Banner + header", route: "/back-swipe/banner", stays: "Both blue bands on top: the banner and the header under it.", slides: "Everything under the header." },
  { n: 5, id: "sidebar", title: "Left sidebar", route: "/back-swipe/sidebar", stays: "The narrow blue sidebar on the left.", slides: "Only the content beside it.", how: "iPhone: start the swipe at the content's left edge, just right of the side bar (the bar is outside the pages that go back, as UIKit's column beside a sidebar). Android: from the screen's edge, as everywhere." },
  { n: 6, id: "nested", title: "Nested layouts", route: "/back-swipe/nested/inner", stays: "The outer blue header and the inner purple tab strip.", slides: "Only the page under the tab strip." },
  { n: 7, id: "swap", title: "Tiny layout swap", route: "/back-swipe/swap/one", stays: "The blue header (the shared layout).", slides: "The purple sub-title row (each route's own layout: page 2's has a badge) and the page." },
  { n: 8, id: "composer", title: "Composer over the footer", route: "/back-swipe/composer", stays: "The blue header and the blue footer.", slides: "Page 2 with its own fixed composer, over the layout's footer." },
  { n: 9, id: "avatar", title: "Avatar over the header", route: "/back-swipe/avatar", stays: "The blue header.", slides: "Page 2 and its round avatar that overlaps the header." },
  { n: 10, id: "scroll", title: "Short and long pages", route: "/back-swipe/scroll", stays: "The blue header.", slides: "Page 1 (shorter than the screen) and page 2 (scrolls; scroll it before going back)." },
  { n: 11, id: "full", title: "Full-screen pages", route: "/back-swipe/full", stays: "Nothing: no shared layout.", slides: "The whole screen, as the system's own card." },
  { n: 12, id: "keyboard", title: "Keyboard up", route: "/back-swipe/keyboard", stays: "The blue header.", slides: "Page 2; tap its field first so the keyboard is up, then go back.", how: "Swipe above the keyboard. Android: the first back closes the keyboard (the system's rule), the next one goes back." },
];

export const lab = (id: string) => CASES.find((c) => c.id === id)!;

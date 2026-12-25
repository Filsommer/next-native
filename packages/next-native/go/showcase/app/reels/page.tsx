import type { Viewport } from "next";
import { Feed } from "@/components/reels/feed";
import { reels, PAGE } from "@/lib/reels-data";
import { loadReels } from "./actions";

export const viewport: Viewport = { viewportFit: "cover", themeColor: "#000000" };

// A TikTok / Reels style feed: one clip per screen, swipe up / down snaps (CSS scroll snap), the visible clip plays.
export default function ReelsPage() {
  return <Feed initial={reels(0)} next={PAGE} load={loadReels} />;
}

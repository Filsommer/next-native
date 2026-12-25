import type { Metadata, Viewport } from "next";
import { TabBar } from "@next-native/core/tab-bar";
import { House, Search, Bookmark, Bell, UserRound } from "lucide-react";
import "./style.css";

export const metadata: Metadata = {
  title: "Timeline",
  description: "An offline social feed built with Next Native."
};
export const viewport: Viewport = {
  themeColor: "#000000", colorScheme: "dark",
  viewportFit: "cover", interactiveWidget: "resizes-content"
};

const tabs = [
  ["/", "Home", House],
  ["/search", "Search", Search],
  ["/saved", "Bookmarks", Bookmark],
  ["/activity", "Activity", Bell],
  ["/profile", "Profile", UserRound],
] as const;

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <TabBar.Root className="dock" navigationStyle="app">
          {tabs.map(([href, title, Icon]) => (
            <TabBar.Tab key={href} href={href} aria-label={title} className="dock-link"
              icon={<Icon size={26} strokeWidth={2} aria-hidden />}>
              <span className="visually-hidden">{title}</span>
            </TabBar.Tab>
          ))}
        </TabBar.Root>
      </body>
    </html>
  );
}

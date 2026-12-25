import { TabBar } from "@next-native/core/tab-bar";
import { Clapperboard, Heart, House, Plus, Search, Send } from "lucide-react";
import Link from "next/link";
import { Avatar } from "../people";

const tabs = [
  ["/", "Home", House],
  ["/reels", "Clips", Clapperboard],
  ["/messages", "Messages", Send],
  ["/search", "Search", Search],
  ["/profile", "Profile", null],
] as const;

export default function TabsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="stage">{children}</div>
      <TabBar.Root className="dock" navigationStyle="app">
        <Link href="/" aria-label="Moments home" className="wordmark">
          Moments
        </Link>
        {tabs.map(([href, title, Icon]) => (
          <TabBar.Tab
            key={href}
            href={href}
            aria-label={title}
            symbol={Icon ? undefined : "person.crop.circle"}
            data-native-haptic="selection" className="tab"
            icon={Icon ? <Icon size={25} aria-hidden /> : <Avatar user={0} size={26} />}
          >
            <span className="navtext">{title}</span>
          </TabBar.Tab>
        ))}
        <Link href="/notifications" data-native-haptic="selection" className="wide tab">
          <Heart size={25} />
          Notifications
        </Link>
        <Link href="/create" data-native-haptic="selection" className="wide tab">
          <Plus size={27} />
          Create
        </Link>
      </TabBar.Root>
    </>
  );
}

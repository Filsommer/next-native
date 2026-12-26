import { Clapperboard, Heart, House, Plus, Search, Send } from "lucide-react";
import Link from "next/link";
import { Avatar } from "./people";

const links = [
  ["/", "Home", House],
  ["/reels", "Clips", Clapperboard],
  ["/messages", "Messages", Send],
  ["/search", "Search", Search],
  ["/profile", "Profile", null],
  ["/notifications", "Notifications", Heart],
  ["/create", "Create", Plus],
] as const;

// A chat opens full screen over the tab bar. Wide browser windows keep the sidebar beside it.
export function SideNav({ current }: { current: string }) {
  return (
    <nav className="dock side-nav" aria-label="Main">
      <Link href="/" aria-label="Moments home" className="wordmark">
        Moments
      </Link>
      {links.map(([href, title, Icon]) => (
        <Link key={href} href={href} className="tab" aria-current={href === current ? "page" : undefined}>
          {Icon ? <Icon size={25} aria-hidden /> : <Avatar user={0} size={26} />}
          {title}
        </Link>
      ))}
    </nav>
  );
}

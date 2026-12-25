import type { ReactNode } from "react";
import { HomeIcon, SearchIcon, UserIcon } from "lucide-react";
import { TabBar } from "@next-native/core/tab-bar";
import { tabLinkClass } from "@/components/tab";

/**
 * The tab bar: Home, Search, Cart (`cart`: a TabBar.Action, the cart sheet's trigger, rendered by the server with the
 * cart), Account. On the web it is a floating capsule of links (the current one has `aria-current="page"`).
 * `@next-native/core/tab-bar` gives it app tab mechanics in the native app (a back stack per tab), and `look="system"` makes
 * it the system tab bar there (Liquid Glass on iOS 26, as the Shop's Expo twin uses NativeTabs).
 */
export function ShopTabBar({ cart }: { cart: ReactNode }) {
  return (
    <TabBar.Root look="system" className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
      <div className="pointer-events-auto grid w-full max-w-sm grid-cols-4 gap-1 rounded-full border border-border/60 bg-background/70 p-1 shadow-lg shadow-black/5 backdrop-blur-xl">
        <TabBar.Tab href="/" match={["/category", "/product"]} icon={<HomeIcon aria-hidden />} symbol="house" data-testid="tab-home" className={tabLinkClass}>
          Home
        </TabBar.Tab>
        <TabBar.Tab href="/search" icon={<SearchIcon aria-hidden />} symbol="magnifyingglass" data-testid="tab-search" className={tabLinkClass}>
          Search
        </TabBar.Tab>
        {cart}
        <TabBar.Tab href="/account" icon={<UserIcon aria-hidden />} symbol="person" data-testid="tab-account" className={tabLinkClass}>
          Account
        </TabBar.Tab>
      </div>
    </TabBar.Root>
  );
}

// `@next-native/core/tab-bar` ( item 5): a headless tab bar primitive in Base UI's style.
//
//   import { TabBar } from "@next-native/core/tab-bar";
//
//   <TabBar.Root look="system" className="fixed inset-x-0 bottom-0 …">
//     <TabBar.Tab href="/" icon={<HomeIcon />} symbol="house" match={["/category", "/product"]}>Home</TabBar.Tab>
//     <TabBar.Tab href="/search" icon={<SearchIcon />} symbol="magnifyingglass">Search</TabBar.Tab>
//     <TabBar.Action icon={<ShoppingBagIcon />} symbol="bag" badge={3}>Cart</TabBar.Action>
//   </TabBar.Root>
//
// Web: a <nav> of links with aria-current on the current tab, styled by your classes. Native: your look with app tab
// mechanics (a back stack per tab), or the system tab bar with `look="system"`. The islands bundle resolves this
// entry to index.native.ts (package condition "next-native").
export * as TabBar from './parts';
export { currentTabIndex, tabMatches } from './match';
export type {
  TabBarActionProps,
  TabBarActionState,
  TabBarNavigationStyle,
  TabBarRootProps,
  TabBarRootState,
  TabBarTabProps,
  TabBarTabState,
} from './types';

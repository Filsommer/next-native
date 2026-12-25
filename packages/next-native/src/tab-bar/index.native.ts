// `@next-native/core/tab-bar` in the islands bundle (package condition "next-native"): the parts client components render.
// Parts that a server component renders never reach the islands: native renders them (NNTabBar.swift).
export * as TabBar from './parts.native';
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

// `@next-native/core/tab-bar` in the islands bundle: the parts as a client component renders them (a TabBar.Action in a
// cart sheet's trigger, a tab bar inside an app's own client component). They make the same markup the native
// renderer makes for parts a server component renders (ios/Runtime/Navigation/NNTabBar.swift), with the `data-nn-*`
// attributes native reads: the root `data-nn-primitive="tab-bar"`, tabs `data-nn-tab` (href), `data-nn-match`,
// `data-nn-symbol`, actions `data-nn-tab-action`. The current tab is the one the native router says (`tab` in the
// route state: the tab whose stack is shown), else the most specific one matching the pathname, as on the web.
import Link from 'next/link';
import { createContext, useContext, useSyncExternalStore } from 'react';
import { getRoute, RouteContext, subscribeRoute } from '../runtime/route.js';
import { isCurrentTab, matchAttribute, samePath, type TabTarget } from './match';
import { badgeNode, findTabs, renderPart, resolve } from './render';
import type { TabBarActionProps, TabBarRootProps, TabBarTabProps } from './types';

interface NativeRoute { pathname: string; tab?: string | null }

function useNativeRoute(): NativeRoute {
  const latest = useSyncExternalStore(subscribeRoute, getRoute) as NativeRoute;
  return (useContext(RouteContext) as NativeRoute | null) ?? latest;
}

/** The bar's tabs, in order (without the native router's `tab`, the most specific one is current). */
const TabsContext = createContext<readonly TabTarget[]>([]);

export function Root({ navigationStyle, look, minimize, className, style, render, children, ...rest }: TabBarRootProps) {
  const state = { navigationStyle: navigationStyle ?? 'app' };
  const props = {
    'aria-label': 'Tabs',
    ...rest,
    'data-nn-primitive': 'tab-bar',
    'data-nn-navigation-style': navigationStyle,
    'data-nn-tab-look': look,
    'data-nn-tab-minimize': minimize,
    className: resolve(className, state),
    style: resolve(style, state),
    children,
  };
  return <TabsContext value={findTabs(children, Tab)}>{renderPart('nav', props, render, state)}</TabsContext>;
}

export function Tab({ href, match, icon, symbol, badge, className, style, render, children, ...rest }: TabBarTabProps) {
  const route = useNativeRoute();
  const tabs = useContext(TabsContext);
  const active = route.tab != null ? samePath(route.tab, href) : isCurrentTab(route.pathname, { href, match }, tabs);
  const state = { active };
  const props = {
    ...rest,
    href,
    'aria-current': active ? ('page' as const) : undefined,
    'data-active': active ? '' : undefined,
    'data-nn-tab': href,
    'data-nn-match': matchAttribute(match),
    'data-nn-symbol': symbol,
    className: resolve(className, state),
    style: resolve(style, state),
    children: <>{icon}{children}{badgeNode(badge)}</>,
  };
  return renderPart(Link, props, render, state);
}

export function Action({ icon, symbol, badge, className, style, render, children, ...rest }: TabBarActionProps) {
  const state = {};
  const props = {
    type: 'button' as const,
    ...rest,
    'data-nn-tab-action': '',
    'data-nn-symbol': symbol,
    className: resolve(className, state),
    style: resolve(style, state),
    children: <>{icon}{children}{badgeNode(badge)}</>,
  };
  return renderPart('button', props, render, state);
}

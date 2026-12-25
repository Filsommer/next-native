'use client';
// `@next-native/core/tab-bar` on the web ( item 5): headless and unstyled, a `<nav>` of next/link links
// with `aria-current="page"` (and `data-active`) on the current tab, styled by the app's classes. No DOM-only
// dependencies: it works in a plain Next app.
//
// The native app renders these parts itself (ios/Runtime/Navigation/NNTabBar.swift; inside client components the
// islands get parts.native.tsx), with the tab mechanics of `navigationStyle` and, with `look="system"`, the system tab
// bar.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { isCurrentTab, type TabTarget } from './match';
import { badgeNode, findTabs, renderPart, resolve } from './render';
import type { TabBarActionProps, TabBarNavigationStyle, TabBarRootProps, TabBarTabProps } from './types';

interface Memory {
  navigationStyle: TabBarNavigationStyle;
  /** The bar's tabs, in order (the most specific one is current). */
  tabs: readonly TabTarget[];
  /** `"app"`: the last page seen in each tab (by href). */
  last: Record<string, string>;
  remember(href: string, url: string): void;
  /** Dev only: the hrefs of the tabs that are current now (more than one → a warning). */
  current: Set<string> | null;
}

const TabBarContext = createContext<Memory>({ navigationStyle: 'web', tabs: [], last: {}, remember() {}, current: null });

/** The tab bar: a `<nav aria-label="Tabs">` around the tabs and actions. */
export function Root({ navigationStyle = 'web', look: _look, minimize: _minimize, className, style, render, children, ...rest }: TabBarRootProps) {
  const [last, setLast] = useState<Record<string, string>>({});
  const remember = useCallback((href: string, url: string) => setLast((m) => (m[href] === url ? m : { ...m, [href]: url })), []);
  const [current] = useState(() => (process.env.NODE_ENV === 'production' ? null : new Set<string>()));
  const memory: Memory = useMemo(() => ({ navigationStyle, tabs: findTabs(children, Tab), last, remember, current }), [navigationStyle, children, last, remember, current]);
  const state = { navigationStyle };
  const props = { 'aria-label': 'Tabs', ...rest, className: resolve(className, state), style: resolve(style, state), children };
  return <TabBarContext value={memory}>{renderPart('nav', props, render, state)}</TabBarContext>;
}

/**
 * A tab: a link to its first page; current (`aria-current="page"`) on its href, the paths below it and `match`, unless
 * another tab of the bar matches more specifically (`/tabs/inbox` is the Inbox tab's, not a `/tabs` tab's).
 */
export function Tab({ href, match, icon, symbol: _symbol, badge, className, style, render, children, ...rest }: TabBarTabProps) {
  const { navigationStyle, tabs, last, remember, current } = useContext(TabBarContext);
  const pathname = usePathname();
  const active = isCurrentTab(pathname, { href, match }, tabs);
  useEffect(() => {
    if (navigationStyle === 'app' && active) remember(href, location.pathname + location.search);
  }, [navigationStyle, active, pathname, href, remember]);
  // dev: a tab the Root could not see among its children (rendered by a 'use client' component) is left out of the
  // most-specific matching, so two tabs can be current ( item 5)
  useEffect(() => {
    if (process.env.NODE_ENV === 'production' || !active || !current) return;
    current.add(href);
    if (current.size > 1) {
      console.warn(`@next-native/core/tab-bar: ${[...current].join(', ')} are all current. A TabBar.Tab rendered by a 'use client' ` +
        'component is not seen by the bar\'s most-specific matching: render the tabs from a server component, or keep their hrefs from ' +
        'nesting and claim other paths with `match`.');
    }
    return () => { current.delete(href); };
  }, [active, href, current]);
  // "app": a tab opens the last page seen in it; the active tab goes back to its first page
  const target = navigationStyle === 'app' && !active ? last[href] ?? href : href;
  const state = { active };
  const props = {
    ...rest,
    href: target,
    'aria-current': active ? ('page' as const) : undefined,
    'data-active': active ? '' : undefined,
    className: resolve(className, state),
    style: resolve(style, state),
    children: <>{icon}{children}{badgeNode(badge)}</>,
  };
  return renderPart(Link, props, render, state);
}

/** A button in the tab bar that never becomes the current tab (a cart that opens a sheet). */
export function Action({ icon, symbol: _symbol, badge, className, style, render, children, ...rest }: TabBarActionProps) {
  const state = {};
  const props = {
    type: 'button' as const,
    ...rest,
    className: resolve(className, state),
    style: resolve(style, state),
    children: <>{icon}{children}{badgeNode(badge)}</>,
  };
  return renderPart('button', props, render, state);
}

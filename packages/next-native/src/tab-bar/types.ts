// `@next-native/core/tab-bar` ( item 5): the props of TabBar.Root, TabBar.Tab and TabBar.Action.
import type { ComponentPropsWithRef, CSSProperties, ReactElement, ReactNode } from 'react';

/**
 * How tabs navigate (provisional name). `"app"`: each tab keeps its own back stack, tapping a tab shows its last
 * screen, tapping the active tab returns to its first screen (and scrolls to the top when already there); on the web
 * a tab links to the last page seen in it, and the active tab to its first page (browser history is untouched).
 * `"web"`: tabs are plain links in one history, as on the web. Default: `"app"` in the native app, `"web"` in browsers.
 */
export type TabBarNavigationStyle = 'app' | 'web';

/** A part's `className` / `style`: a value, or a function of the part's state (Base UI style; client components only). */
type StateValue<T, State> = T | ((state: State) => T | undefined);

/** Replaces the part's element: an element whose props are merged with the part's, or a function of those props. */
type RenderProp<State> = ReactElement | ((props: Record<string, unknown>, state: State) => ReactElement);

export interface TabBarRootState {
  navigationStyle: TabBarNavigationStyle;
}

export interface TabBarTabState {
  /** The tab is the current one (`aria-current="page"`, `data-active`). */
  active: boolean;
}

export type TabBarActionState = Record<string, never>;

export interface TabBarRootProps extends Omit<ComponentPropsWithRef<'nav'>, 'className' | 'style'> {
  /** Use the authored bar (default), the system bar, or the iPad sidebar. Android keeps markup for sidebar. */
  look?: 'web' | 'system' | 'sidebar';
  /** Scroll behavior for a system bar. Defaults to never. */
  minimize?: 'never' | 'automatic' | 'on-scroll-down' | 'on-scroll-up';
  className?: StateValue<string, TabBarRootState>;
  style?: StateValue<CSSProperties, TabBarRootState>;
  navigationStyle?: TabBarNavigationStyle;
  render?: RenderProp<TabBarRootState>;
}

interface ItemProps {
  /** The tab's icon, e.g. a lucide-react icon. The system tab bar draws an inline `<svg>` as a template image. */
  icon?: ReactNode;
  /** An SF Symbol name for the system tab bar (`look="system"`), used instead of the `icon` there; `"house"` also
   *  takes `"house.fill"` when selected, if that symbol exists. Ignored elsewhere (SF Symbols are Apple-only). */
  symbol?: string;
  /** A count or a short text shown on the tab. A string or number renders `<span data-slot="tab-bar-badge">`; an
   *  element renders as it is (it gets `data-slot="tab-bar-badge"`). The system tab bar shows its text. */
  badge?: ReactNode;
}

export interface TabBarTabProps extends ItemProps, Omit<ComponentPropsWithRef<'a'>, 'href' | 'className' | 'style'> {
  /** The tab's first page. */
  href: string;
  /**
   * Other paths that belong to the tab, as path prefixes (`"/category"` matches `/category` and `/category/audio`).
   * A tab is current on its `href` and the paths below it (except `"/"`, which matches only itself), and on these.
   */
  match?: string | readonly string[];
  /** next/link's `prefetch`. */
  prefetch?: boolean | 'auto' | null;
  className?: StateValue<string, TabBarTabState>;
  style?: StateValue<CSSProperties, TabBarTabState>;
  render?: RenderProp<TabBarTabState>;
}

export interface TabBarActionProps extends ItemProps, Omit<ComponentPropsWithRef<'button'>, 'className' | 'style'> {
  className?: StateValue<string, TabBarActionState>;
  style?: StateValue<CSSProperties, TabBarActionState>;
  render?: RenderProp<TabBarActionState>;
}

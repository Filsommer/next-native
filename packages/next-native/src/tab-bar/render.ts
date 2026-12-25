// Base UI's part conventions for `@next-native/core/tab-bar`, shared by the web parts and the islands parts: `className`
// and `style` as values or functions of state, a `render` element or function replacing the part's element, the
// badge markup, and the tabs a root finds among its children. No DOM.
import { Children, cloneElement, createElement, isValidElement, type ElementType, type ReactElement, type ReactNode } from 'react';
import type { TabTarget } from './match';

type Props = Record<string, unknown>;

const REACT_LAZY = Symbol.for('react.lazy');

/**
 * An element a server component passes as a prop (`render={<a />}`, `badge={<span>3</span>}`) or as children can reach
 * a client component as a lazy wrapper around the element instead of the element (React's Flight client, in dev;
 * react/react#32392), while the server-side render sees the element. Unwrapped the way Base UI does it
 * (`Children.toArray` resolves a lazy node; a pending one suspends, as rendering it would), so the server and the
 * browser make the same markup and hydration matches.
 */
export function unwrapLazy(node: unknown): unknown {
  if ((node as { $$typeof?: symbol } | null | undefined)?.$$typeof !== REACT_LAZY) return node;
  const items = Children.toArray(node as ReactNode);
  return items.length > 1 ? node : items[0] ?? null;
}

/** A value, or the result of calling it with `state`. */
export function resolve<T, S>(value: T | ((state: S) => T | undefined) | undefined, state: S): T | undefined {
  return typeof value === 'function' ? (value as (state: S) => T | undefined)(state) : value;
}

/** The part's element: `Default` with `props`, or `render` (an element whose own props win, className joined). */
export function renderPart(Default: ElementType, props: Props, render: unknown, state: unknown): ReactElement {
  if (typeof render === 'function') return (render as (props: Props, state: unknown) => ReactElement)(props, state);
  const element = unwrapLazy(render);
  if (isValidElement<Props>(element)) {
    const own = element.props;
    const className = [props.className, own.className].filter(Boolean).join(' ') || undefined;
    return cloneElement(element, { ...props, ...own, className });
  }
  return createElement(Default, props);
}

/** The badge: a string or number in `<span data-slot="tab-bar-badge">`, an element as it is (marked with the slot). */
export function badgeNode(badge: ReactNode): ReactNode {
  const node = unwrapLazy(badge) as ReactNode;
  if (node === undefined || node === null || node === false || node === true || node === '') return null;
  if (isValidElement(node)) return cloneElement(node as ReactElement<Props>, { 'data-slot': 'tab-bar-badge' });
  return createElement('span', { 'data-slot': 'tab-bar-badge' }, node);
}

/** A lazy (node or element type) that has loaded → its value; one still loading → undefined (looking never suspends). */
function loaded(value: unknown): unknown {
  let n = value;
  for (let i = 0; i < 8 && (n as { $$typeof?: symbol } | null | undefined)?.$$typeof === REACT_LAZY; i++) {
    const lazy = n as { _init: (payload: unknown) => unknown; _payload: unknown };
    try {
      n = lazy._init(lazy._payload);
    } catch {
      return undefined; // still loading (a dynamic hole of a prerender, a row still streaming): not looked into
    }
  }
  return n;
}

/**
 * The tabs among a TabBar.Root's children, in order (for the most specific tab: `isCurrentTab`): the elements whose type
 * is `Tab` (directly, or through the lazy client reference a server component's element has), found through host
 * elements, fragments, arrays, Suspense, other components' children and the lazy wrappers of server-rendered elements
 * that have loaded. Other links are not tabs (a cart sheet's product links in the bar's subtree). Looking never
 * suspends: a part still loading (a cart read per request) is skipped, and a tab rendered inside another component's
 * own render is not seen (it matches on its own then).
 */
export function findTabs(children: ReactNode, Tab: unknown): TabTarget[] {
  const tabs: TabTarget[] = [];
  const walk = (node: unknown) => {
    const n = loaded(node);
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<Props>(n)) return;
    const { href, match, children: inner } = n.props;
    if (typeof href === 'string' && (n.type === Tab || loaded(n.type) === Tab)) {
      tabs.push({ href, match: match as TabTarget['match'] });
      return;
    }
    walk(inner);
  };
  walk(children);
  return tabs;
}

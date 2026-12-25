// Which tab a path belongs to (`@next-native/core/tab-bar`). The native runtime has the same rule
// (ios/Runtime/Navigation/NNTabMatch.swift): keep them in step. Both are tested against the same cases
// (ios/Tests/Routing/tab-match.json: src/compiler/test/tab-bar.test.ts and ios/Tests/Routing).

/** A tab as the path rule sees it: its first page and the other path prefixes that belong to it. */
export interface TabTarget {
  href: string;
  match?: string | readonly string[];
}

/** `/a/b/` → `/a/b`, query and fragment dropped. */
function pathOf(href: string): string {
  const path = href.split(/[?#]/)[0] || '/';
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  // Compare UTF-8 URL spellings. Only fold hex digits in escapes. Decoding the path would turn %2F into a boundary.
  return trimmed.replace(/%[0-9a-f]{2}|[^\x21-\x7e]+/gi, (part) => {
    if (part.startsWith('%')) return part.toUpperCase();
    try { return encodeURIComponent(part); } catch { return part; } // isolated UTF-16 surrogate
  });
}

/** `path` is `prefix` or below it; `"/"` is only itself (a home tab would otherwise match every page). */
function under(path: string, prefix: string): boolean {
  return prefix === '/' ? path === '/' : path === prefix || path.startsWith(prefix + '/');
}

function prefixes(href: string, match?: string | readonly string[]): string[] {
  return [href, ...(match === undefined ? [] : typeof match === 'string' ? [match] : match)].map(pathOf);
}

/**
 * How specifically `pathname` belongs to a tab: the length of the longest of its `href` and `match` prefixes that
 * covers it (the path itself or a path below it), -1 when none does.
 */
export function tabSpecificity(pathname: string, href: string, match?: string | readonly string[]): number {
  const path = pathOf(pathname);
  let best = -1;
  for (const prefix of prefixes(href, match)) if (under(path, prefix) && prefix.length > best) best = prefix.length;
  return best;
}

/**
 * Whether `pathname` belongs to a tab on its own: its `href`, a path below it, or a path at or below one of `match`'s
 * prefixes. Which tab is current also depends on the bar's other tabs (`currentTabIndex`).
 */
export function tabMatches(pathname: string, href: string, match?: string | readonly string[]): boolean {
  return tabSpecificity(pathname, href, match) >= 0;
}

/**
 * The tab `pathname` belongs to among a bar's tabs (in the bar's order): the most specific one, whose matching href or
 * `match` prefix is the longest (on `/tabs/inbox` a tab `/tabs/inbox` wins over a tab `/tabs`), the first of equals;
 * -1 when no tab matches.
 */
export function currentTabIndex(pathname: string, tabs: readonly TabTarget[]): number {
  let index = -1;
  let best = -1;
  tabs.forEach((tab, i) => {
    const s = tabSpecificity(pathname, tab.href, tab.match);
    if (s > best) { best = s; index = i; }
  });
  return index;
}

/**
 * Whether `tab` is the current one of a bar whose tabs are `tabs` (what the bar's root found among its children): it
 * matches `pathname` and no other tab matches more specifically (nor as specifically before it). A tab missing from
 * `tabs` (rendered inside another component's own render) is compared with the ones there.
 */
export function isCurrentTab(pathname: string, tab: TabTarget, tabs: readonly TabTarget[]): boolean {
  const own = tabSpecificity(pathname, tab.href, tab.match);
  if (own < 0) return false;
  const self = tabs.findIndex((t) => samePath(t.href, tab.href));
  return !tabs.some((t, i) => {
    if (i === self) return false;
    const s = tabSpecificity(pathname, t.href, t.match);
    return s > own || (s === own && self >= 0 && i < self);
  });
}

/** The same path, ignoring a trailing slash, the query and the fragment. */
export function samePath(a: string, b: string): boolean {
  return pathOf(a) === pathOf(b);
}

/** `match` as the native runtime reads it from `data-nn-match`: prefixes separated by spaces. */
export function matchAttribute(match?: string | readonly string[]): string | undefined {
  if (match === undefined) return undefined;
  return (typeof match === 'string' ? [match] : [...match]).map((p) => p.replace(/ /g, '%20')).join(' ');
}

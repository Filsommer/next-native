// `@next-native/core/refresh`: pull-to-refresh on the page that shows this element, or on the scroll
// box it is (`overflow-y: auto | scroll`) or wraps (a list under a fixed header).
//
//   import { PullToRefresh } from "@next-native/core/refresh";
//
//   <PullToRefresh className="flex flex-col gap-2">{rows}</PullToRefresh>            // a server page: router.refresh()
//   <PullToRefresh onRefresh={() => refetch()}>{rows}</PullToRefresh>             // a client component: its promise
//   <PullToRefresh className="flex-1 overflow-y-auto" tint="black" onRefresh={refetch}>{rows}</PullToRefresh> // the box's
//
// The host marker travels with server markup and client renders.
// Natively the page gets the platform's control (UIRefreshControl on iOS, a Material-style indicator on Android); the
// web: the div alone (browsers have no pull-to-refresh API; onRefresh never runs). The islands bundle resolves this
// entry to index.native.ts.
import { createElement, type CSSProperties } from 'react';
import type { PullToRefreshProps } from './types';

export function PullToRefresh({ onRefresh: _, tint, style, ...props }: PullToRefreshProps) {
  // (the tint rides along inert: a server page's div is what native renders)
  return createElement('div', { ...props, 'data-nn-refresh': '', style: { ...style, ...(tint && { '--native-refresh-tint': tint }) } as CSSProperties });
}
export type { PullToRefreshProps } from './types';

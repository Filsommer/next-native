import type { HTMLAttributes } from 'react';

export interface PullToRefreshProps extends HTMLAttributes<HTMLDivElement> {
  /** Runs when the user pulls the page (or the scroll box this element is or wraps) down past its top; the spinner stays until its promise settles. Without it, a
   *  pull refreshes the route (router.refresh()) and the spinner stays until the new payload shows. Natively only: the
   *  web has no pull-to-refresh to give it. */
  onRefresh?: () => unknown;
  /** The spinner's colour natively (a CSS colour; `light-dark(black, white)` follows the color scheme; `transparent`
   *  hides the system spinner, for an app that draws its own row, as React Native's `tintColor`). The web: ignored. */
  tint?: string;
}

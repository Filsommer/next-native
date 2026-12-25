import type { CSSProperties, ReactNode } from 'react';

/** What ends a `<Splash.Root>`: its CSS animations (default), the launch route's content being ready, or `Splash.done()`. */
export type SplashUntil = 'animation' | 'content' | 'done';
/** How it leaves: `fade` (default), `zoom` (its content grows as it fades), `none`. */
export type SplashExit = 'none' | 'fade' | 'zoom';

export interface SplashRootProps {
  until?: SplashUntil;
  exit?: SplashExit;
  /** ms: the longest `until="content"` / `until="done"` waits (default 3000). */
  timeout?: number;
  /** The web: nothing (default); `true`: at every load; `"once"`: once per visit (sessionStorage). */
  web?: boolean | 'once';
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

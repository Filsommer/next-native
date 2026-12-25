// Types of src/next.cjs (`@next-native/core/next`, SPEC §15). Generic over the app's config type: the result is the
// app's own type, not `NextConfig` (an app that links next-native from a checkout (`next-native link`) resolves `next`
// here from the checkout's node_modules, whose NextConfig is another version's; returning it failed `next build`'s
// type check). The first overload is constrained by that NextConfig so a config written inline inside another plugin,
// `withNextIntl(withNextNative({ … }))` as init writes it, is typed by it as in `withNextIntl({ … })`: with only
// `T extends object` a `redirects()` mixing entries with and without `has` widened `type: "host"` to string and
// `next build` failed. The second takes a function or a Promise (a plugin's result).
// From config-shared, not 'next': the package entry references Next's globals (ProcessEnv's required NODE_ENV) and
// would put them in every program that reads these types (this package's own tsc: 30 errors).
import type { NextConfig } from 'next/dist/server/config-shared';

/** Native options accepted on ordinary JSX elements. Browsers retain them as data attributes. */
export interface NativeAttributes {
  /** System presentation applies to dialogs, drawers, popovers and tooltips. The deprecated 'menu' value is ignored. */
  'data-native-overlay'?: 'auto' | 'system' | 'sheet' | 'popover' | 'modal' | 'callout' | 'inline' | 'none' | 'menu';
  'data-native-virtual-list'?: 'auto' | 'on' | 'off';
  'data-native-haptic'?: 'auto' | 'none' | 'light' | 'medium' | 'heavy' | 'soft' | 'rigid' | 'selection' | 'success' | 'warning' | 'error';
  /** For plain HTML selects and date or time inputs. Styled menus always keep the app’s design. */
  'data-native-control'?: 'web' | 'platform';
  'data-native-picker-style'?: 'compact' | 'inline' | 'wheels';
  'data-native-back-swipe'?: 'auto' | 'on' | 'off';
  'data-native-push'?: 'screen';
  'data-native-presentation'?: 'push' | 'card' | 'none' | 'fullScreenModal' | 'full-screen-modal' | 'fullscreen'
    | 'formSheet' | 'form-sheet' | 'sheet' | 'transparentModal' | 'transparent-modal' | 'browser';
  'data-native-detents'?: string;
}

declare module 'react' {
  interface HTMLAttributes<T> extends NativeAttributes {}
}

export interface NextNativeOptions {
  /** Platforms to publish OTA files for (default both). */
  platforms?: ('ios' | 'android')[];
}

/**
 * Adds `transpilePackages: ["@next-native/core"]`, lets Turbopack follow a linked checkout (an additional root), and every
 * `next build` publishes the deployment for installed apps.
 */
export declare function withNextNative<T extends NextConfig>(config?: T, options?: NextNativeOptions): T;
export declare function withNextNative<T extends object>(config?: T, options?: NextNativeOptions): T;
export default withNextNative;

// `@next-native/core/splash`: an animated intro of your own markup over the app's first frame.
//
//   import { Splash } from "@next-native/core/splash";
//
//   // app/layout.tsx (the root layout, a server component)
//   <Splash.Root until="animation" exit="zoom" className="fixed inset-0 grid place-items-center bg-[#0b1220]">
//     <img src="/logo.svg" className="size-[120px] animate-[pop_900ms_ease-out]" alt="" />
//   </Splash.Root>
//
// Native: drawn in the first frame (its first frame should be the launch screen's: the same logo, size and colour,
// next-native.config.json `splash`) and lifted above everything until its CSS animations end (`until="content"`: the
// launch route's content is ready; `until="done"`: Splash.done() is called), then it leaves with `exit`. The web:
// nothing, unless `web` (true, or "once" per visit). The islands bundle resolves this entry to index.native.ts.
export * as Splash from './parts';
export type { SplashExit, SplashRootProps, SplashUntil } from './types';

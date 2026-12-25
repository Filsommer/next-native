// Route state, owned by the native router: native calls __nnSetRoute(json {pathname, search, params, segments},
// screenId?) before a screen's islands render. Islands of a screen root read that screen's route through
// RouteContext, so pages below the top keep theirs; islands without a screen follow the last route set.
// SegmentDepthContext holds the depth of the layout or page segment that renders an island (root layout = 0);
// SegmentSlotContext the parallel slot (other than `children`) whose subtree renders it: [name, its boundary's depth].
import { Activity, createContext } from "react";
import { pageScroll } from "./web/window.js";

const listeners = new Set();
const screens = new Map();
if (process.env.NODE_ENV !== "production") (globalThis.__nnSizes ||= {}).route = () => ({ screens: screens.size }); // (leaks.test.ts)
let route = { pathname: "/", search: "", params: {}, segments: [] };

const jsonOf = new WeakMap();

// `transition`: the app's own history.pushState / replaceState (web/location.js), which Next's router applies as a
// transition (a reader that suspends on the new URL keeps showing what it showed: islands.js ScreenRoot). The same
// state again (native sends a screen's route before each event it dispatches) keeps its object, so nothing re-renders
// and such a transition is not overtaken by a blocking update.
// `ahead`: the route of a screen made before it is shown (Android NNNavigator.prepareTab): its islands render on it, and
// nothing else hears of it (usePathname of the page shown, what reports a page view per route).
globalThis.__nnSetRoute = (json, screenId, transition, ahead) => {
  if (ahead === true) { const r = JSON.parse(json); jsonOf.set(r, json); screens.set(screenId, r); return; }
  const prev = screenId != null ? screens.get(screenId) : route;
  route = prev && jsonOf.get(prev) === json ? prev : JSON.parse(json);
  jsonOf.set(route, json);
  if (screenId != null) screens.set(screenId, route);
  listeners.forEach((l) => l(transition === true));
};

// Native's interactive back swipe (iOS) shows the route below as the finger moves and puts the page back when it is
// cancelled; `held` until it ends (`__nnHoldRoute(false)` tells the listeners once more), so what reports a page view
// once per route shown (shims/vercel-analytics.js) waits for the swipe's outcome: Chrome and Safari report nothing
// for a cancelled back gesture. (Android's predictive back changes the route only when it finishes.)
// The page's scroll offsets when the hold began (the page left's): what the effects of the page shown at its end read
// (islands.js, web/window.js scrollFrom).
// Android, whose calls into JS come after its own restore of the page's scroll (NNScreen.restoreSegment), says what
// the page left had (`__nnLeftScroll`) before it puts a parked page back.
let held = false, heldScroll = null;
globalThis.__nnHoldRoute = (on) => {
  if (on === true && !held) heldScroll = pageScroll();
  held = on === true;
  if (!held) { listeners.forEach((l) => l(false)); heldScroll = null; } // (taken by the parks its end applied, if any)
};
globalThis.__nnLeftScroll = (x, y) => { heldScroll = y == null ? null : { x: Number(x) || 0, y: Number(y) || 0 }; }; // (null: the restore is over)
export const routeHeld = () => held;
/** The offsets of the page left (a hold's start, `__nnLeftScroll`), once: the parks that show the page below take them. */
export const takeHeldScroll = () => { const at = held ? null : heldScroll; if (at) heldScroll = null; return at; };

export const RouteContext = createContext(null);
export const SegmentDepthContext = createContext(0);
export const SegmentSlotContext = createContext(null);
/** Whether the island is on a page the router parked for going back (islands.js FrozenRoute): what it portalled out
 *  of its placeholder hides with it (shims/react-dom.js createPortal), as a hidden <Activity> hides its portals. */
export const ParkedContext = createContext(false);
/** <Activity> (islands.js FrozenRoute, shims/react-dom.js Parked). React exports it from 19.2 on; an app on an older
 *  React (vercel/commerce pins 19.0.0) gets its element type, which next-native's own react-reconciler renders whatever
 *  React's version (an undefined type was React error #130 in every island: blank pages). */
export const ActivityType = Activity ?? Symbol.for("react.activity");
/** The island's JS handle (islands.js renderIsland): next/navigation's calls say which island made them. */
export const IslandContext = createContext(0);
/** The island mount a component renders in (islands.js FrozenRoute): `keys`, its key (a top-level island's handle, a
 *  nested one's `"n<id>"`) after those of the islands around it, which native names for a tap on a server <Link> around
 *  them (shims/next-link.js useLinkStatus); `bfcache`, the number router.bfcacheId shows: new for a new mount and when
 *  native renews it (a fresh push to a page the back/forward cache kept), kept while the mount lives. */
export const MountContext = createContext(null);
/** The React root's `(promise) => void` (islands.js NavigationWait): next/navigation's navigation in a transition keeps
 *  that transition pending on it. */
export const NavigationWaitContext = createContext(null);
export const subscribeRoute = (l) => (listeners.add(l), () => listeners.delete(l));
export const getRoute = () => route;
export const screenRoute = (screenId) => screens.get(screenId) ?? route;
const forgetting = new Set();
/** A screen native pruned (islands.js __nnUnmountScreen): its route, and what else keeps one per screen (`onForgetScreen`:
 *  web/location.js' history). */
export const forgetScreenRoute = (screenId) => { screens.delete(screenId); forgetting.forEach((f) => f(screenId)); };
export const onForgetScreen = (f) => { forgetting.add(f); };

export { belowBasePath, slashed, withBasePath, withoutBasePath } from "./base-path.js";

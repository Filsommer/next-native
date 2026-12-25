// `@vercel/analytics/next`'s <Analytics />: the package's route (`/blog/[slug]`, from useParams, else the search
// params) goes with each page view as `dp`. Natively the one tracker of vercel-analytics.js follows the visible
// screen's route (every screen renders its own root layout, so a component's own route effect would miss going back).
// Explicit `route` / `path` props send their own views, as the package's.
import { createElement, useEffect } from "react";
import { Analytics as ReactAnalytics, inject, nextRoute, read } from "./vercel-analytics.js";

export function Analytics(props) {
  const explicit = props.route !== undefined || props.path !== undefined;
  useEffect(() => {
    if (explicit) return;
    inject({ ...props, basePath: read(() => process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_BASEPATH), framework: "next", routes: nextRoute },
      read(() => process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG));
  }, []);
  useEffect(() => { if (!explicit && props.beforeSend) globalThis.va?.("beforeSend", props.beforeSend); }, [props.beforeSend]);
  return explicit ? createElement(ReactAnalytics, { ...props, framework: "next" }) : null;
}

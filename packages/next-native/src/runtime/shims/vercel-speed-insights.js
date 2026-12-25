// `@vercel/speed-insights` (`.`, `/react`, `/next`) in the islands bundle: <SpeedInsights /> renders nothing and sends
// nothing. On the web it adds Vercel's <script src="/_vercel/speed-insights/script.js"> (natively a web island: an
// invisible WebView on every screen), which reports Core Web Vitals (CLS, LCP, FCP, INP, FID, TTFB) from the browser's
// paint, layout-shift, event and navigation timing entries (PerformanceObserver). A native screen has no such entries
// (no HTML document is loaded or painted), so there is nothing faithful to send: development builds say so once.
import { computeRoute } from "./vercel-analytics.js";

export { computeRoute };

const note = () => {
  if (note.done) return;
  note.done = true;
  let dev = false;
  try { dev = process.env.NODE_ENV === "development"; } catch {}
  if (dev) console.info("[next-native] <SpeedInsights /> sends no Web Vitals in the native app: CLS, LCP, FCP, INP and TTFB are a browser's paint and navigation timings, which native screens do not have. Web pages of the app still report them.");
};

export function injectSpeedInsights(_props = {}, _confString) { note(); return null; }
export function SpeedInsights(_props) { note(); return null; }
export default { injectSpeedInsights, computeRoute };

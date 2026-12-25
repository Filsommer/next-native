// next/web-vitals in the islands bundle: `useReportWebVitals(fn)` reports nothing natively, as the
// `@vercel/speed-insights` shim. Next's hook runs the web-vitals library (onCLS / onLCP / onINP / onFCP / onTTFB), which
// reads a browser's paint, layout-shift, event and navigation timing entries and `document`'s lifecycle; a native
// screen has none of them (no HTML document is loaded or painted), and natively the library made its island throw
// (next-docs-feature-audit). Development builds say so once. Web islands keep Next's hook (their WebView has the entries).
const note = () => {
  if (note.done) return;
  note.done = true;
  let dev = false;
  try { dev = process.env.NODE_ENV === "development"; } catch {}
  if (dev) console.info("[next-native] useReportWebVitals reports no metrics in the native app: CLS, LCP, INP, FCP and TTFB are a browser's paint and navigation timings, which native screens do not have. Web pages of the app still report them.");
};

export function useReportWebVitals(_reportWebVitalsFn) { note(); }

// web-vitals and web-vitals/attribution. No observer, callback or additional development note.
const ignore = () => {};
export { ignore as onCLS, ignore as onFCP, ignore as onINP, ignore as onLCP, ignore as onTTFB, ignore as onFID };
export const CLSThresholds = [0.1, 0.25], FCPThresholds = [1800, 3000], INPThresholds = [200, 500],
  LCPThresholds = [2500, 4000], TTFBThresholds = [800, 1800], FIDThresholds = [100, 300];

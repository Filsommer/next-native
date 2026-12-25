// a browser API islands lack that the DOM scan does not count (typeof-document-libraries-fix's c15): folded
// expect-held:
export function observe(f) {
  if (typeof document === "undefined") return null;
  document.addEventListener("visibilitychange", f);
  return new ReportingObserver(f).observe(); // (PerformanceObserver was this probe until islands defined it: instrumentation-browser-globals)
}

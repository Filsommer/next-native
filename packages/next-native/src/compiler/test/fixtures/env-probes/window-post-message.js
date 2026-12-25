// The island window now supports postMessage, including through window.parent.
// expect-held: false
export function notifyHost(msg) {
  if (typeof document === "undefined") return "skipped";
  window.parent.postMessage({ type: msg }, "*");
  return "posted";
}

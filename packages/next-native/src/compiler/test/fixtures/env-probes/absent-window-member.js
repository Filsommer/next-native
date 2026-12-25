// Keep the SSR fallback when the parent window lacks the requested method.
// expect-held:
// expect-includes: typeof document === "undefined"
export function printHost() {
  if (typeof document === "undefined") return "skipped";
  window.parent.print();
  return "printed";
}

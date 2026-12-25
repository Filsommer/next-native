// @base-ui/react 1.9 internals/useRenderElement.mjs: guarded code without DOM (refs merged only in a browser)
// expect-held: true
export function useRender(enabled, ref, outProps) {
  if (typeof document !== 'undefined') {
    if (!enabled) { void useMergedRefs(null, null); } else { outProps.ref = useMergedRefs(outProps.ref, ref); }
  }
  return outProps;
}
function useMergedRefs(a, b) { return (node) => { if (typeof a === "function") a(node); if (b) b.current = node; }; }

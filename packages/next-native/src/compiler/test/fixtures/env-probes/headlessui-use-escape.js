// @headlessui/react 2.2 hooks/use-escape.js: the document's defaultView (the window) as the listener target
// expect-held: true
export function useEscape(o, r = typeof document != "undefined" ? document.defaultView : null, t) { return [o, r, t]; }

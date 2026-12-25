// @use-gesture/core: native has PointerEvent and pointer capture on elements.
// Keep unrelated DOM branches guarded, including lock and element creation.
// expect-includes: return "PointerEvent" in window
// expect-includes: return browser && 'exitPointerLock' in window.document
// expect-includes: return browser && window.document.createElement('video')
const browser = typeof window !== 'undefined' && window.document && window.document.createElement;
export function pointers() { return browser && 'onpointerdown' in window; }
export function lock() { return browser && 'exitPointerLock' in window.document; }
export function video() { return browser && window.document.createElement('video'); }

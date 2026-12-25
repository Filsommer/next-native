// react-aria overlays/useOverlayPosition.mjs, usePreventScroll.mjs; vaul: the window's visualViewport (islands have it)
// expect-includes: true ? __nnDocument.defaultView.visualViewport :
// expect-includes: const visualViewport2 = true && window.visualViewport;
let visualViewport = typeof document !== 'undefined' ? window.visualViewport : null;
const visualViewport2 = typeof document !== 'undefined' && window.visualViewport;
export const size = () => [visualViewport?.height, visualViewport2?.height];

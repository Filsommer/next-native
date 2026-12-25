# Anchor positioning checks

[Read the guide](../pages/styling.md).

For CSS anchor positioning, compare the popup with the browser after scrolling the anchor, rotating the phone and moving the anchor near each edge. Check fallback placement when there is too little space.

Set `anchor-name: --menu` on the trigger. Give its popup `position: absolute`, `position-anchor: --menu` and `position-try-fallbacks: flip-block`. Keep both boxes in the same document. Logical sides assume horizontal left-to-right writing. Placement jumps on inset transitions. Next 16.5 can reject `@container anchored(...)` at build time.

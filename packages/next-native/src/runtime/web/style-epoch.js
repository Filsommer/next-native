// A write can change another element via inheritance, selectors or container queries.
// One counter for the whole JS context, with no registry of held style declarations.
export let styleEpoch = 0;
export let geometryEpoch = 0;
export function geometryChanged() { geometryEpoch++; }
export function stylesChanged() { styleEpoch++; geometryChanged(); }

// Native state (viewport, focus, server content) can change between JS turns without
// a JS write. Share one expiry across all declarations read in this turn.
let pending = false;
export function expireStyles() {
  if (pending) return;
  pending = true;
  Promise.resolve().then(() => { pending = false; stylesChanged(); });
}

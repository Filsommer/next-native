// A tooltip can portal to the native body after an SSR guard. Other body uses still need the DOM.
// expect-held: false,true
// expect-includes: createPortal(children, __nnDocument.body /* mount here */)
import { createPortal } from 'react-dom';

export function Hint({ open, children }) {
  if (typeof document === 'undefined' || !open) return null;
  return mount(children);
}

export function Label({ children }) {
  return typeof document !== 'undefined' ? mount(children) : null;
}

// Both guards reach this target. It must be rewritten exactly once.
function mount(children) {
  return createPortal(children, document.body /* mount here */);
}

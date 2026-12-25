// expect-held:
// expect-includes: createPortal(null, document.body)
// expect-includes: createPortal('content', document.body)
import { createPortal } from 'react-dom';

export function passBody(fn) {
  if (typeof document === 'undefined') return null;
  return fn(document.body);
}

export function shadowed(createPortal) {
  if (typeof document === 'undefined') return null;
  return createPortal(null, document.body);
}

export function mixed() {
  if (typeof document === 'undefined') return null;
  const portal = createPortal('content', document.body);
  document.body.appendChild(document.createElement('video'));
  return portal;
}

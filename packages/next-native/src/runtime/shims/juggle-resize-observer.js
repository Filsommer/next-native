// `@juggle/resize-observer` in the islands bundle (the polyfill react-use-measure's README hands to `polyfill`): its
// scheduler observes document.body, a web island; natively it is the platform's observer (web/observers.js).
import { ResizeObserver } from "../web/observers.js";
export { ResizeObserver };
export class ResizeObserverEntry {}
export class ResizeObserverSize {}

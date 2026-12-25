// The native Lottie player of an islands element (SPEC §4.9.3), under the lottie-web and dotlottie-web shims
// (shims/lottie-web.js, shims/dotlottie-web.js): Airbnb's lottie-ios (its Core Animation engine where the animation
// allows it, off the main thread) or lottie-android (LottieDrawable) draws in the element's box: the container <div>
// lottie-web would put its <svg> in, the <canvas> dotLottie would draw on. The app links them only when it depends on
// one of those engines (src/cli/lottie.ts); without them `load` answers `{unlinked: true}` and the element stays empty.
//
// The `lottie` element op (ios DOM/NNLottieHost.swift, android render/NNLottieHost.kt):
//   load {data | src, fit, natural} → {w, h, ip, op, fr} (data) or {pending: true} (src: a `load` / `error` event later)
//     data: the animation's JSON text; src: a URL (a .lottie zip or a JSON file); fit: contain | cover | fill | none;
//     natural: [w, h] the box's ratio while its height is auto (a canvas: its width / height attributes), else the
//     animation's own (lottie-web's svg takes the animation's ratio)
//   play {from, to, at, loops, speed, events} plays at → to once, then from → to `loops` more times (-1: forever);
//     frames are the animation's (from > to: backwards); events: a `loop` event at each wrap (else native loops alone)
//   pause → {frame}; seek {frame} (paused there); state → {frame, playing}; listen {frame}: a `frame` event per drawn
//   frame; destroy
// Events: `nnlottie` at the element, its `detail` {type: load | error | loop | end | frame, frame, …}; `end`: the play
// request played out (the shims decide what that is: lottie-web's next segment or `complete`, dotLottie's bounce).
import { op } from "../forms.js";

let warned = false;

export class NativeLottie {
  /** `el`: the host instance (a `ref`'s element); `onEvent(detail)` gets the element's `nnlottie` events. */
  constructor(el, onEvent) {
    this.el = el && el.nnId ? el : null;
    this.listener = (e) => onEvent(e.detail || {});
    if (this.el) this.el.addEventListener("nnlottie", this.listener);
    else if (!warned) { warned = true; console.warn("next-native: a Lottie container that is not an element of this component was given: nothing is drawn"); }
  }

  call(what, arg) {
    if (!this.el) return null;
    const r = op("lottie", this.el.nnId, { do: what, ...arg });
    if (r && r.unlinked && !warned) {
      warned = true;
      console.warn("next-native: this app's native shell was built without Lottie's player (when it was built, none of its package.json dependencies was or depended on lottie-web or @lottiefiles/dotlottie-web, at any depth): rebuild the native app");
    }
    return r;
  }

  destroy() {
    if (!this.el) return;
    this.call("destroy");
    this.el.removeEventListener("nnlottie", this.listener);
    this.el = null;
  }
}

/** A URL as the page resolves it (natively relative URLs resolve against the server's page URL). */
export function absoluteURL(src) {
  try { return new URL(String(src), globalThis.location && globalThis.location.href).href; } catch { return String(src); }
}

const texts = new WeakMap();
/** An animation object's JSON text, once per object (lottie-react passes the same imported object every render). */
export function animationText(data) {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object") return null;
  let t = texts.get(data);
  if (t === undefined) { t = JSON.stringify(data); texts.set(data, t); }
  return t;
}

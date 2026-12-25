// Dev islands bundles (compiler/islands.ts): the event-prop warnings of a host element, which host-config.js asks for at
// each element's create and update (`__nnCheckEventProps`; release bundles neither load this file nor call it: the call
// sits behind `process.env.NODE_ENV`).
//  * React DOM's own (react-dom-client.development.js validateProperty, the texts Chrome's console shows): an `on…` prop
//    of a built-in element that is no React event, `onSwipe` ("Unknown event handler property `onSwipe`. It will be
//    ignored.") or a misspelt one, `onclick` ("Invalid event handler property `onclick`. Did you mean `onClick`?"), and
//    onFocusIn / onFocusOut. React DOM warns once per prop name; here once per prop and component, the component named
//    as React's owner stack starts (the element, then the component that wrote it: its `_debugOwner`).
//  * next-native's: a React event native never fires (event-names.js NEVER_FIRED: onDragStart, onCopy, onContextMenu…):
//    its handler never runs; once per prop and component (docs/LIMITS.md; `next-native check` lists the uses).
// next-native's own native events (onToastTap, onOpenChange…) and custom elements (a tag with "-", as React DOM) pass.
import { NATIVE_EVENT_PROPS, NEVER_FIRED, POSSIBLE_EVENT_NAMES, REACT_EVENT_PROPS } from "../event-names.js";

const warned = new Set();
const NOT_CUSTOM = new Set(["annotation-xml", "color-profile", "font-face", "font-face-src", "font-face-uri", "font-face-format", "font-face-name", "missing-glyph"]);

/** A function / class / forwardRef / memo component type's name, or null. */
function typeName(t) {
  if (typeof t === "function") return t.displayName || t.name || "Anonymous";
  const inner = t && typeof t === "object" ? (typeof t.render === "function" ? t.render : t.type) : null; // forwardRef, memo
  return typeof inner === "function" ? t.displayName || inner.displayName || inner.name || "Anonymous" : null;
}

/** The component that wrote a host element: its owner (React's `_debugOwner`, as Chrome's owner stack names it: a fiber,
 * or a server component's info), else the nearest component above it (the tree parent: an element passed as children
 * would name the wrapper). */
function componentName(fiber) {
  const owner = fiber && fiber._debugOwner;
  const named = owner && (owner.tag !== undefined ? typeName(owner.type) : owner.name);
  if (named) return named;
  for (let f = fiber && fiber.return; f; f = f.return) {
    const n = typeName(f.type);
    if (n) return n;
  }
  return null;
}

function once(key, component, write) {
  if (warned.has(key + "\0" + component)) return;
  warned.add(key + "\0" + component);
  write();
}

globalThis.__nnCheckEventProps = (tag, props, oldProps, fiber) => {
  if (tag.includes("-") && !NOT_CUSTOM.has(tag)) return; // a custom element takes any on* (React DOM's isCustomElement)
  if (typeof props.is === "string") return;
  let component;
  for (const name in props) {
    if (name.charCodeAt(0) !== 111 || name.charCodeAt(1) !== 110 || name.length < 3) continue; // /^on./
    const had = oldProps && name in oldProps; // checked when it came (a never-fired handler: when it became a function)
    if (REACT_EVENT_PROPS.has(name)) {
      if (!NEVER_FIRED.has(name) || typeof props[name] !== "function" || (had && typeof oldProps[name] === "function")) continue;
      component ??= componentName(fiber);
      once("never " + name, component, () => console.warn(`next-native: \`${name}\` on <${tag}>${component ? ` in ${component}` : ""} never runs natively: ${NEVER_FIRED.get(name)} (docs/LIMITS.md; \`next-native check\` lists each use)`));
      continue;
    }
    if (had || NATIVE_EVENT_PROPS.has(name)) continue;
    component ??= componentName(fiber);
    const stack = `\n    at ${tag}${component ? `\n    at ${component}` : ""}`;
    const lower = name.toLowerCase();
    const known = POSSIBLE_EVENT_NAMES.get(lower);
    once(name, component, () => console.error(lower === "onfocusin" || lower === "onfocusout"
      ? "React uses onFocus and onBlur instead of onFocusIn and onFocusOut. All React events are normalized to bubble, so onFocusIn and onFocusOut are not needed/supported by React." + stack
      : known ? `Invalid event handler property \`${name}\`. Did you mean \`${known}\`?` + stack
        : `Unknown event handler property \`${name}\`. It will be ignored.` + stack));
  }
};

// What document-lite (web/document.js) answers, per receiver: the one table the runtime and the DOM scan
// (compiler/dom.ts) both read, so the scan never counts a member the runtime answers as DOM use, and always counts one
// it lacks (dom-scan-matches-lite: `document.querySelector(".x")` was counted although document-lite has answered every
// selector since app-router-conformance-14, which made Edge's AuthProvider a web island). compiler/test/dom.test.ts
// checks each list against the objects document.js makes: a member added to either side without the other fails.
//
// LITE: members document-lite answers for every argument and use (the islands build writes `document.<member>` as
// document-lite's: islands.ts DOCUMENT_LITE). PARTIAL: members it has for some written forms only, which the scan
// recognizes as written (dom.ts: `document.createElement("a")`, a download link's `document.body.appendChild(a)`), or
// that only stand in (a stub Selection, an error that names the fixes); any other use is DOM use.

export const LITE = {
  document: ["cookie", "visibilityState", "hidden", "addEventListener", "removeEventListener", "dispatchEvent", "getElementById",
    "querySelector", "querySelectorAll", "documentElement", "title", "createTreeWalker", "activeElement", "scrollingElement", "head",
    "hasFocus", "defaultView", "nodeType", "nodeName", "contains", "getRootNode", "ownerDocument", "parentNode", "parentElement",
    "isConnected", "compatMode", "fullscreenElement", "fullscreenEnabled", "exitFullscreen", "pointerLockElement", "exitPointerLock",
    "elementFromPoint", "fonts", "currentScript", "location", "URL", "documentURI", "domain", "referrer",
    "ontouchstart", "ontouchmove", "ontouchend", "ontouchcancel", "getElementsByTagName"],
  // its elements, read-only (a run-time <style> goes in: only the elements document-lite creates can)
  head: ["querySelector", "querySelectorAll", "getElementsByTagName", "children", "childElementCount", "firstElementChild",
    "lastElementChild", "contains", "tagName", "nodeName", "localName", "nodeType", "isConnected", "parentElement", "getAttribute",
    "hasAttribute", "matches", "appendChild", "append", "prepend", "insertBefore", "removeChild", "firstChild", "lastChild"],
  // <html> for theming: its classes and attributes, the page's scroll position and sizes, its own event listeners
  documentElement: ["getElementsByClassName", "classList", "className", "setAttribute", "getAttribute", "removeAttribute", "hasAttribute", "toggleAttribute",
    "dataset", "style", "lang", "dir", "tagName", "nodeName", "localName", "nodeType", "isConnected", "ownerDocument", "parentNode",
    "parentElement", "getRootNode", "contains", "getBoundingClientRect", "scrollTop", "scrollLeft", "scrollHeight", "scrollWidth",
    "clientHeight", "clientWidth", "scrollTo", "scroll", "scrollBy", "addEventListener", "removeEventListener", "dispatchEvent",
    "ontouchstart", "ontouchmove", "ontouchend", "ontouchcancel"],
  // <body>: its classes, attributes and style, the page's geometry, a node's tree members with nothing of JS's in them,
  // its own event listeners (between <html>'s and the target's on every path: a page-wide keydown handler)
  body: ["id", "classList", "className", "style", "scrollTop", "scrollLeft", "setAttribute", "getAttribute", "removeAttribute",
    "hasAttribute", "toggleAttribute", "dataset", "clientWidth", "clientHeight", "scrollWidth", "scrollHeight", "offsetWidth",
    "offsetHeight", "getBoundingClientRect", "offsetParent", "offsetTop", "offsetLeft", "clientTop", "clientLeft", "tagName", "nodeName",
    "localName", "nodeType", "isConnected", "ownerDocument", "parentNode", "parentElement", "getRootNode", "assignedSlot", "shadowRoot",
    "previousSibling", "nextSibling", "previousElementSibling", "nextElementSibling", "firstChild", "lastChild", "firstElementChild",
    "lastElementChild", "childElementCount", "children", "childNodes", "matches", "closest", "contains", "focus", "blur", "role",
    "isContentEditable", "addEventListener", "removeEventListener", "dispatchEvent"],
  // a server-rendered element `document.querySelector(All)` / getElementById found (web/document.js pageProto): its
  // attributes and classes (native "attributes"), the element ops by its native id, its subtree from the page's rows.
  // Not the scan's: it counts no member read on a query's result (an island's own element is its host instance there).
  page: ["nodeType", "isConnected", "tagName", "nodeName", "id", "className", "classList", "dataset", "href", "parentElement",
    "parentNode", "getAttribute", "hasAttribute", "setAttribute", "removeAttribute", "toggleAttribute", "matches", "closest",
    "contains", "children", "childElementCount", "firstElementChild", "lastElementChild", "querySelector", "querySelectorAll",
    "textContent", "getBoundingClientRect", "offsetWidth", "offsetHeight", "offsetTop", "offsetLeft", "clientWidth", "clientHeight", "clientLeft",
    "clientTop", "scrollWidth", "scrollHeight", "scrollTop", "scrollLeft", "scrollTo", "scroll", "scrollBy", "scrollIntoView", "scrollIntoViewIfNeeded",
    "focus", "blur", "click"],
};

export const PARTIAL = {
  // body: as a value compared or a portal's container, and its own members above; createElement: "a", "style", a
  // measuring <span> / <div>, a checked <canvas>; createElementNS: d3's SVG <g>; createTextNode: a run-time <style>'s
  // text (dom.ts styleTextCalls); styleSheets: runtime owner lookups; getSelection: no selection (natively a field's text is selected inside the field);
  // createDocumentFragment: an error that names the fixes
  document: ["body", "styleSheets", "createElement", "createElementNS", "createTextNode", "getSelection", "createDocumentFragment"],
  // reading innerHTML / outerHTML serializes the element (dom.ts HTML_READS); writing markup needs a DOM
  head: ["innerHTML", "outerHTML"],
  documentElement: ["innerHTML", "outerHTML"],
  // appendChild / removeChild: a download link, a measuring element, a run-time <style> (dom.ts BODY_ADDS)
  // Adjacent insertion targets the script markup tree. insertAdjacentElement requires an element from that tree.
  body: ["innerHTML", "outerHTML", "appendChild", "removeChild", "insertAdjacentHTML", "insertAdjacentElement"],
  // style: kept, inert (a server element's style is its CSS); listeners: only events a script dispatches on it reach
  // them; remove(): it stays on the page; innerHTML / outerHTML: read only
  page: ["style", "addEventListener", "removeEventListener", "dispatchEvent", "remove", "innerHTML", "outerHTML"],
};

/** A query only head elements answer (`meta[name="description"]`, `link[rel=canonical]`, `head > title`): document-lite
 *  looks for it in the page's head (kept inert natively) and not among the shown page's elements. */
export const HEAD_QUERY = /^\s*(head|title|meta|link|script|style|base)(?![\w-])/;

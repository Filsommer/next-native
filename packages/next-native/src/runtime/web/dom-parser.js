// DOMParser natively (corpus-resweep-7). Libraries make one when they load: hast-util-from-html-isomorphic's browser
// build (`const parser = new DOMParser()` at module scope, under rehype-katex and @streamdown/math). A split module's
// native exports load such a library with its web-only ones (chatbot's components/ai-elements/message.tsx: its
// MessageResponse a web island, Message native), so without it the module threw ReferenceError at load and every
// native module importing it failed (the chat shell: "This page couldn't load"). A parse needs a DOM: it throws an error
// naming the fix. Not a global: the islands build turns a bare `DOMParser` into `__nnDOMParser` (index.js) and folds
// `typeof DOMParser` to "undefined" (compiler dom.ts STAND_INS), so a feature test (`typeof DOMParser !== "undefined"`,
// `window.DOMParser`) keeps its no-DOM path; unguarded parsing code is a web island by the DOM scan (dom.ts DOM_GLOBALS).
import { DOM_FIXES, domGap } from "../dom-errors.js";

export class DOMParser {
  parseFromString(_string, type) {
    throw domGap("next-native: DOMParser.parseFromString(…, " + JSON.stringify(String(type)) + ") needs a DOM, which native client components do not have. " + DOM_FIXES);
  }
}

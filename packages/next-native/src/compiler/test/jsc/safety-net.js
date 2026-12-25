// The island safety net (runtime/safety-net.js), on safety-net.test.ts's project: a native client component that fails
// because islands lack a browser API renders as its web island; the app's own errors stay the app's.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var web = function (rootId, name) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === K(name); }); };
var S = { errors: [], warns: [] };
var had = { islandError: __nn.islandError, warn: console.warn };
__nn.islandError = function (at, message, digest, root, global) { S.errors.push([at, message, global, digest]); return false; };
console.warn = function () { S.warns.push([].slice.call(arguments).join(" ")); return had.warn.apply(console, arguments); };
var lines = function (name) { return S.warns.filter(function (w) { return w.indexOf("client component app/" + name + ".tsx#default needs a DOM") >= 0 && w.indexOf("; safety net: ") > 0; }); };

globalThis.__scenario = [
  {
    name: "signal 1, first render (next-native's own error): it renders again as its web island, nothing reaches error.tsx",
    run: function () {
      __nnMountIsland(-1, K("gap-render"), "default", JSON.stringify({ children: "server-children" }));
      nn.check(web(-1, "gap-render") !== null, "a web island: " + JSON.stringify(nn.tree(-1)));
      nn.check(nn.text(-1).indexOf("gap-render-native") < 0, "no native render: " + nn.text(-1));
      nn.check(S.errors.length === 0, "no error.tsx / global-error.js: " + JSON.stringify(S.errors));
      nn.check(lines("gap-render").length === 1 && /renders as a web island in its spot/.test(lines("gap-render")[0]) && /document\.createElement\("table"\)|`document` is not available/.test(lines("gap-render")[0]),
        "one line with why: " + JSON.stringify(lines("gap-render")));
    },
  },
  {
    name: "signal 2 in a layout effect (an element member islands lack, read then called): server children stay, the next mount is a web island",
    run: function () {
      __nnMountIsland(-2, K("gap-read"), "default", JSON.stringify({ children: "server-children" }));
      nn.check(web(-2, "gap-read") === null && nn.text(-2).indexOf("gap-read-native") < 0, "not re-mounted (it was shown: its effects ran), its server children instead: " + JSON.stringify(nn.tree(-2)));
      nn.check(S.errors.length === 0, "no error.tsx / global-error.js: " + JSON.stringify(S.errors));
      var l = lines("gap-read");
      nn.check(l.length === 1 && /read `element\.computedStyleMap`/.test(l[0]) && /next mount renders as a web island/.test(l[0]), "why and what next: " + JSON.stringify(l));
      __nnMountIsland(-3, K("gap-read"), "default", JSON.stringify({ children: "server-children" }));
      nn.check(web(-3, "gap-read") !== null, "the next mount is its web island: " + JSON.stringify(nn.tree(-3)));
      nn.check(lines("gap-read").length === 1, "logged once per component");
    },
  },
  {
    name: "signal 2 through document-lite (ownerDocument.caretRangeFromPoint in an effect): charged to the island whose effect runs",
    run: function () {
      __nnMountIsland(-4, K("gap-doc"), "default", JSON.stringify({ children: "server-children" }));
      var l = lines("gap-doc");
      nn.check(l.length === 1 && /read `document\.caretRangeFromPoint`/.test(l[0]), "why: " + JSON.stringify(l) + " " + JSON.stringify(S.errors));
      nn.check(S.errors.length === 0, "no error.tsx / global-error.js: " + JSON.stringify(S.errors));
    },
  },
  {
    name: "the app's own error, and one that copies the old mark, stay the app's (global-error.js)",
    run: function () {
      __nnMountIsland(-5, K("app-bug"), "default", "{}");
      __nnMountIsland(-6, K("forged"), "default", "{}");
      nn.check(S.errors.length === 2 && S.errors[0][2] === true && S.errors[1][2] === true, "both global: " + JSON.stringify(S.errors));
      nn.check(lines("app-bug").length === 0 && lines("forged").length === 0, "no safety net");
      nn.check(web(-5, "app-bug") === null && web(-6, "forged") === null, "no web island");
    },
  },
  {
    name: "a feature check, then an unrelated app error in a later commit: the app's",
    run: function () {
      S.errors = [];
      __nnMountIsland(-7, K("later-bug"), "default", "{}");
      nn.check(nn.text(-7) === "ok", "renders natively: " + nn.text(-7));
    },
  },
  {
    name: "(the tap: a later native call)",
    run: function () {
      nn.tap(nn.byText(-7, "ok"));
      nn.check(S.errors.length === 1 && S.errors[0][2] === true, "global: " + JSON.stringify(S.errors));
      nn.check(lines("later-bug").length === 0, "no safety net");
    },
  },
  {
    name: "the app's own error naming an element (`\"…\" + el`: its toString, which every object has) stays the app's",
    run: function () {
      S.errors = [];
      __nnMountIsland(-8, K("str-bug"), "default", JSON.stringify({ children: "server-children" }));
      // (dev reports an effect's error twice, as it does without the element in the message)
      nn.check(S.errors.length >= 1 && S.errors.every(function (e) { return e[0] === -8 && e[2] === true && /^app bug: unexpected node/.test(e[1]); }), "global: " + JSON.stringify(S.errors));
      nn.check(lines("str-bug").length === 0, "no safety net: " + JSON.stringify(lines("str-bug")));
      __nnMountIsland(-9, K("nf-tap"), "default", "{}");
      nn.check(nn.text(-9) === "nf-tap", "renders natively: " + nn.text(-9));
    },
  },
  {
    name: "(a tap that feature-checks a member islands lack, then notFound(): Next's not-found reaches native)",
    run: function () {
      S.errors = [];
      nn.tap(nn.byText(-9, "nf-tap"));
      nn.check(S.errors.length === 1 && S.errors[0][3] === "NEXT_HTTP_ERROR_FALLBACK;404", "the 404: " + JSON.stringify(S.errors));
      nn.check(lines("nf-tap").length === 0, "no safety net: " + JSON.stringify(lines("nf-tap")));
    },
  },
  {
    name: "an unrelated TypeError after a missing method read remains visible on both mounts",
    run: function () {
      [-10, -11].forEach(function (id) {
        S.errors = [];
        __nnMountIsland(id, K("read-bug"), "default", "{}");
        nn.check(S.errors.length > 0 && S.errors.every(function (e) { return e[1] === "wrong account"; }),
          "the app error reaches native: " + JSON.stringify(S.errors));
        nn.check(!globalThis.testFeature && !lines("read-bug").length && !web(id, "read-bug"), "no web rule");
      });
    },
  },
  {
    name: "the count",
    run: function () {
      var r = JSON.parse(__nnSafetyNet());
      nn.check(r.fell.length === 3 && r.islands === 9, "3 of 9: " + JSON.stringify(r));
      __nn.islandError = had.islandError; console.warn = had.warn;
    },
  },
];

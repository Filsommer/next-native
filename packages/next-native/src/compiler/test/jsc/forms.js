// Forms and Server Actions in islands (src/compiler/test/forms/app), against a fake native host: fields typed through
// __test.setValue, form submission through __nnSubmitForm, the server faked by __fakeServer.
var M = "[project]/app/forms.tsx";
var IDS = { save: "60" + "a".repeat(40), like: "40" + "b".repeat(40), stamp: "60" + "c".repeat(40) };
var state = {};
var server = { requests: [], next: null };

/** A Flight action response: `a` is the result row. */
function respond(result, extra) {
  var body = '0:{"a":"$@1","q":"","i":false}\n1:' + JSON.stringify(result) + "\n";
  return { ok: true, result: JSON.stringify(Object.assign({ status: 200, rsc: true, body: body }, extra || {})) };
}

globalThis.__fakeServer = function (requestJSON) {
  var r = JSON.parse(requestJSON);
  server.requests.push(r);
  if (r.resolve) return { ok: true, result: JSON.stringify({ id: IDS[r.resolve.split("#")[1]] }) };
  if (server.next) { var n = server.next; server.next = null; return n; }
  if (r.id === IDS.save) {
    var title = r.body.find(function (p) { return /_title$/.test(p[0]); });
    return respond({ saved: title && title[1] });
  }
  if (r.id === IDS.like) return respond(5);
  if (r.id === IDS.stamp) return respond(JSON.parse(r.body).join(" ").replace("$D", "")); // a plain string back
  return { ok: true, result: JSON.stringify({ status: 404, notFound: true, body: "" }) };
};

function find(root, tag) { return nn.find(root, function (n) { return n.tag === tag; }); }
var lastBody = function () { return server.requests[server.requests.length - 1].body; };
var actionCalls = function () { return server.requests.filter(function (r) { return r.id; }); };

globalThis.__scenario = [
  {
    name: "web APIs: TextEncoder/TextDecoder, Blob, FormData",
    run: function () {
      var bytes = new TextEncoder().encode("héllo ✨ 😀");
      nn.check(bytes.length === 15 && new TextDecoder().decode(bytes) === "héllo ✨ 😀", "UTF-8 round trip (" + bytes.length + " bytes)");
      var d = new TextDecoder(), split = d.decode(bytes.subarray(0, 14), { stream: true }) + d.decode(bytes.subarray(14));
      nn.check(split === "héllo ✨ 😀", "streaming decode across a split 4-byte sequence");
      var f = new FormData();
      f.append("a", "1"); f.append("a", "2"); f.set("b", 3); f.append("file", new Blob(["xyz"], { type: "text/plain" }), "x.txt");
      nn.check(f.getAll("a").join() === "1,2" && f.get("b") === "3" && f.get("file").name === "x.txt" && f.get("file").size === 3, "FormData append/set/get/getAll, Blob -> File");
      f.delete("a");
      nn.check(Array.from(f.keys()).join() === "b,file", "FormData delete and iteration: " + Array.from(f.keys()).join());
      new Blob(["a", new Uint8Array([98]), new Blob(["c"])]).text().then(function (t) { state.blobText = t; });
    },
  },
  {
    name: "date and file inputs from JS: valueAsNumber/valueAsDate, files, a native file in FormData",
    run: function () {
      __nnMountIsland(-9, M, "Dates", "{}");
      nn.tap(nn.byText(-9, "dates"));
    },
  },
  {
    name: "number fields from JS: stepUp/stepDown, validity, valueAsNumber (html-elements-4)",
    run: function () {
      __nnMountIsland(-19, M, "Numbers", "{}");
      nn.tap(nn.byText(-19, "numbers"));
    },
  },
  {
    name: "after the number steps",
    run: function () {
      // Chrome 157: the same calls on the same fields; "abc" is bad input there
      // (typed: a script cannot set it), here the fake host keeps it
      var want = "2.5|2|10|1|1|1|10|20|1|2|-1|0.4|0.4|InvalidStateError|rangeUnderflow|rangeOverflow|stepMismatch|valid|rangeUnderflow|badInput|\"\"|true|1.5|1.5|\"\"|TypeError|InvalidStateError|InvalidStateError|false|1|true|false";
      nn.check(nn.text(-19).indexOf(want) >= 0, "stepUp/stepDown as Chrome's ApplyStep, validity's range/step/bad-input flags, value of bad input \"\", valueAsNumber's setter, invalid event: " + nn.text(-19));
    },
  },
  {
    name: "validity flags from native's constraint check (exact-rules)",
    run: function () {
      __nnMountIsland(-48, M, "ValidityFlags", "{}");
      nn.tap(nn.byText(-48, "flags"));
    },
  },
  {
    name: "after the flags",
    run: function () {
      var want = "true|false|false|Bitte füllen Sie dieses Feld aus.|true|false|true|false|true";
      nn.check(nn.text(-48).indexOf(want) >= 0, "the flag native names, not the message's words: " + nn.text(-48));
    },
  },
  {
    name: "custom validity and date stepping from JS (form-validity-focus)",
    run: function () {
      __test.formOps();
      __nnMountIsland(-41, M, "Validity", "{}");
      nn.tap(nn.byText(-41, "validity"));
    },
  },
  {
    name: "after the validity calls",
    run: function () {
      // Chrome 157: the same calls; checkValidity's invalid reaches React's
      // onInvalid (cancelable) before the DOM listener (not bubbling); a cancelled reportValidity shows no bubble
      var want = "false|true|true|false|Nope|true|false|false|null|TypeError|true|true|true|true|B|false|true|false|true|\"\"|2024-03-01|10:01:00|2025-W02|2024-02|InvalidStateError|react:invalid:true,listener:false,react:invalid:true,listener:false";
      nn.check(nn.text(-41).indexOf(want) >= 0, "setCustomValidity / customError / validationMessage / willValidate / invalid events / stepUp on date, time, week, month: " + nn.text(-41));
      var ops = __test.formOps();
      nn.check(ops.filter(function (o) { return o.indexOf("setCustomValidity #") === 0; }).length === 4 && ops.filter(function (o) { return o.indexOf("reportField #") === 0; }).length === 0,
        "native learns each custom error (4: t ×3, the button); the cancelled report asked for no bubble: " + ops.join(", "));
    },
  },
  {
    name: "invalid along the element path (form-validity-focus fix)",
    run: function () {
      __nnMountIsland(-43, M, "InvalidPath", "{}");
      nn.tap(nn.byText(-43, "invalid path"));
    },
  },
  {
    name: "after a field's checkValidity: the path, then native's invalid and focus events",
    run: function () {
      // Chrome 157 + React 19.3.1: the same repro
      var want = "form-react-capture,form-dom-capture,input-react,form-react,input-dom:2";
      nn.check(nn.text(-43).indexOf(want) >= 0, "checkValidity's invalid: ancestors' capture handlers and listeners, React's onInvalid along the path, no bubble phase: " + nn.text(-43));
      var forms = [], stack = [nn.tree(-43)];
      while (stack.length) { var n = stack.shift(); if (n.tag === "form") forms.push(n); stack = (n.children || []).concat(stack); }
      var input = forms[0].children[0], lone = forms[1].children[0];
      // as NNForms.validate sends it (NNDocument.dispatch: one serial, the field, then each ancestor)
      var send = function (el, path, serial, name) {
        var r = 0;
        for (var k = 0; k < path.length && !(r & 2); k++) r |= __nnDispatch(path[k].id, name || "onInvalid", JSON.stringify({ $nnTarget: el.id, $nnEvent: serial }));
        return r;
      };
      send(input, [input, forms[0]], 91001);
      var r = send(lone, [lone, forms[1]], 91002);
      nn.check((r & 4) === 4, "only an ancestor listens (onInvalidCapture preventDefault): delivered and cancelled (native shows no bubble): " + r);
      send(input, [input, forms[0]], 91003, "onFocus");
      send(input, [input, forms[0]], 91004, "onInput");
      send(input, [input, forms[0]], 91005, "onBlur");
      nn.tap(nn.byText(-43, "read"));
    },
  },
  {
    name: "after native's events",
    run: function () {
      var want = "form-react-capture,form-dom-capture,input-react,form-react,input-dom:2,only-ancestor,focus:false:true,input:false:true,blur:false:true";
      nn.check(nn.text(-43).indexOf(want) >= 0, "native's invalid runs the same path, also when only an ancestor listens; onFocus / onInput / onBlur not cancelable, bubbling (Chrome + React 19): " + nn.text(-43));
    },
  },
  {
    name: "fullscreenchange reaches document listeners (html-elements-4 fix)",
    run: function () {
      __nnMountIsland(-39, M, "Fullscreen", "{}");
      var videos = nn.tree(-39).children[0].children.filter(function (n) { return n.tag === "video"; });
      nn.check(videos.length === 2 && videos.every(function (v) { return (v.props.$events || []).indexOf("onFullscreenchange") >= 0; }),
        "every video names onFullscreenchange (native's spelling, NNIslands.dispatch: native sends it to videos nobody listens to: the document's listeners): " + JSON.stringify(videos.map(function (v) { return v.props.$events; })));
      nn.tap(nn.byText(-39, "fullscreen"));
    },
  },
  {
    name: "a native fullscreenchange at each video",
    run: function () {
      var videos = nn.tree(-39).children[0].children.filter(function (n) { return n.tag === "video"; });
      // as native's NNDocument.dispatch sends it (bubbles: a serial and the target)
      __nnDispatch(videos[0].id, "onFullscreenchange", JSON.stringify({ $nnTarget: videos[0].id, $nnEvent: 90001 }));
      __nnDispatch(videos[1].id, "onFullscreenchange", JSON.stringify({ $nnTarget: videos[1].id, $nnEvent: 90002 }));
      nn.tap(nn.byText(-39, "fullscreen"));
    },
  },
  {
    name: "after the fullscreenchanges",
    run: function () {
      // Chrome 157 (the skeptic's probe: "el,doc"; capture first, as the DOM's event path): the element's listener, the
      // document's capture listener before it and its bubbling one after, each video once
      var want = "listening,docC:fs-a:1,el:fs-a:2,doc:fs-a:3:true,docC:fs-b:1,doc:fs-b:3:true";
      nn.check(nn.text(-39).indexOf(want) >= 0, "fullscreenchange at the element, then the document's listeners: " + nn.text(-39));
    },
  },
  {
    name: "fullscreen from the controls' button: native's fullscreenchange alone (tpcr-media-fix)",
    run: function () {
      __nnMountIsland(-46, M, "FullscreenNative", "{}");
      nn.tap(nn.byText(-46, "listen"));
      var a = nn.tree(-46).children[0].children.filter(function (n) { return n.tag === "video"; })[0];
      // native presents fsn-a (AVKit's player / Android's full-screen view), then sends fullscreenchange at it
      __test.setFullscreen(a.id);
      __nnDispatch(a.id, "onFullscreenchange", JSON.stringify({ $nnTarget: a.id, $nnEvent: 90011 }));
      nn.tap(nn.byText(-46, "exit"));
    },
  },
  {
    name: "the player closes: native's fullscreenchange again",
    run: function () {
      var a = nn.tree(-46).children[0].children[0], ops = __test.formOps();
      nn.check(ops.indexOf("exitFullscreen #" + a.id) >= 0, "exitFullscreen() asked native to close fsn-a's player: " + ops.slice(-6));
      __test.setFullscreen(0);
      __nnDispatch(a.id, "onFullscreenchange", JSON.stringify({ $nnTarget: a.id, $nnEvent: 90012 }));
      nn.tap(nn.byText(-46, "exit")); // nothing in fullscreen: rejects
    },
  },
  {
    name: "webkitEnterFullscreen()",
    run: function () {
      var b = nn.tree(-46).children[0].children[1];
      nn.tap(nn.byText(-46, "webkit"));
      __test.setFullscreen(b.id); // native presents it; exitFullscreen() before its fullscreenchange arrives still closes it
      nn.tap(nn.byText(-46, "exit"));
    },
  },
  {
    name: "after the native-started fullscreens",
    run: function () {
      nn.tap(nn.byText(-46, "show"));
    },
  },
  {
    name: "fullscreenElement is the video in each (Chrome 157)",
    run: function () {
      var want = "listening,change:fsn-a,exit:ok,change:null,exit:rejected,webkit,exit:ok";
      nn.check(nn.text(-46).indexOf(want) >= 0, "document.fullscreenElement names the video native shows; exitFullscreen() closes it: " + nn.text(-46));
    },
  },
  {
    name: "text tracks from JS (html-elements-4)",
    run: function () {
      __test.setTracks(JSON.stringify([
        { kind: "subtitles", label: "English", language: "en", id: "", mode: "showing", readyState: 2, cues: 2, active: [], element: 0 },
        { kind: "subtitles", label: "Français", language: "fr", id: "", mode: "disabled", readyState: 0, cues: 0, active: [], element: 0 },
      ]), JSON.stringify([[
        { id: "", startTime: 0, endTime: 1, text: "one", line: "auto", snapToLines: true, position: "auto", size: 100, align: "center", lineAlign: "start", positionAlign: "auto" },
        { id: "intro", startTime: 1, endTime: 2.5, text: "two", line: 0, snapToLines: true, position: 10, size: 50, align: "start", lineAlign: "start", positionAlign: "auto" },
      ], []]));
      __nnMountIsland(-29, M, "Tracks", "{}");
      nn.tap(nn.byText(-29, "tracks"));
    },
  },
  {
    name: "a native cue change",
    run: function () {
      var video = nn.find(-29, function (n) { return n.tag === "video"; });
      var track = nn.find(-29, function (n) { return n.tag === "track"; });
      __test.setTracks(JSON.stringify([
        { kind: "subtitles", label: "English", language: "en", id: "", mode: "showing", readyState: 2, cues: 2, active: [1], element: track.id },
        { kind: "subtitles", label: "Français", language: "fr", id: "", mode: "disabled", readyState: 0, cues: 0, active: [], element: 0 },
      ]), JSON.stringify([[
        { id: "", startTime: 0, endTime: 1, text: "one", line: "auto", snapToLines: true, position: "auto", size: 100, align: "center", lineAlign: "start", positionAlign: "auto" },
        { id: "intro", startTime: 1, endTime: 2.5, text: "two", line: 0, snapToLines: true, position: 10, size: 50, align: "start", lineAlign: "start", positionAlign: "auto" },
      ], []]));
      __nnDispatch(video.id, "onNnCueChange", JSON.stringify({ track: 0 }));
      nn.tap(nn.byText(-29, "tracks"));
    },
  },
  {
    name: "after the text tracks",
    run: function () {
      // Chrome 157 (the probe's /captions): the same members on the same markup
      var want = "2|subtitles|English|en|showing|disabled|null|2|intro|1|2.5|start|0|true|true|true|true|2|1|2|showing|true|showing|listening,en:two,el";
      nn.check(nn.text(-29).indexOf(want) >= 0, "textTracks, TextTrack members, cues / activeCues (VTTCue), mode, the <track>'s track, cuechange at the track and its element: " + nn.text(-29));
    },
  },
  {
    name: "after the date and file reads",
    run: function () {
      var want = "1714521600000|2024-05-01T00:00:00.000Z|1706486400000|2025-01-02|1|a.txt|3|text/plain|abc|true|a.txt|abc";
      nn.check(nn.text(-9).indexOf(want) >= 0, "valueAsNumber (Chrome's numbers), the setter, input.files (one FileList), File.text() through readFile, FormData's file: " + nn.text(-9));
    },
  },
  {
    name: "controlled input: the handler's value wins",
    run: function () {
      nn.check(state.blobText === "abc", "Blob.text() of mixed parts: " + state.blobText);
      __nnMountIsland(-1, M, "Shout", "{}");
      var input = find(-1, "input");
      __test.setValue(input.id, "hey");
      __test.mutations();
      nn.check(__nnDispatch(input.id, "onChange", "{}") === 1, "onChange handled");
      nn.check(__test.mutations().indexOf('props #' + input.id + ' {"value":"HEY"}') >= 0, "e.target.value read from native; the new controlled value goes back as a prop");
    },
  },
  {
    name: "<form action> with useActionState: pending, useFormStatus, then the result",
    run: function () {
      state.editor = __nnMountIsland(-2, M, "default", "{}");
      var form = find(-2, "form"), input = find(-2, "input");
      __test.setValue(input.id, "hello");
      __test.formOps();
      var handled = __nnSubmitForm(form.id, 0, JSON.stringify([["title", "hello"]]));
      nn.check(handled === 1, "a function action is taken by JS");
      nn.check(nn.text(-2).indexOf("saving hello") >= 0 && nn.text(-2).indexOf("pending") >= 0, "pending at once: useFormStatus data and useActionState isPending: " + nn.text(-2));
      nn.check(__nnSubmitForm(find(-1, "input").id, 0, "[]") === 0, "not a form with a function action: 0 (native default)");
    },
  },
  {
    name: "after the server answered",
    run: function () {
      var call = actionCalls().pop();
      nn.check(call.id === IDS.save, "Next-Action id: " + call.id);
      var parts = call.body.map(function (p) { return p[0] + "=" + p[1]; }).join("&");
      nn.check(/_title=hello/.test(parts) && /(^|&)0=\[\{\},"\$K1"\]/.test(parts), "encodeReply multipart body (prevState, FormData): " + parts);
      nn.check(nn.text(-2).indexOf("saved:hello") >= 0 && nn.text(-2).indexOf("save") === 0, "result in state, form status idle: " + nn.text(-2));
      nn.check(__test.formOps().some(function (o) { return o.indexOf("reset #") === 0; }), "the form was reset after the action (requestFormReset)");
    },
  },
  {
    name: "direct calls: optimistic count, unused args omitted; a bound server action prop",
    run: function () {
      __nnMountIsland(-3, M, "Likes", JSON.stringify({ stamp: { $nnAction: IDS.stamp, bound: ["$D2026-01-02T03:04:05.000Z"] } }));
      nn.tap(nn.byText(-3, "likes"));
      nn.check(nn.text(-3).indexOf("likes 1") === 0, "optimistic +1 at once: " + nn.text(-3));
    },
  },
  {
    name: "after like",
    run: function () {
      nn.check(lastBody() === '["abc"]', "the id's arg mask drops the unused second argument: " + lastBody());
      nn.check(nn.text(-3).indexOf("likes 5") === 0, "server count replaces the optimistic one: " + nn.text(-3));
      nn.tap(nn.byText(-3, "stamp"));
    },
  },
  {
    name: "after stamp",
    run: function () {
      nn.check(lastBody() === '["$D2026-01-02T03:04:05.000Z","hi"]', "bound Date then the call's argument: " + lastBody());
      nn.check(nn.text(-3).indexOf("stamp 2026-01-02T03:04:05.000Z hi") >= 0, "result rendered: " + nn.text(-3));
    },
  },
  {
    name: "redirect: the island remounts",
    run: function () {
      server.next = { ok: true, result: JSON.stringify({ status: 200, rsc: true, body: "", redirect: "/done", redirectType: "push" }) };
      __nnSubmitForm(find(-2, "form").id, 0, JSON.stringify([["title", "x"]]));
    },
  },
  {
    name: "after the redirect",
    run: function () {
      nn.check(nn.text(-2).indexOf("saved:-") >= 0, "useActionState state is fresh after the redirect remount: " + nn.text(-2));
    },
  },
  {
    name: "a request that got no answer rejects as fetch() does",
    run: function () {
      __nnMountIsland(-7, M, "Failing", "{}");
      server.next = { ok: false, result: JSON.stringify({ network: "fetch", message: "Could not connect to the server." }) };
      nn.tap(nn.byText(-7, "fail"));
    },
  },
  {
    name: "after the failed request: a proxy's HTML 502",
    run: function () {
      nn.check(nn.text(-7) === "fail TypeError|Failed to fetch", "TypeError, Chrome's message: " + nn.text(-7));
      server.next = { ok: true, result: JSON.stringify({ status: 502, rsc: false, type: "text/html", body: "<html>502 Bad Gateway</html>" }) };
      nn.tap(nn.byText(-7, "fail"));
    },
  },
  {
    name: "after the HTML 502: a text/plain 500",
    run: function () {
      nn.check(nn.text(-7) === "fail Error|An unexpected response was received from the server.", "Next's words for a non-Flight answer: " + nn.text(-7));
      server.next = { ok: true, result: JSON.stringify({ status: 500, rsc: false, type: "text/plain", body: "proxy: upstream failed" }) };
      nn.tap(nn.byText(-7, "fail"));
    },
  },
  {
    name: "after the text/plain 500",
    run: function () {
      nn.check(nn.text(-7) === "fail Error|proxy: upstream failed", "a text/plain error's own text: " + nn.text(-7));
      server.next = { ok: false, result: JSON.stringify({ network: "body", message: "unexpected end of stream" }) };
      nn.tap(nn.byText(-7, "fail"));
    },
  },
  {
    name: "after a body that broke off",
    run: function () {
      nn.check(nn.text(-7) === "fail TypeError|network error", "the body reader's TypeError: " + nn.text(-7));
    },
  },
  {
    name: "an unknown action in an island nested inside an app's error boundary",
    run: function () {
      // Catcher > (server children) > Unknown: the action's 409 throws into Catcher, as Chrome's actions-unrecognized
      var inner = { $nnSlot: -31, islands: [{ at: -32, module: M, export: "Unknown", props: {} }] };
      __nnMountIsland(-30, M, "Catcher", JSON.stringify({ children: inner }));
      server.next = { ok: true, result: JSON.stringify({ status: 409, notFound: true, rsc: false, type: "text/plain", body: "Server Action unavailable." }) };
      nn.tap(nn.byText(-32, "unknown"));
    },
  },
  {
    name: "after the unknown action: the app's boundary shows it",
    run: function () {
      nn.check(nn.text(-30) === "caught UnrecognizedActionError", "Catcher's fallback: " + JSON.stringify(nn.text(-30)));
    },
  },
  {
    // AppCatcher (a layout's own boundary) > (server children: a segment with error.tsx) > RenderThrower: Next's
    // error.tsx is the closer boundary (Chrome: the segment's error.tsx); native names what lies between
    name: "an island's errors with an error.tsx between it and the app's boundary",
    run: function () {
      var asked = [], between = [], had = __nn.islandError, hadBetween = __nn.boundariesBetween, error = console.error;
      __nn.islandError = function (at, message, digest) { asked.push(at + " " + (digest || message)); return true; };
      console.error = function () {};
      var cases = [
        // [segments between, thrown kind, the app boundary takes it?]
        ["error", "", false], // a render throw: error.tsx
        ["", "", true], // nothing between: the app's boundary (actions-unrecognized's case)
        ["error", "404", true], // notFound(): error.tsx rethrows it, no not-found between
        ["404,error", "404", false], // a not-found.tsx between
        ["403", "", true], // only a forbidden fallback between: a render throw passes on
      ];
      try {
        cases.forEach(function (c, i) {
          var at = -400 - i * 3;
          __nn.boundariesBetween = function (island, above, root) { between.push(island + ">" + above); return c[0]; };
          var inner = { $nnSlot: at - 1, islands: [{ at: at - 2, module: M, export: "RenderThrower", props: c[1] ? { kind: c[1] } : {} }] };
          __nnMountIsland(at, M, "AppCatcher", JSON.stringify({ children: inner }));
          asked.length = 0;
          nn.tap(nn.byText(at - 2, "throw"));
          var caught = nn.text(at).indexOf("app caught") === 0;
          nn.check(caught === c[2], "between " + JSON.stringify(c[0]) + ", thrown " + (c[1] || "RangeError") + ": the app's boundary "
            + (c[2] ? "takes it" : "does not") + " (app: " + JSON.stringify(nn.text(at)) + ", native asked: " + JSON.stringify(asked) + ")");
          nn.check(c[2] ? asked.length === 0 : asked.length === 1 && asked[0].indexOf(String(at - 2)) === 0, "native shows the segment's boundary: " + JSON.stringify(asked));
          nn.check(between.indexOf((at - 2) + ">" + at) >= 0, "native asked for the segments between island and app boundary: " + JSON.stringify(between));
        });
      } finally { __nn.islandError = had; __nn.boundariesBetween = hadBetween; console.error = error; }
    },
  },
  {
    name: "onSubmit + preventDefault, new FormData(form)",
    run: function () {
      __nnMountIsland(-4, M, "Search", "{}");
      var form = find(-4, "form");
      nn.check(__nnDispatch(form.id, "onSubmit", "{}") === (1 | 4), "handled and defaultPrevented");
      nn.check(nn.text(-4) === "query:native", "FormData read the field through native: " + nn.text(-4));
    },
  },
  {
    name: "the element tree from an event target: closest, parentElement, querySelector, matches, getAttribute",
    run: function () {
      __nnMountIsland(-5, M, "Addon", "{}");
      var addon = nn.find(-5, function (n) { return n.props["data-slot"] === "addon"; });
      var span = find(-5, "span");
      __nnDispatch(addon.id, "onClick", JSON.stringify({ $nnTarget: span.id }));
      nn.check(nn.text(-5).indexOf("sendtrue,true,note,true,Send,,true,2") === 0, "a tap on the addon's button (shadcn's InputGroupAddon): " + nn.text(-5));
    },
  },
  {
    name: "children and setAttribute on a ref (base-ui-docs' table cells): attributes reach native as props",
    run: function () {
      __nnMountIsland(-6, M, "RefCell", "{}");
      nn.check(nn.text(-6).indexOf("2,inner,I,true,,true,cell wide") >= 0, "children, first/last element child, the attributes set: " + nn.text(-6));
      var cell = find(-6, "section");
      nn.check(cell.props["data-scrollable"] === "" && cell.props.className === "cell wide", "native has them: " + JSON.stringify(cell.props));
      __nnDispatch(find(-6, "button").id, "onClick", "{}");
      cell = find(-6, "section");
      nn.check(!("data-scrollable" in cell.props) && nn.text(-6).indexOf("false") >= 0, "removeAttribute: " + JSON.stringify(cell.props));
    },
  },
  {
    name: "el.click() (juno-gap-file-input-click): a tap's click and activation natively, inside a tap's own onClick",
    run: function () {
      __nnMountIsland(-61, M, "Clicks", "{}");
      __test.formOps();
      var byId = function (id) { return nn.find(-61, function (n) { return n.props.id === id; }).id; };
      __test.click(byId("go")); // a native tap on the button (bubbling to #outer)
      var log = globalThis.__clicks.join(","), ops = __test.formOps().join(",");
      // Chrome 157 (the same component): go, the file input's click (a bubbling, cancelable click; its chooser opens), the
      // checkbox's prevented one, the div's click once (click in progress), nothing for the disabled button, then the
      // tap's own click reaches #outer once
      var want = "go,file:click:true:true,outer:f,box,outer:c,div,outer:d,end,outer:go";
      nn.check(log === want, "click() runs React's handlers and the bubbling, once each: " + log + " (Chrome: " + want + ")");
      var wantOps = "click #" + byId("f") + ",activate #" + byId("f") + ",click #" + byId("c") + ",prevented #" + byId("c") + ",click #" + byId("d")
        + ",activate #" + byId("d") + ",click #" + byId("x") + ",disabled #" + byId("x") + ",activate #" + byId("go");
      nn.check(ops === wantOps, "native ran each click's activation unless prevented, the inner div.click() (in progress) asked native nothing: " + ops + " (want " + wantOps + ")");
    },
  },
  {
    name: "el.click() in a mount effect",
    run: function () {
      __nnMountIsland(-62, M, "ClickOnMount", "{}");
    },
  },
  {
    name: "after the mount effect's click",
    run: function () { nn.check(nn.text(-62) === "clicked", "the effect's click ran onClick and its update committed: " + nn.text(-62)); },
  },
  {
    name: "el.click() inside a tap's handler: the state set before, inside and after it commits",
    run: function () {
      __nnMountIsland(-63, M, "ClickState", "{}");
      __test.click(nn.find(-63, function (n) { return n.tag === "button"; }).id);
    },
  },
  {
    name: "after the stateful click",
    run: function () {
      var p = nn.find(-63, function (n) { return n.tag === "p"; });
      nn.check(nn.text(p) === "run,box,wrap,after false,wrap", "every update commits: " + nn.text(p) + " (the fake host does not toggle; Chrome: run,box,wrap,after true,wrap)");
    },
  },
  {
    name: "a native submit's SubmitEvent.submitter (the probe's Run submit: Chrome 157 submit:sb)",
    run: function () {
      __nnMountIsland(-64, M, "SubmitWho", "{}");
      __nnDispatch(find(-64, "form").id, "onSubmit", JSON.stringify({ submitter: find(-64, "button").id }));
      nn.check(nn.text(-64).indexOf("who") >= 0, "submitter is the button: " + nn.text(-64));
    },
  },
];

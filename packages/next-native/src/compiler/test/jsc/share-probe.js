// Web Share observations (navigator.share / canShare with files), one case at a time, the same in every engine: Chrome
// on Android (recorded in share-chrome.json: each case one CDP
// evaluate, `gesture` ones with a user gesture; a sheet left open is dismissed with Back), JavaScriptCore with the iOS
// natives (share.js; a tap before each `gesture` case; a `via` case's input sent as native sends it). `__shareCase(i)` sets `__shareOut[i]`: a value's JSON, "Name:
// message" of an exception or a rejection, "pending" while a share waits (Chrome: the sheet is up), "resolved".
var F = function (parts, name, type) { return new File(parts, name, type === undefined ? undefined : { type: type }); };
globalThis.__shareCases = [
  // canShare: no gesture needed
  { code: "navigator.canShare()" },
  { code: "navigator.canShare({})" },
  { code: "navigator.canShare({ files: [] })" },
  { code: "navigator.canShare({ files: [], text: 'x' })" },
  { code: "navigator.canShare({ files: [png()] })" },
  { code: "navigator.canShare({ files: [png(), pdf(), png()] })" },
  { code: "navigator.canShare({ files: [F(['MZ'], 'setup.exe', 'application/x-msdownload')] })" },
  { code: "navigator.canShare({ files: [F(['x'], 'a.png')] })" },
  { code: "navigator.canShare({ files: eleven() })" },
  { code: "navigator.canShare({ files: [new Blob(['x'], { type: 'image/png' })] })" },
  { code: "navigator.canShare({ files: 'a.png' })" },
  { code: "navigator.canShare({ files: null })" },
  { code: "navigator.canShare(5)" },
  { code: "navigator.canShare({ url: 'mailto:a@b.c' })" },
  { code: "navigator.canShare({ url: '/x' })" },
  { code: "navigator.canShare({ url: 'http://[bad' })" },
  { code: "navigator.canShare({ title: undefined })" },
  { code: "navigator.canShare({ title: null })" },
  // share without a gesture: the WebIDL conversion first, then the gesture
  { code: "navigator.share({ text: 'x' })" },
  { code: "navigator.share({ files: [new Blob(['x'])] })" },
  // share with a gesture: Chrome's checks and allow-list
  { gesture: true, code: "navigator.share({})" },
  { gesture: true, code: "navigator.share({ files: [] })" },
  { gesture: true, code: "navigator.share({ files: [png()], url: 'mailto:a@b.c' })" },
  { gesture: true, code: "navigator.share({ files: [F(['MZ'], 'setup.exe', 'application/x-msdownload')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'a.png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'a.zip', 'application/zip')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'a.png', 'image/png; q=1')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'noext', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], ' a.png', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'a.png.', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'a..b.png', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], '..', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], '', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: eleven() })" },
  { gesture: true, code: "navigator.share({ files: [F([new Uint8Array(50 * 1024 * 1024 + 1)], 'big.png', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ title: 'x'.repeat(16 * 1024 + 1) })" },
  { gesture: true, code: "(navigator.share({ text: 'a' }), navigator.share({ text: 'b' }))" },
  // shares that reach the sheet
  { gesture: true, code: "navigator.share({ files: [png()] })" },
  { gesture: true, code: "navigator.share({ files: [png(), pdf()], title: 'T', text: 't', url: '/x' })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'A.PNG', 'IMAGE/PNG')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'a.png', 'image/jpeg')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['x'], 'dir/a.png', 'image/png')] })" },
  { gesture: true, code: "navigator.share({ files: [F(['c'], 'clip.webm', 'video/webm'), F(['a'], 'note.txt', 'text/plain')] })" },
  // run by the input's own event, on an element with no tap listener (#share-form's submit listener, #share-box's change
  // one: a tap on the submit button / the checkbox) or by a script's (no gesture: el.click(), form.requestSubmit())
  { via: "submit", code: "navigator.share({ text: 'from a submit' })" },
  { via: "change", code: "navigator.share({ text: 'from a change' })" },
  { via: "click", code: "navigator.share({ text: 'after click()' })" },
  { via: "requestSubmit", code: "navigator.share({ text: 'from requestSubmit()' })" },
];
// the case the next submit / change of #share-form / #share-box runs (their listeners call __shareRun)
globalThis.__shareNext = null;
globalThis.__shareRun = function () { var i = __shareNext; __shareNext = null; if (i != null) __shareCase(i); };
// a scripted `via` case, the same in both engines (the driver taps for "submit" / "change", then calls __shareRun's case)
globalThis.__shareScripted = function (i) {
  var via = __shareCases[i].via, doc = globalThis.document || globalThis.__nnDocument; // (islands' document: unbundled code)
  if (via === "click") { doc.getElementById("share-box").click(); __shareCase(i); }
  else if (via === "requestSubmit") { __shareNext = i; doc.getElementById("share-form").requestSubmit(); __shareNext = null; }
};
globalThis.__shareOut = {};
globalThis.__shareCase = function (i) {
  var png = function () { return F(["PNG"], "photo.png", "image/png"); };
  var pdf = function () { return F(["%PDF"], "doc.pdf", "application/pdf"); };
  var eleven = function () { var a = []; for (var k = 0; k < 11; k++) a.push(F(["x"], "p" + k + ".png", "image/png")); return a; };
  var err = function (e) { return e && e.name ? e.name + ": " + e.message : String(e); };
  var r;
  try { r = new Function("F", "png", "pdf", "eleven", "return " + __shareCases[i].code)(F, png, pdf, eleven); } catch (e) { __shareOut[i] = err(e); return; }
  if (r && typeof r.then === "function") {
    __shareOut[i] = "pending";
    r.then(function (v) { __shareOut[i] = v === undefined ? "resolved" : "resolved " + JSON.stringify(v); }, function (e) { __shareOut[i] = err(e); });
  } else __shareOut[i] = r === undefined ? "undefined" : JSON.stringify(r);
};

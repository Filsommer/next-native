// BarcodeDetector + createImageBitmap (src/runtime/web/barcode.js) over a fake decoder (`__fakeBarcode`, the harness's
// __nnWeb.barcode) and a fake image loader (__nnWeb.imageSize). Expected values: Chrome 158 on macOS over the same
// calls ( `cases`): messages, the DetectedBarcode dictionary's shape.
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var B = { formats: "aztec,code_128,qr_code", calls: [], pending: [] };
globalThis.__fakeBarcode = function (op, json, bytes, id) {
  if (op === "formats") return B.formats;
  B.calls.push({ op: op, json: JSON.parse(json), bytes: bytes ? Array.from(bytes) : null });
  B.pending.push(id);
};
__nnWeb.imageSize = function (src, id) { B.sizes = (B.sizes || []).concat([src]); setTimeout(function () { __nnWebResolve(id, src.indexOf("broken") >= 0 ? "EncodingError" : null, "400 300"); }, 0); };
var answer = function (error, value) { __nnWebResolve(B.pending.shift(), error, value); };
var S = {};
var settle = function (tag, p) { p.then(function (v) { S[tag] = { ok: v }; }, function (e) { S[tag] = { err: e.name + ": " + e.message }; }); };
var plain = function (list) {
  return list.map(function (b) {
    return { keys: Object.keys(b), box: [b.boundingBox.x, b.boundingBox.y, b.boundingBox.width, b.boundingBox.height, b.boundingBox.right, b.boundingBox.bottom],
      tag: Object.prototype.toString.call(b.boundingBox), corners: b.cornerPoints, format: b.format, rawValue: b.rawValue };
  });
};
var C = "TypeError: Failed to construct 'BarcodeDetector': ";
var D = "Failed to execute 'detect' on 'BarcodeDetector': ";
var ONE = JSON.stringify([{ v: "https://example.com", f: "qr_code", b: [32, 32, 232, 232], c: [32, 32, 264, 32, 264, 264, 32, 264] }]);

globalThis.__scenario = [
  {
    name: "barcode: the interface, the constructor's checks",
    run() {
      check("BarcodeDetector" in globalThis && typeof createImageBitmap === "function" && typeof ImageBitmap === "function", "the globals");
      var d = new BarcodeDetector();
      same(Object.prototype.toString.call(d), "[object BarcodeDetector]", "toString tag");
      same(Object.getOwnPropertyNames(BarcodeDetector.prototype).sort(), ["constructor", "detect"], "prototype (Chrome: detect, constructor)");
      same([BarcodeDetector.length, BarcodeDetector.prototype.detect.length], [0, 1], "lengths");
      var thrown = function (f) { try { f(); return "none"; } catch (e) { return e.name + ": " + e.message; } };
      same(thrown(function () { new BarcodeDetector({ formats: [] }); }), C + "Hint option provided, but is empty.", "empty formats");
      same(thrown(function () { new BarcodeDetector({ formats: ["unknown"] }); }), C + "Hint option provided, but is empty.", "unknown");
      same(thrown(function () { new BarcodeDetector({ formats: ["qr"] }); }), C + "Failed to read the 'formats' property from 'BarcodeDetectorOptions': The provided value 'qr' is not a valid enum value of type BarcodeFormat.", "bad enum");
      same(thrown(function () { new BarcodeDetector({ formats: ["maxi_code"] }); }), C + "Failed to read the 'formats' property from 'BarcodeDetectorOptions': The provided value 'maxi_code' is not a valid enum value of type BarcodeFormat.", "not an enum value");
      same(thrown(function () { new BarcodeDetector({ formats: "qr_code" }); }), C + "Failed to read the 'formats' property from 'BarcodeDetectorOptions': The provided value cannot be converted to a sequence.", "a string");
      same(thrown(function () { new BarcodeDetector(null); }), "none", "null options");
      settle("supported", BarcodeDetector.getSupportedFormats());
      settle("noArg", d.detect());
      settle("nullArg", d.detect(null));
      settle("string", d.detect("x"));
      settle("emptyImage", d.detect(new Image()));
      settle("video", d.detect({ localName: "video" }));
    },
  },
  {
    name: "barcode: detect's argument errors (Chrome's words), a Blob goes to the decoder",
    run() {
      same(S.supported, { ok: ["aztec", "code_128", "qr_code"] }, "getSupportedFormats: the native list");
      same(S.noArg.err, "TypeError: " + D + "1 argument required, but only 0 present.", "no argument");
      var type = "TypeError: " + D + "The provided value is not of type '(Blob or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or ImageData or OffscreenCanvas or SVGImageElement or VideoFrame)'.";
      same([S.nullArg.err, S.string.err], [type, type], "null, a string");
      same(S.emptyImage.err, "InvalidStateError: " + D + "Failed to load or decode HTMLImageElement.", "an <img> without a source");
      same(S.video.err, "NotSupportedError: " + D + "Unsupported source.", "a video: no frames natively");
      same(B.calls, [], "nothing reached the decoder");
      settle("blob", new BarcodeDetector({ formats: ["qr_code", "ean_13", "qr_code"] }).detect(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })));
      same(B.calls[0], { op: "detect", json: { formats: ["qr_code", "ean_13"] }, bytes: [1, 2, 3] }, "the Blob's bytes, the formats once each");
      answer(null, ONE);
    },
  },
  {
    name: "barcode: DetectedBarcode as Chrome's; an <img>'s source; a failure",
    run() {
      same(plain(S.blob.ok), [{ keys: ["boundingBox", "cornerPoints", "format", "rawValue"], box: [32, 32, 232, 232, 264, 264], tag: "[object DOMRectReadOnly]",
        corners: [{ x: 32, y: 32 }, { x: 264, y: 32 }, { x: 264, y: 264 }, { x: 32, y: 264 }], format: "qr_code", rawValue: "https://example.com" }], "the dictionary");
      var img = new Image();
      img.src = "/codes/a.png";
      settle("img", new BarcodeDetector().detect(img));
      same(B.calls[1].json, { url: "/codes/a.png", formats: [] }, "an <img>: its src, root-relative (the app's files)");
      answer(null, "[]");
      var far = new Image();
      far.src = "https://cdn.example/x.jpg";
      settle("broken", new BarcodeDetector().detect(far));
      same(B.calls[2].json.url, "https://cdn.example/x.jpg", "another origin's: absolute");
      answer("InvalidStateError", "barcode");
      settle("bad", new BarcodeDetector().detect(new Blob(["hello"])));
      answer("InvalidStateError", "barcode");
    },
  },
  {
    name: "barcode: createImageBitmap, a crop and a resize apply to the coordinates; close() detaches",
    run() {
      same(S.img, { ok: [] }, "no code");
      same(S.broken.err, "InvalidStateError: " + D + "Failed to load or decode HTMLImageElement.", "an <img> that does not load");
      same(S.bad.err, "InvalidStateError: " + D + "The source image could not be decoded.", "a Blob that is no picture");
      settle("bitmap", createImageBitmap(new Blob([new Uint8Array([9])], { type: "image/jpeg" })));
      settle("cropped", createImageBitmap(new Blob([new Uint8Array([9])]), 100, 50, 200, 100, { resizeWidth: 100 }));
      settle("zero", createImageBitmap(new Blob([]), 0, 0, 0, 10));
      settle("arity", createImageBitmap(new Blob([]), 1, 2));
    },
  },
  {
    name: "barcode: detect over the bitmaps",
    run() {
      check(S.bitmap.ok instanceof ImageBitmap, "an ImageBitmap");
      same([S.bitmap.ok.width, S.bitmap.ok.height], [400, 300], "its size: the picture's");
      same([S.cropped.ok.width, S.cropped.ok.height], [100, 50], "cropped 200 x 100, resized to width 100");
      same(S.zero.err, "RangeError: Failed to execute 'createImageBitmap' on 'Window': The crop rect width is 0.", "a zero crop");
      same(S.arity.err, "TypeError: Failed to execute 'createImageBitmap' on 'Window': Valid arities are: [1, 2, 5, 6], but 3 arguments provided.", "arity");
      var n = B.calls.length;
      settle("onCropped", new BarcodeDetector().detect(S.cropped.ok));
      same(B.calls[n].json, { crop: [100, 50, 200, 100], formats: [] }, "the crop goes to the decoder in the picture's pixels");
      answer(null, JSON.stringify([{ v: "x", f: "qr_code", b: [10, 20, 40, 60], c: [10, 20, 50, 20, 50, 80, 10, 80] }]));
      S.bitmap.ok.close();
      same([S.bitmap.ok.width, S.bitmap.ok.height], [0, 0], "closed: 0 x 0");
      settle("closed", new BarcodeDetector().detect(S.bitmap.ok));
    },
  },
  {
    name: "barcode: coordinates scaled; a detached bitmap; no decoder in the shell",
    run() {
      same(plain(S.onCropped.ok)[0].box.slice(0, 4), [5, 10, 20, 30], "half size: the bitmap's pixels");
      same(S.closed.err, "InvalidStateError: " + D + "The image source is detached.", "closed");
      B.formats = "";
      settle("none", BarcodeDetector.getSupportedFormats());
      settle("unavailable", new BarcodeDetector().detect(new Blob([new Uint8Array([1])])));
    },
  },
  {
    name: "barcode: without a decoder (an Android release that never named it): Chrome without its service",
    run() {
      same(S.none, { ok: [] }, "no formats");
      same(S.unavailable.err, "NotSupportedError: Barcode detection service unavailable.", "detect rejects");
    },
  },
];

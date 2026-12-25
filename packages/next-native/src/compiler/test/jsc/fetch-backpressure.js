// stability-native ios §10: a fetch body read chunk by chunk (a stream's reader) that nobody reads for 4 s stops near
// 1 MiB in the native (NNWebFetch.highWater: the task suspended; the chunks URLSession had already queued for its
// delegate still come: up to +0.45 MiB seen under load, so the bound checked is 2 MiB; 20 MiB before); reading it all
// then yields every byte intact; a whole-body read (arrayBuffer) never stops. The server streams 20 MiB as its socket
// takes them.
var got = {};
const MiB = 1048576;
function intact(bytes, offset) {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== (offset + i) % 251) return false;
  return true;
}
globalThis.__scenario = [{ name: "unread", run() {
  fetch("/big?mb=20&id=a").then((r) => { got.reader = r.body.getReader(); });
}, drain: 4000 }, { name: "sent", run() {
  fetch("/big-sent?id=a").then((r) => r.json()).then((j) => { got.sent = j.sent; });
}, drain: function () { return got.sent !== undefined; } }, { name: "read", run() {
  (async () => {
    let total = 0, ok = true, first = -1;
    for (;;) {
      const { value, done } = await got.reader.read();
      if (done) break;
      if (first < 0) first = value.length;
      ok = ok && intact(value, total);
      total += value.length;
    }
    Object.assign(got, { first, total, ok });
  })().catch((e) => { got.total = -1; got.error = String(e); });
}, drain: function () { return got.total !== undefined; } }, { name: "whole", run() {
  fetch("/big?mb=20").then((r) => r.arrayBuffer()).then((b) => { got.wholeOk = intact(new Uint8Array(b), 0); got.whole = b.byteLength; }, (e) => { got.whole = -1; });
}, drain: function () { return got.whole !== undefined; } }, { name: "result", run() {
  nn.check(got.first >= MiB && got.first <= 2 * MiB, "an unread body stops near 1 MiB buffered natively: the first read got " + got.first + " bytes (the server had sent " + got.sent + ")");
  nn.check(got.total === 20 * MiB && got.ok === true, "reading it all yields every byte intact: " + got.total + " bytes, intact " + got.ok + (got.error ? " " + got.error : ""));
  nn.check(got.whole === 20 * MiB && got.wholeOk === true, "a whole-body read (arrayBuffer) gets every byte: " + got.whole + ", intact " + got.wholeOk);
} }];

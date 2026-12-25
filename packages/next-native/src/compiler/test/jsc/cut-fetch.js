// ai-sdk-chat-video: a streamed body whose connection is reset before its end fails the reader and text() with Chrome's
// TypeError "network error" (Chrome 157), not the native message (iOS "The network connection was lost.", Android
// "java.io.EOFException"): the AI SDK's useChat tells a network disconnect (resumable) from other errors by that message
// (TypeError with "network" / "fetch" / "load failed"). (A socket closed without the terminating chunk, /sse-cut without
// `reset`, ends quietly in URLSession over HTTP/1.1: not checked here; report §5.)
var got = [];
async function reader(url) {
  const r = (await fetch(url)).body.getReader(), d = new TextDecoder();
  let s = "";
  for (;;) {
    const { value, done } = await r.read();
    if (done) return s;
    s += d.decode(value, { stream: true });
  }
}
const out = (tag) => [(t) => got.push(tag + " done " + JSON.stringify(t)), (e) => got.push(tag + " " + (e instanceof TypeError ? "TypeError" : String(e && e.name)) + ": " + e.message)];
globalThis.__scenario = [{ name: "cut", run() {
  reader("/sse-cut?reset").then(...out("reader"));
  fetch("/sse-cut?reset").then((r) => r.text()).then(...out("text"));
  const t0 = Date.now();
  (function keep() { if (got.length < 2 && Date.now() - t0 < 8000) setTimeout(keep, 200); })();
} }, { name: "result", run() {
  nn.check(got.sort().join("|") === "reader TypeError: network error|text TypeError: network error", "a body cut mid-stream fails with TypeError: network error: " + JSON.stringify(got));
} }];

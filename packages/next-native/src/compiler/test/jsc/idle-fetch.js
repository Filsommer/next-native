// fetch-idle-timeout: a response body quiet for 61.5 s (past URLSession's 60 s default idle timeout, which plain fetch
// kept until then) read by text() and by getReader(): both complete, as in Chrome 157 (no idle timeout between body
// bytes). The run needs NN_DRAIN_MS ≥ 70000 (web.test.ts).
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
globalThis.__scenario = [{ name: "idle", run() {
  fetch("/sse-idle?ms=61500").then((r) => r.text()).then((t) => got.push("text " + JSON.stringify(t)), (e) => got.push("text error " + e));
  reader("/sse-idle?ms=61500").then((t) => got.push("reader " + JSON.stringify(t)), (e) => got.push("reader error " + e));
  const t0 = Date.now();
  (function keep() { if (got.length < 2 && Date.now() - t0 < 70000) setTimeout(keep, 500); })();
} }, { name: "result", run() {
  const want = JSON.stringify(": open\n\ndata: late\n\n");
  nn.check(got.sort().join("|") === `reader ${want}|text ${want}`, "a body quiet for 61.5 s completes by text() and getReader(): " + JSON.stringify(got));
} }];

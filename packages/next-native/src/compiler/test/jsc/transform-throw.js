// ai-sdk-chat-video: an exception thrown in a TransformStream's transform errors its readable side too (Streams §6.4
// TransformStreamError), so a reader at the end of a pipeThrough chain fails instead of waiting forever. The AI SDK's
// useChat parses a reply through such a chain and throws on the stream's `error` event: before, a mid-stream model error
// left the chat "streaming" for good on both platforms (Chrome shows the error).
var got = [];
globalThis.__scenario = [{ name: "ts", run() {
  const src = new ReadableStream({ start(c) { c.enqueue("a"); c.enqueue("boom"); c.enqueue("c"); c.close(); } });
  const t = new TransformStream({ transform(ch, c) { if (ch === "boom") throw new Error("thrown in transform"); c.enqueue(ch); } });
  const r = src.pipeThrough(t).getReader();
  (async () => { try { for (;;) { const { value, done } = await r.read(); if (done) { got.push("done"); return; } got.push(value); } } catch (e) { got.push("error " + e.message); } })();
  const t0 = Date.now();
  (function keep() { if (!got.some((g) => g === "done" || g.startsWith("error")) && Date.now() - t0 < 3000) setTimeout(keep, 50); })();
} }, { name: "result", run() { nn.check(got.join("|") === "a|error thrown in transform", "transform throw errors the pipe: " + JSON.stringify(got)); } }];

// ReadableStream with a default reader (Streams Standard): underlying sources with start/pull/cancel, queuing by
// chunk count, tee, async iteration and ReadableStream.from. Response bodies from native are pull-based sources, so a
// consumer that reads slowly is a native buffer, not a JS one. No byte streams/BYOB readers.
// WritableStream, TransformStream, pipeTo/pipeThrough and TextDecoderStream/TextEncoderStream as the AI SDK's chat
// transport uses them (`body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())`, a class
// that extends TransformStream at module load): writes run one at a time in order; no backpressure beyond that (a
// transform's output queues until read).
const internals = new WeakMap(); // stream -> state

export class ReadableStream {
  constructor(source = {}, strategy = {}) {
    const s = {
      state: "readable", queue: [], reads: [], reader: null, error: undefined, source,
      hwm: strategy.highWaterMark ?? 1, started: false, pulling: false, pullAgain: false, closeRequested: false, disturbed: false,
      closed: null, // the reader's closed promise resolvers
    };
    internals.set(this, s);
    s.controller = new ReadableStreamDefaultController(s);
    const start = source.start ? source.start(s.controller) : undefined;
    Promise.resolve(start).then(() => { s.started = true; pullIfNeeded(s); }, (e) => fail(s, e));
  }
  get locked() { return internals.get(this).reader !== null; }
  cancel(reason) {
    return this.locked ? Promise.reject(new TypeError("Cannot cancel a locked stream")) : cancel(internals.get(this), reason);
  }
  getReader(options) {
    if (options?.mode === "byob") throw new TypeError("BYOB readers are not supported");
    return new ReadableStreamDefaultReader(this);
  }
  tee() {
    const reader = this.getReader();
    const branches = [], canceled = [false, false], reasons = [];
    let reading = false, resolveCancel;
    const cancelled = new Promise((r) => (resolveCancel = r));
    const each = (fn) => branches.forEach((c, i) => { if (!canceled[i]) try { fn(c); } catch { /* branch already closed */ } });
    const pull = () => {
      if (reading) return;
      reading = true;
      reader.read().then(({ value, done }) => {
        reading = false;
        if (done) { each((c) => c.close()); resolveCancel(); } else each((c) => c.enqueue(value));
      }, (e) => { each((c) => c.error(e)); resolveCancel(); });
    };
    const branch = (i) => new ReadableStream({
      start: (c) => { branches[i] = c; },
      pull,
      cancel: (reason) => {
        canceled[i] = true;
        reasons[i] = reason;
        if (canceled[0] && canceled[1]) resolveCancel(reader.cancel(reasons));
        return cancelled;
      },
    }, { highWaterMark: 0 });
    return [branch(0), branch(1)];
  }
  async *values({ preventCancel = false } = {}) {
    const reader = this.getReader();
    let finished = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { finished = true; return; }
        yield value;
      }
    } finally {
      if (!finished && !preventCancel) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  [Symbol.asyncIterator](options) { return this.values(options); }
  get [Symbol.toStringTag]() { return "ReadableStream"; }

  async pipeTo(dest, { preventClose = false, preventAbort = false, preventCancel = false, signal } = {}) {
    const reader = this.getReader();
    const writer = dest.getWriter();
    // an abort ends the pipe where it is: the destination aborted and the source cancelled with the signal's reason
    let aborted;
    const abort = new Promise((_, reject) => { aborted = () => reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError")); });
    abort.catch(() => {});
    signal?.addEventListener?.("abort", aborted);
    try {
      if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
      for (;;) {
        const { value, done } = await (signal ? Promise.race([reader.read(), abort]) : reader.read());
        if (done) break;
        await (signal ? Promise.race([writer.write(value), abort]) : writer.write(value));
      }
      if (!preventClose) await writer.close();
    } catch (e) {
      if (!preventAbort) await writer.abort(e).catch(() => {});
      if (!preventCancel) await reader.cancel(e).catch(() => {});
      throw e;
    } finally {
      signal?.removeEventListener?.("abort", aborted);
      reader.releaseLock();
      writer.releaseLock();
    }
  }
  pipeThrough({ writable, readable }, options) {
    this.pipeTo(writable, options).catch(() => {});
    return readable;
  }

  static from(iterable) {
    const it = iterable[Symbol.asyncIterator] ? iterable[Symbol.asyncIterator]() : iterable[Symbol.iterator]();
    return new ReadableStream({
      async pull(c) {
        const { value, done } = await it.next();
        if (done) c.close(); else c.enqueue(await value);
      },
      async cancel(reason) { await it.return?.(reason); },
    }, { highWaterMark: 0 });
  }
}

/** Has the stream been read from or cancelled (a Body built on it is then unusable)? */
export const isDisturbed = (stream) => internals.get(stream).disturbed;

/** Every chunk of the stream, as one Uint8Array. */
export async function readAllBytes(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Received non-Uint8Array chunk");
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  if (chunks.length === 1) return chunks[0].slice(); // tee branches share chunks
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

class ReadableStreamDefaultController {
  #s;
  constructor(s) { this.#s = s; }
  get desiredSize() {
    const s = this.#s;
    return s.state === "errored" ? null : s.state === "closed" ? 0 : s.hwm - s.queue.length;
  }
  enqueue(chunk) {
    const s = this.#s;
    if (s.closeRequested || s.state !== "readable") throw new TypeError("Cannot enqueue into a closed stream");
    if (s.reads.length) s.reads.shift().resolve({ value: chunk, done: false });
    else s.queue.push(chunk);
    pullIfNeeded(s);
  }
  close() {
    const s = this.#s;
    if (s.closeRequested || s.state !== "readable") throw new TypeError("The stream is already closing");
    s.closeRequested = true;
    if (s.queue.length === 0) finish(s);
  }
  error(e) { if (this.#s.state === "readable") fail(this.#s, e); }
}

class ReadableStreamDefaultReader {
  #s;
  #closed;
  constructor(stream) {
    const s = internals.get(stream);
    if (!s) throw new TypeError("Not a ReadableStream");
    if (s.reader) throw new TypeError("ReadableStreamDefaultReader constructor can only accept readable streams that are not yet locked to a reader");
    s.reader = this;
    this.#s = s;
    this.#closed = new Promise((resolve, reject) => { s.closed = { resolve, reject }; });
    this.#closed.catch(() => {});
    if (s.state === "closed") s.closed.resolve();
    else if (s.state === "errored") s.closed.reject(s.error);
  }
  get closed() { return this.#closed; }
  read() {
    const s = this.#s;
    if (!s) return Promise.reject(new TypeError("This reader has been released"));
    s.disturbed = true;
    if (s.queue.length) {
      const value = s.queue.shift();
      if (s.closeRequested && s.queue.length === 0) finish(s);
      else pullIfNeeded(s);
      return Promise.resolve({ value, done: false });
    }
    if (s.state === "closed") return Promise.resolve({ value: undefined, done: true });
    if (s.state === "errored") return Promise.reject(s.error);
    return new Promise((resolve, reject) => {
      s.reads.push({ resolve, reject });
      pullIfNeeded(s);
    });
  }
  releaseLock() {
    const s = this.#s;
    if (!s) return;
    const released = new TypeError("This reader has been released");
    for (const r of s.reads) r.reject(released);
    s.reads = [];
    s.closed?.reject(released);
    s.reader = null;
    s.closed = null;
    this.#s = null;
  }
  cancel(reason) {
    return this.#s ? cancel(this.#s, reason) : Promise.reject(new TypeError("This reader has been released"));
  }
  get [Symbol.toStringTag]() { return "ReadableStreamDefaultReader"; }
}

function pullIfNeeded(s) {
  if (!s.started || s.state !== "readable" || s.closeRequested || !s.source.pull) return;
  if (s.reads.length === 0 && s.queue.length >= s.hwm) return;
  if (s.pulling) { s.pullAgain = true; return; }
  s.pulling = true;
  let result;
  try { result = s.source.pull(s.controller); } catch (e) { return fail(s, e); }
  Promise.resolve(result).then(() => {
    s.pulling = false;
    if (s.pullAgain) { s.pullAgain = false; pullIfNeeded(s); }
  }, (e) => fail(s, e));
}

function finish(s) {
  s.state = "closed";
  for (const r of s.reads) r.resolve({ value: undefined, done: true });
  s.reads = [];
  s.closed?.resolve();
}

function fail(s, e) {
  if (s.state !== "readable") return;
  s.state = "errored";
  s.error = e;
  s.queue = [];
  for (const r of s.reads) r.reject(e);
  s.reads = [];
  s.closed?.reject(e);
}

function cancel(s, reason) {
  s.disturbed = true;
  if (s.state === "closed") return Promise.resolve();
  if (s.state === "errored") return Promise.reject(s.error);
  s.queue = [];
  finish(s);
  return Promise.resolve(s.source.cancel?.(reason)).then(() => undefined);
}

export class WritableStream {
  #s;
  constructor(sink = {}, strategy = {}) {
    const s = this.#s = { state: "writable", sink, error: undefined, writer: null, hwm: strategy.highWaterMark ?? 1, pending: 0 };
    // (a failed write errors a closing stream too: close() then rejects and so does writer.closed, as Chrome's)
    s.controller = { signal: new AbortController().signal, error: (e) => { if (s.state === "writable" || s.state === "closing") { s.state = "errored"; s.error = e; } } };
    s.tail = Promise.resolve(sink.start ? sink.start(s.controller) : undefined);
    s.tail.catch((e) => s.controller.error(e));
  }
  get locked() { return this.#s.writer !== null; }
  getWriter() {
    if (this.#s.writer) throw new TypeError("WritableStream is locked");
    return (this.#s.writer = new WritableStreamDefaultWriter(this.#s));
  }
  abort(reason) { return this.locked ? Promise.reject(new TypeError("Cannot abort a locked stream")) : abortSink(this.#s, reason); }
  close() { return this.locked ? Promise.reject(new TypeError("Cannot close a locked stream")) : closeSink(this.#s); }
  get [Symbol.toStringTag]() { return "WritableStream"; }
}

// each operation runs after the previous one settled; an error leaves the stream errored
const queueOp = (s, op) => {
  if (s.state === "errored") return Promise.reject(s.error);
  if (s.state !== "writable") return Promise.reject(new TypeError("The stream is closed or closing"));
  s.pending++;
  const run = s.tail.then(() => { if (s.state === "errored") throw s.error; return op(); });
  s.tail = run.then(() => { s.pending--; }, (e) => { s.pending--; s.controller.error(e); });
  return run;
};
const closeSink = (s) => {
  if (s.state === "errored") return Promise.reject(new TypeError("Cannot close an errored stream")); // WritableStreamClose
  const done = queueOp(s, () => s.sink.close?.());
  s.state = "closing";
  return done.then(() => { s.state = "closed"; });
};
const abortSink = (s, reason) => {
  if (s.state === "closed" || s.state === "errored") return Promise.resolve();
  s.state = "errored";
  s.error = reason;
  return Promise.resolve(s.sink.abort?.(reason)).then(() => undefined);
};

class WritableStreamDefaultWriter {
  #s;
  constructor(s) { this.#s = s; }
  get desiredSize() { const s = this.#s; return s.state === "errored" ? null : s.state !== "writable" ? 0 : s.hwm - s.pending; }
  get ready() { return Promise.resolve(); }
  get closed() { const s = this.#s; return s.tail.then(() => { if (s.state === "errored") throw s.error; }); }
  write(chunk) { const s = this.#s; return queueOp(s, () => s.sink.write?.(chunk, s.controller)); }
  close() { return closeSink(this.#s); }
  abort(reason) { return abortSink(this.#s, reason); }
  releaseLock() { if (this.#s) this.#s.writer = null; }
  get [Symbol.toStringTag]() { return "WritableStreamDefaultWriter"; }
}

export class TransformStream {
  constructor(transformer = {}, writableStrategy = {}, readableStrategy = {}) {
    let out;
    this.readable = new ReadableStream({ start: (c) => { out = c; }, cancel: (reason) => transformer.cancel?.(reason) },
      { highWaterMark: readableStrategy.highWaterMark ?? 0 });
    const controller = {
      get desiredSize() { return out.desiredSize; },
      enqueue: (chunk) => out.enqueue(chunk),
      error: (e) => { out.error(e); },
      terminate: () => { try { out.close(); } catch { /* already closed */ } },
    };
    const started = transformer.start ? transformer.start(controller) : undefined;
    // Streams §6.4 TransformStreamError: a transform or flush that throws (or rejects) errors both sides, so a reader of
    // the readable side (a pipeThrough chain: the AI SDK's chat stream parser) fails instead of waiting forever
    const fail = (e) => { try { out.error(e); } catch { /* already closed or errored */ } throw e; };
    const guard = (run) => {
      let r;
      try { r = run(); } catch (e) { fail(e); }
      return r && typeof r.then === "function" ? r.then(undefined, fail) : r;
    };
    this.writable = new WritableStream({
      start: () => started,
      write: (chunk) => guard(() => (transformer.transform ? transformer.transform(chunk, controller) : controller.enqueue(chunk))),
      close: async () => { await guard(() => transformer.flush?.(controller)); controller.terminate(); },
      abort: (reason) => { out.error(reason); return transformer.cancel?.(reason); },
    }, writableStrategy);
  }
  get [Symbol.toStringTag]() { return "TransformStream"; }
}

export class TextDecoderStream extends TransformStream {
  constructor(label = "utf-8", options = {}) {
    const decoder = new globalThis.TextDecoder(label, options);
    super({
      transform(chunk, c) { const text = decoder.decode(chunk, { stream: true }); if (text) c.enqueue(text); },
      flush(c) { const text = decoder.decode(); if (text) c.enqueue(text); },
    });
    this.encoding = decoder.encoding;
    this.fatal = decoder.fatal;
    this.ignoreBOM = decoder.ignoreBOM;
  }
}

export class TextEncoderStream extends TransformStream {
  constructor() {
    const encoder = new globalThis.TextEncoder();
    super({ transform(chunk, c) { const bytes = encoder.encode(String(chunk)); if (bytes.length) c.enqueue(bytes); } });
    this.encoding = "utf-8";
  }
}

// CompressionStream / DecompressionStream (Compression Standard): gzip, deflate (zlib) and deflate-raw over one native
// zlib stream per object (`__nnWeb.zlib(id, kind, bytes, end)`: ios/Runtime/JS/Web/NNWebZlib.swift, Android's C host
// nn_js_host.c fn_zlib, the same zlib), chunk by chunk through streams.js' TransformStream. Errors as Chrome's: a
// TypeError for a chunk that is no BufferSource, for corrupt input as its chunk is written (none of that chunk's
// output reaches the reader), for a truncated input at close, for data after the end (the output before it first,
// WPT's decompression-extra-input). (shiki's oniguruma engine and @streamdown/code
// inflate their WebAssembly with it; fetch-based clients inflate gzip bodies they get as bytes.)
import { TransformStream } from "./streams.js";

const FORMATS = new Set(["deflate", "deflate-raw", "gzip"]);
let ids = 0;
// a stream dropped before its end (never closed) frees its zlib state once its writable side is gone (where the engine
// has FinalizationRegistry; else with the runtime)
const free = (id) => globalThis.__nnWeb.zlib(id, "", null, true);
const dropped = typeof FinalizationRegistry === "function" ? new FinalizationRegistry(free) : null;

/** Output in chunks of at most 64 KiB, each its own buffer, as Chrome's. */
function enqueue(c, bytes) {
  if (bytes.length <= 65536) { if (bytes.length) c.enqueue(bytes); return; }
  for (let at = 0; at < bytes.length; at += 65536) c.enqueue(bytes.slice(at, at + 65536));
}
const JUNK = "Junk found after end of compressed data."; // (NNWebZlib.swift / nn_js_host.c)

function zlibStream(kind, format, name) {
  format = String(format); // (a toString that throws throws here, as Chrome)
  if (!FORMATS.has(format)) throw new TypeError(`Failed to construct '${name}': Unsupported compression format: '${format}'`);
  const id = ++ids;
  const op = `${kind} ${format}`;
  let open = false; // native holds a stream for `id`
  let done = false; // ended or failed: nothing more reaches native (a new stream would start under the same id)
  const close = () => { done = true; if (open) { open = false; free(id); } };
  const run = (bytes, end, c) => {
    if (done) throw new TypeError("The stream has ended.");
    done = end;
    open = !end;
    const out = globalThis.__nnWeb.zlib(id, op, bytes, end);
    if (typeof out === "string") {
      open = false;
      done = true;
      const before = free(id); // the output made before the error: the reader gets it only before data after the end
      if (out === JUNK && before) enqueue(c, before);
      throw new TypeError(out);
    }
    enqueue(c, out);
  };
  const transformer = {
    transform(chunk, c) {
      if (!(chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk))) { close(); throw new TypeError("chunk is not a BufferSource type"); }
      const bytes = chunk instanceof Uint8Array ? chunk : chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (Object.prototype.toString.call(bytes.buffer) === "[object SharedArrayBuffer]") { close(); throw new TypeError("chunk is a shared buffer"); }
      if (bytes.length) run(bytes, false, c);
    },
    flush(c) { run(new Uint8Array(0), true, c); },
    cancel: close, // the readable side cancelled, the writable side aborted
  };
  dropped?.register(transformer, id);
  return new TransformStream(transformer);
}

export class CompressionStream {
  #stream;
  constructor(format) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'CompressionStream': 1 argument required, but only 0 present.");
    this.#stream = zlibStream("compress", format, "CompressionStream");
  }
  get readable() { return this.#stream.readable; }
  get writable() { return this.#stream.writable; }
  get [Symbol.toStringTag]() { return "CompressionStream"; }
}

export class DecompressionStream {
  #stream;
  constructor(format) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'DecompressionStream': 1 argument required, but only 0 present.");
    this.#stream = zlibStream("decompress", format, "DecompressionStream");
  }
  get readable() { return this.#stream.readable; }
  get writable() { return this.#stream.writable; }
  get [Symbol.toStringTag]() { return "DecompressionStream"; }
}

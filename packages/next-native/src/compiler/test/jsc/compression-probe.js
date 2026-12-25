// Compression / DecompressionStream observations, one JSON answer per engine: Chrome 157 (recorded in
// compression-chrome.json), JavaScriptCore with the
// iOS natives (compression.test.ts), the iOS and Android apps (the report's device runs). `await __csProbe()` -> object.
globalThis.__csProbe = async function () {
  var out = {};
  var enc = new TextEncoder();
  var hex = function (b) { return Array.prototype.map.call(b, function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join(""); };
  var concat = function (chunks) {
    var n = 0, i, at = 0;
    for (i = 0; i < chunks.length; i++) n += chunks[i].byteLength;
    var r = new Uint8Array(n);
    for (i = 0; i < chunks.length; i++) { r.set(chunks[i], at); at += chunks[i].byteLength; }
    return r;
  };
  var err = function (e) { return e && e.name ? e.name : typeof e; };
  // writes every chunk, closes, reads everything: { chunks, bytes, write: [ok/Error…], close, read }
  async function pump(ts, chunks) {
    var w = ts.writable.getWriter(), r = ts.readable.getReader(), got = [], res = { write: [], close: null, read: null };
    var writes = chunks.map(function (c, i) { return w.write(c).then(function () { res.write[i] = "ok"; }, function (e) { res.write[i] = err(e); }); });
    var closed = w.close().then(function () { res.close = "ok"; }, function (e) { res.close = err(e); });
    try { for (;;) { var x = await r.read(); if (x.done) break; got.push(x.value); } res.read = "done"; } catch (e) { res.read = err(e); }
    await Promise.all(writes.concat([closed]));
    res.bytes = concat(got);
    res.types = got.map(function (c) { return Object.prototype.toString.call(c); }).filter(function (t, i, a) { return a.indexOf(t) === i; });
    return res;
  }
  out.typeof = [typeof CompressionStream, typeof DecompressionStream];
  out.tags = [String(new CompressionStream("gzip")), String(new DecompressionStream("gzip"))];
  out.ctor = {};
  [["none"], ["a", "a"], ["brotli", "brotli"], ["GZIP", "GZIP"], ["undefined", undefined], ["throwing", { toString: function () { throw new RangeError("x"); } }]].forEach(function (c) {
    ["CompressionStream", "DecompressionStream"].forEach(function (K) {
      try { if (c.length === 1) new globalThis[K](); else new globalThis[K](c[1]); out.ctor[K + " " + c[0]] = "ok"; } catch (e) { out.ctor[K + " " + c[0]] = err(e); }
    });
  });
  var text = "";
  for (var i = 0; i < 2000; i++) text += "line " + i + " of the next-native compression probe\n";
  var input = enc.encode(text);
  var formats = ["gzip", "deflate", "deflate-raw"];
  out.roundtrip = {};
  out.header = {};
  for (var f of formats) {
    var c = await pump(new CompressionStream(f), [input.subarray(0, 1000), new Uint8Array(0), input.subarray(1000).buffer.slice(1000), new DataView(input.buffer, 0, 0)]);
    var d = await pump(new DecompressionStream(f), [c.bytes.subarray(0, 7), c.bytes.subarray(7)]);
    out.roundtrip[f] = { compress: [c.write.join(), c.close, c.read, c.types.join()], decompress: [d.write.join(), d.close, d.read, d.types.join()], same: new TextDecoder().decode(d.bytes) === text };
    out.header[f] = hex(c.bytes.subarray(0, f === "gzip" ? 10 : 2)); // (gzip byte 9: the OS zlib was built for)
    var e = await pump(new CompressionStream(f), []);
    out["empty " + f] = [e.close, e.read, e.bytes.length];
  }
  // WPT's vectors: "expected output"
  var vectors = {
    deflate: [120, 156, 75, 173, 40, 72, 77, 46, 73, 77, 81, 200, 47, 45, 41, 40, 45, 1, 0, 48, 173, 6, 36],
    gzip: [31, 139, 8, 0, 0, 0, 0, 0, 0, 3, 75, 173, 40, 72, 77, 46, 73, 77, 81, 200, 47, 45, 41, 40, 45, 1, 0, 176, 1, 57, 179, 15, 0, 0, 0],
    "deflate-raw": [0x4b, 0xad, 0x28, 0x48, 0x4d, 0x2e, 0x49, 0x4d, 0x51, 0xc8, 0x2f, 0x2d, 0x29, 0x28, 0x2d, 0x01, 0x00],
  };
  out.vectors = {};
  out.split = {};
  out.corrupt = {};
  out.truncated = {};
  out.junk = {};
  out.emptyInput = {};
  for (var f of formats) {
    var v = new Uint8Array(vectors[f]);
    var r = await pump(new DecompressionStream(f), [v]);
    out.vectors[f] = [r.write.join(), r.close, r.read, new TextDecoder().decode(r.bytes)];
    var bytes = [];
    for (var j = 0; j < v.length; j++) bytes.push(v.subarray(j, j + 1));
    r = await pump(new DecompressionStream(f), bytes);
    out.split[f] = [r.close, r.read, new TextDecoder().decode(r.bytes)];
    var bad = v.slice(); bad[f === "deflate-raw" ? 0 : 2] ^= 0xff; // a corrupt header / first block
    r = await pump(new DecompressionStream(f), [bad]);
    out.corrupt[f] = [r.write.join(), r.close, r.read, r.bytes.length];
    r = await pump(new DecompressionStream(f), [v.subarray(0, v.length - 3)]);
    out.truncated[f] = [r.write.join(), r.close, r.read, new TextDecoder().decode(r.bytes)];
    // data after the end: WPT's decompression-extra-input (the pending read gets the output, the next read the error)
    var ds = new DecompressionStream(f), w = ds.writable.getWriter(), rd = ds.readable.getReader(), wr = "pending";
    var written = w.write(new Uint8Array(vectors[f].concat([0]))).then(function () { wr = "ok"; }, function (e) { wr = err(e); });
    var first = await rd.read(), second;
    try { second = await rd.read(); second = second.done ? "done" : "value"; } catch (e) { second = err(e); }
    await written;
    out.junk[f] = [new TextDecoder().decode(first.value || new Uint8Array(0)), second, wr];
    r = await pump(new DecompressionStream(f), []);
    out.emptyInput[f] = [r.close, r.read, r.bytes.length];
  }
  // two gzip members back to back
  var two = await pump(new DecompressionStream("gzip"), [new Uint8Array(vectors.gzip.concat(vectors.gzip))]);
  out.twoMembers = [two.write.join(), two.close, two.read, new TextDecoder().decode(two.bytes)];
  // bad chunks
  out.badChunk = {};
  var badChunks = { undefined: undefined, null: null, number: 3.14, object: {}, array: [65], string: "abc" };
  for (var k in badChunks) {
    var r2 = await pump(new CompressionStream("gzip"), [badChunks[k]]);
    out.badChunk[k] = [r2.write.join(), r2.close, r2.read];
  }
  // a response body piped through (the fetch-client path)
  var gz = (await pump(new CompressionStream("gzip"), [enc.encode("héllo body")])).bytes;
  out.pipe = await new Response(new Response(gz).body.pipeThrough(new DecompressionStream("gzip"))).text();
  // big: 4 MiB of zeros (the inflated chunks' count is the engine's buffering)
  var zeros = new Uint8Array(4 << 20);
  var bz = await pump(new CompressionStream("deflate"), [zeros]);
  var bd = new DecompressionStream("deflate"), bw = bd.writable.getWriter(), br = bd.readable.getReader(), n = 0, size = 0;
  bw.write(bz.bytes); bw.close();
  for (;;) { var x = await br.read(); if (x.done) break; n++; size += x.value.length; }
  out.big = { compressed: bz.bytes.length, inflated: size };
  out.bigChunks = n;
  // every chunk owns its buffer (more than 64 KiB out of one write: Chrome hands out separate 64 KiB buffers)
  var rows = "";
  for (var ri = 0; rows.length < 200000; ri++) rows += "row " + ri + " of the probe, " + (ri * 7919 % 1000) + "\n";
  rows = enc.encode(rows.slice(0, 200000));
  var noise = new Uint8Array(300000), xs = 2463534242;
  for (var ni = 0; ni < noise.length; ni++) { xs ^= xs << 13; xs >>>= 0; xs ^= xs >>> 17; xs ^= xs << 5; xs >>>= 0; noise[ni] = xs & 255; }
  var own = function (c) { return c.byteOffset === 0 && c.buffer.byteLength === c.byteLength; };
  out.owned = {};
  for (var f of formats) {
    var packed = (await pump(new CompressionStream(f), [rows])).bytes;
    var di = new DecompressionStream(f), dw = di.writable.getWriter(), dr = di.readable.getReader(), parts = [];
    dw.write(packed); dw.close();
    for (;;) { var y = await dr.read(); if (y.done) break; parts.push(y.value); }
    var deflated = [];
    var dc = new CompressionStream(f), dcw = dc.writable.getWriter(), dcr = dc.readable.getReader();
    dcw.write(noise); dcw.close();
    for (;;) { var z = await dcr.read(); if (z.done) break; deflated.push(z.value); }
    new Uint8Array(parts[0].buffer).fill(0);
    out.owned[f] = { inflated: [parts.length > 1, parts.every(own)], deflated: [deflated.length > 1, deflated.every(own)],
      others: new TextDecoder().decode(concat(parts.slice(1))) === new TextDecoder().decode(rows.subarray(parts[0].byteLength)) };
  }
  // a corrupt chunk with good output in it: a waiting read gets the TypeError, not the output (data after the end, out.junk:
  // the output first)
  var flip = function (a, at) { var b = a.slice(); b[b.length + at] ^= 1; return b; };
  var corruptChunks = {
    "gzip crc": ["gzip", flip(vectors.gzip, -8)], "gzip isize": ["gzip", flip(vectors.gzip, -1)],
    "deflate adler": ["deflate", flip(vectors.deflate, -1)],
    "deflate-raw bad block": ["deflate-raw", [0, 5, 0, 250, 255, 104, 101, 108, 108, 111, 7, 0]],
  };
  out.corruptChunk = {};
  for (var ck in corruptChunks) {
    var cds = new DecompressionStream(corruptChunks[ck][0]), cdw = cds.writable.getWriter(), cdr = cds.readable.getReader();
    var take = function () { return cdr.read().then(function (x) { return x.done ? "done" : new TextDecoder().decode(x.value); }, err); };
    var firstRead = take();
    cdw.write(new Uint8Array(corruptChunks[ck][1])).catch(function () {}); cdw.close().catch(function () {});
    out.corruptChunk[ck] = [await firstRead, await take()];
  }
  // cancel and abort leave nothing hanging
  var cs = new CompressionStream("gzip");
  var cw = cs.writable.getWriter();
  cw.write(input);
  out.cancel = await cs.readable.cancel("x").then(function () { return "ok"; }, function (e) { return err(e); });
  var ds2 = new DecompressionStream("gzip");
  out.abort = await ds2.writable.abort("y").then(function () { return "ok"; }, function (e) { return err(e); });
  out.wasm = typeof WebAssembly === "object" ? (function () {
    try { return typeof WebAssembly.instantiate + " " + (new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) instanceof WebAssembly.Module); } catch (e) { return "throws " + err(e); }
  })() : typeof WebAssembly;
  return out;
};

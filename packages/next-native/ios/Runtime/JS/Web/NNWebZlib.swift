// CompressionStream / DecompressionStream's native half (src/runtime/web/compression.js): zlib streams by JS id, the
// twin of the Android C host's fn_zlib (android/runtime/js/nn_js_host.c: the same zlib, so the same bytes and errors).
// `call(id, kind, bytes, end)` returns the output, or an error message (a TypeError's) whose output made before it
// comes from the call that frees the stream (`kind` empty). kind: "compress <format>" / "decompress <format>",
// format gzip / deflate / deflate-raw (zlib's own gzip header and trailer: windowBits 31).
import Foundation
import JavaScriptCore
import zlib

final class NNWebZlib {
    private final class Stream {
        let compress: Bool
        let z = UnsafeMutablePointer<z_stream>.allocate(capacity: 1)
        var ended = false
        var out = Data()
        init(compress: Bool) { self.compress = compress; z.initialize(to: z_stream()) }
        deinit {
            if compress { deflateEnd(z) } else { inflateEnd(z) }
            z.deinitialize(count: 1)
            z.deallocate()
        }
    }

    private var streams: [Int: Stream] = [:]

    func call(_ id: Int, _ kind: String, _ bytes: JSValue, _ end: Bool) -> JSValue {
        let context = JSContext.current()!
        if streams[id] == nil, !kind.isEmpty {
            let parts = kind.split(separator: " ", maxSplits: 1)
            let compress = parts.first == "compress"
            let bits: Int32 = switch parts.count == 2 ? String(parts[1]) : "" { case "gzip": 31; case "deflate": 15; case "deflate-raw": -15; default: 0 }
            guard bits != 0, compress || parts.first == "decompress" else { return JSValue(object: "Unsupported compression format.", in: context) }
            let s = Stream(compress: compress)
            let size = Int32(MemoryLayout<z_stream>.size)
            let r = compress ? deflateInit2_(s.z, Z_DEFAULT_COMPRESSION, Z_DEFLATED, bits, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, size)
                : inflateInit2_(s.z, bits, ZLIB_VERSION, size)
            guard r == Z_OK else { return JSValue(object: "Out of memory.", in: context) }
            streams[id] = s
        }
        guard let s = streams[id] else { return NNJSBytes.uint8Array(Data(), in: context) }
        if kind.isEmpty { // free; the output an error left
            streams[id] = nil
            return NNJSBytes.uint8Array(s.out, in: context)
        }
        s.out.removeAll(keepingCapacity: true)
        let error = NNJSBytes.withBytes(bytes) { run(s, $0, end) } ?? run(s, UnsafeRawBufferPointer(start: nil, count: 0), end)
        if let error { return JSValue(object: error, in: context) } // (freed by the call that takes the output)
        let out = NNJSBytes.uint8Array(s.out, in: context)
        s.out.removeAll(keepingCapacity: true)
        if end { streams[id] = nil }
        return out
    }

    /// A decompression call's output at most (one written chunk's): a gzip bomb (100 KB → 100 MB, 1 MB → 1 GB) fails
    /// with "Out of memory." instead of growing the app past its memory limit; compression output is bounded by its
    /// input. Twin: nn_js_host.c NN_ZLIB_MAX_OUT.
    private static let maxOutputBytes = 64 * 1024 * 1024

    /// zlib over `input` (Z_FINISH when `end`), the output appended to s.out; nil, or the error.
    private func run(_ s: Stream, _ input: UnsafeRawBufferPointer, _ end: Bool) -> String? {
        var buf = [UInt8](repeating: 0, count: 16384)
        s.z.pointee.next_in = UnsafeMutablePointer(mutating: input.baseAddress?.assumingMemoryBound(to: Bytef.self))
        s.z.pointee.avail_in = uInt(input.count)
        defer { s.z.pointee.next_in = nil; s.z.pointee.avail_in = 0 }
        while true {
            if !s.compress, s.ended { return s.z.pointee.avail_in > 0 ? "Junk found after end of compressed data." : nil }
            let (r, made) = buf.withUnsafeMutableBufferPointer { b -> (Int32, Int) in
                s.z.pointee.next_out = b.baseAddress
                s.z.pointee.avail_out = uInt(b.count)
                let r = s.compress ? deflate(s.z, end ? Z_FINISH : Z_NO_FLUSH) : inflate(s.z, Z_NO_FLUSH)
                return (r, b.count - Int(s.z.pointee.avail_out))
            }
            if !s.compress, made > Self.maxOutputBytes - s.out.count { return "Out of memory." }
            s.out.append(contentsOf: buf[0..<made])
            if r == Z_STREAM_END { s.ended = true; if s.compress { return nil }; continue }
            if r != Z_OK, r != Z_BUF_ERROR { return "The compressed data was not valid." }
            if s.z.pointee.avail_out > 0 { return !s.compress && end ? "Compressed input was truncated." : nil } // all input taken
        }
    }
}

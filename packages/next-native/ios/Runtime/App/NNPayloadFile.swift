// A compressed route payload of the app bundle (SPEC §4.1): `routes/<path>.rscz`, the `.rsc` bytes LZFSE-compressed in
// 64 KiB blocks, in the format `compression_tool -encode -A lzfse -b 64k` writes: "pbze" (LZFSE; "pbz4" LZ4) and the
// block size as a big-endian UInt64, then per block its raw and compressed sizes (big-endian UInt64) and the
// compressed bytes (stored as is when the sizes are equal); "pbzz" is Android's zlib layout (compiler bundle.ts
// zlibBlocks), which the web islands page's `islands.pack` uses on both platforms (NNWebPack). The file is
// memory-mapped, so its pages stay clean: rows of a long list that remain unparsed (NNLazyRows) cost no memory until
// shown. A range is read by decoding the blocks it covers; the last partly read block stays decoded for the next rows.

import Compression
import Foundation

final class NNPayloadFile: FlightPayloadBytes, @unchecked Sendable {
    let count: Int
    private let file: Data
    private let algorithm: compression_algorithm
    private let blockSize: Int
    /// Compressed bytes of each block in `file`.
    private let blocks: [Range<Int>]
    private let lock = NSLock()
    /// Decoded blocks kept for the next reads, the latest last: 1 for a route payload (its rows read forward), more for
    /// web/islands.pack, whose pooled pages each read the same blocks (NNWebPack).
    private var cached: [(block: Int, bytes: [UInt8])] = []
    private let cacheBlocks: Int
    private lazy var scratch = [UInt8](repeating: 0, count: compression_decode_scratch_buffer_size(algorithm))

    init?(url: URL, cacheBlocks: Int = 1) {
        self.cacheBlocks = max(1, cacheBlocks)
        guard let file = try? Data(contentsOf: url, options: .alwaysMapped), file.count >= 12 else { return nil }
        let u64 = { (at: Int) -> Int in file.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in (0..<8).reduce(0) { $0 << 8 | Int(raw[at + $1]) } } }
        switch String(decoding: file.prefix(4), as: UTF8.self) {
        case "pbze": algorithm = COMPRESSION_LZFSE
        case "pbz4": algorithm = COMPRESSION_LZ4
        case "pbzz": algorithm = COMPRESSION_ZLIB // RFC 1950: Compression's zlib is the raw deflate inside (decode)
        default: return nil
        }
        blockSize = u64(4)
        // sizes are UInt64: a corrupt one reads negative. At most 16 MiB a block and 256 MiB in all (the compiler writes
        // 64 KiB blocks; the largest real payload, the demo's /table, is 13 MB): a broken header asks for no huge
        // decode buffer (Kotlin twin: the same bounds, and its Int count cannot wrap)
        guard (1...(1 << 24)).contains(blockSize) else { return nil }
        var blocks: [Range<Int>] = [], at = 12, count = 0
        while at + 16 <= file.count {
            let raw = u64(at), size = u64(at + 8)
            // every block but the last holds exactly blockSize bytes
            guard count % blockSize == 0, (0...blockSize).contains(raw), (0...(file.count - at - 16)).contains(size), raw <= (256 << 20) - count else { return nil }
            blocks.append(at + 16..<at + 16 + size)
            count += raw
            at += 16 + size
        }
        guard at == file.count else { return nil }
        self.file = file
        self.blocks = blocks
        self.count = count
    }

    /// The bytes of `range`; fewer (those before the first block that does not decode whole: a damaged file) rather
    /// than invented ones, so a parse of them fails as on a payload cut short.
    func read(_ range: Range<Int>) -> [UInt8] {
        lock.lock()
        defer { lock.unlock() }
        var out = [UInt8](repeating: 0, count: range.count)
        var valid = range.count
        out.withUnsafeMutableBufferPointer { dst in
            var block = range.lowerBound / blockSize
            while block * blockSize < range.upperBound {
                let start = block * blockSize, end = min(start + blockSize, count)
                let from = max(range.lowerBound, start), to = min(range.upperBound, end)
                if from == start, to == end { // whole block: straight into the output
                    guard decode(block, into: UnsafeMutableBufferPointer(rebasing: dst[(start - range.lowerBound)..<(end - range.lowerBound)])) else {
                        valid = from - range.lowerBound
                        return
                    }
                } else {
                    if let i = cached.firstIndex(where: { $0.block == block }) {
                        if i != cached.count - 1 { cached.append(cached.remove(at: i)) }
                    } else {
                        var bytes = [UInt8](repeating: 0, count: end - start)
                        guard bytes.withUnsafeMutableBufferPointer({ decode(block, into: $0) }) else {
                            valid = from - range.lowerBound
                            return
                        }
                        if cached.count >= cacheBlocks { cached.removeFirst() }
                        cached.append((block, bytes))
                    }
                    cached[cached.count - 1].bytes.withUnsafeBufferPointer { src in
                        _ = UnsafeMutableBufferPointer(rebasing: dst[(from - range.lowerBound)..<(to - range.lowerBound)])
                            .initialize(from: src[(from - start)..<(to - start)])
                    }
                }
                block += 1
            }
        }
        if valid < out.count { out.removeSubrange(valid...) }
        return out
    }

    /// False when the block does not decode to its whole size (compressed bytes cut short or damaged).
    private func decode(_ block: Int, into dst: UnsafeMutableBufferPointer<UInt8>) -> Bool {
        let src = blocks[block]
        return file.withUnsafeBytes { raw in
            // a zlib block: its deflate data after the 2-byte header (the Adler-32 after its last block is not read)
            let bytes = UnsafeRawBufferPointer(rebasing: raw[algorithm == COMPRESSION_ZLIB && src.count != dst.count ? src.dropFirst(2) : src])
            if src.count == dst.count {
                _ = dst.initialize(from: bytes)
                return true
            }
            guard let to = dst.baseAddress, let from = bytes.baseAddress else { return dst.isEmpty }
            return scratch.withUnsafeMutableBytes { s in
                compression_decode_buffer(to, dst.count, from.assumingMemoryBound(to: UInt8.self), bytes.count, s.baseAddress, algorithm)
            } == dst.count
        }
    }
}

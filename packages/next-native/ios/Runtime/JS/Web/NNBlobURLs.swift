import Foundation
import UniformTypeIdentifiers

/// Object URLs (`URL.createObjectURL`, web/file-reader.js): `blob:<origin>/<uuid>` → a file of its own in
/// Caches/nn-blobs, valid until revoked (Chrome): a hard link to a picked file's copy (Forms/NNFileControl's, which the
/// next pick or the control's removal deletes; a copy where linking fails), or the Blob's bytes. Not under nn-files,
/// which the file input empties at its first pick. The folder is emptied of earlier processes' files at its first use
/// (object URLs die with the process). The image loader reads them (NNImageView `data`), the media elements play them
/// (NNMedia `makePlayer`). Any thread.
/// The twin of android …/js/NNBlobURLs.kt. (public: the Image module, modules/image, reads them from the app's module)
public enum NNBlobURLs {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var files: [String: URL] = [:]
    /// Caches/nn-blobs, emptied on first use (a lazy static: once, thread-safe).
    private static let root: URL = {
        let fm = FileManager.default
        let dir = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("nn-blobs")
        try? fm.removeItem(at: dir)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    /// Caches/nn-rec: MediaRecorder's clips (JS/Web/iOS/NNRecorder), emptied of earlier processes' clips on first use.
    /// Not under nn-files, which the file input empties at its first pick (a kept clip would lose its bytes).
    static let recordings: URL = {
        let fm = FileManager.default
        let dir = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("nn-rec")
        try? fm.removeItem(at: dir)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    /// A file the page may read (__nnWeb.readFile, an object URL): a picked file's copy (Caches/nn-files) or a
    /// recorded clip (Caches/nn-rec); nil for any other path.
    static func readable(_ path: String) -> URL? {
        guard !path.utf8.contains(0) else { return nil } // a C path ends at a NUL
        let url = URL(fileURLWithPath: path).standardizedFileURL
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].standardizedFileURL.path
        return ["nn-files", "nn-rec"].contains { url.path.hasPrefix("\(caches)/\($0)/") } ? url : nil
    }

    /// `path`: a picked file or a recorded clip (`readable`); else `bytes` are written, of the Blob's `type`. The file
    /// keeps the source's extension, or gets the type's: AVPlayer (NNMedia: `<audio src={URL.createObjectURL(clip)}>`)
    /// opens no file without one.
    static func register(_ url: String, path: String, bytes: Data, type: String = "") {
        let fm = FileManager.default
        let picked = path.isEmpty ? nil : readable(path)
        let ext = picked?.pathExtension ?? UTType(mimeType: String(type.split(separator: ";").first ?? ""))?.preferredFilenameExtension ?? ""
        let file = root.appendingPathComponent("blob-" + UUID().uuidString + (ext.isEmpty ? "" : "." + ext))
        if !path.isEmpty {
            guard let picked, (try? fm.linkItem(at: picked, to: file)) != nil || (try? fm.copyItem(at: picked, to: file)) != nil else { return }
        } else if (try? bytes.write(to: file)) == nil { return }
        lock.lock(); files[url] = file; lock.unlock()
    }

    static func revoke(_ url: String) {
        lock.lock(); let file = files.removeValue(forKey: url); lock.unlock()
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    public static func file(_ url: String) -> URL? {
        lock.lock(); defer { lock.unlock() }
        return files[url]
    }
}

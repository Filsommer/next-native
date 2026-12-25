import Foundation

/// navigator.share's files (web/share.js): each file's object URL (NNBlobURLs: a picked file or clip linked, a Blob's
/// bytes written) linked, else copied, to Caches/nn-share/<index>/<File.name>, so the share sheet's targets see the page's
/// name (Save to Files, Mail's attachment) and two files of one name stay apart. The earlier share's files are removed
/// at the next one (web/share.js runs one share at a time; Mail and AirDrop read theirs after the sheet's completion).
/// The twin of android …/model/NNShareFiles.kt; both run src/compiler/test-fixtures/share-files.json. Any thread.
enum NNShareFiles {
    static var root: URL { FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("nn-share") }

    /// `files`: (source file, File.name) pairs → the files to share, in order; nil when one cannot be linked or copied.
    static func stage(_ files: [(URL, String)], in root: URL = root) -> [URL]? {
        let fm = FileManager.default
        try? fm.removeItem(at: root)
        var staged: [URL] = []
        for (i, (source, name)) in files.enumerated() {
            let file = root.appendingPathComponent(path(i, name))
            try? fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            guard (try? fm.linkItem(at: source, to: file)) != nil || (try? fm.copyItem(at: source, to: file)) != nil else { return nil }
            staged.append(file)
        }
        return staged
    }

    /// The `index`th file's place below the root: "<index>/<name>" (`baseName`, "file" when nothing is left).
    static func path(_ index: Int, _ name: String) -> String { "\(index)/\(baseName(name) ?? "file")" }

    /// A page's file name as one name in a folder of ours: no separator, NUL or control character, no leading dot ("..",
    /// a hidden file); nil when nothing is left. (web/share.js already refuses such names: Chrome's SafeBaseName.)
    static func baseName(_ name: String) -> String? {
        let kept = String(String.UnicodeScalarView(name.unicodeScalars.map { $0 == "/" || $0 == "\\" || $0 == ":" || $0.properties.generalCategory == .control ? "_" : $0 }))
        let safe = kept.trimmingCharacters(in: .whitespaces).drop { $0 == "." }
        return safe.isEmpty ? nil : String(safe.prefix(200))
    }
}

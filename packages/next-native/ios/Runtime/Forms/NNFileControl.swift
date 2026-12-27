// `<input type=file>`, drawn as Chrome draws it: the "Choose file" button (`::file-selector-button`, the
// `control-thumb` atom: Tailwind's `file:` variants style it) and the label after it ("No file chosen", the file's
// name, "2 files"), at Chrome's intrinsic width (34 zeros, or the button and the label). A tap opens, as Mobile Safari
// does: the camera for `capture` (where there is one), the photo library (PHPicker, loaded on first use) when `accept`
// takes only images and videos, else the Files picker. The picked files are copied into Caches/nn-files/<id>/ (removed
// when replaced, with the control, and at the first pick of a process), become `input.files` (forms.js), go into the
// entry list (NNForms: multipart parts as Chrome sends them, the name in a GET query), and fire `input` then `change`
// (`cancel` when the picker closes without a choice). Android: forms/NNControl.kt kind FILE + render/NNControlView.kt.

import UIKit
import UniformTypeIdentifiers

/// A picked file: a copy in the app's caches.
struct NNPickedFile {
    let url: URL
    let name: String
    let type: String
    let size: Int
    /// ms since 1970
    let lastModified: Double

    var json: [String: Any] { ["path": url.path, "name": name, "type": type, "size": size, "lastModified": lastModified] }
}

final class NNFileControl: NNDrawnControl {
    private(set) var files: [NNPickedFile] = []
    private var directory: URL?
    private(set) var picking = false
    private weak var activePicker: UIViewController?

    override init(element: NNElement, document: NNDocument) {
        super.init(element: element, document: document)
        isUserInteractionEnabled = false // taps reach the document: the click's default action opens the picker
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    deinit {
        if let directory { try? FileManager.default.removeItem(at: directory) }
        // Removing the input leaves a picker with no delegate to close it on Cancel.
        if let picker = activePicker {
            DispatchQueue.main.async { if NNPickerDismissal.finish(picker) { picker.dismiss(animated: true) } }
        }
    }

    /// Chrome's `C:\fakepath\<name>` of the first file; setting "" empties the list (other values are ignored).
    override var value: String {
        get { files.first.map { "C:\\fakepath\\" + $0.name } ?? "" }
        set { if newValue.isEmpty { setFiles([], in: nil) } }
    }

    override func reset() { setFiles([], in: nil) }

    @discardableResult
    override func focus() -> Bool { false }

    private func setFiles(_ new: [NNPickedFile], in dir: URL?) {
        if let directory, directory != dir { try? FileManager.default.removeItem(at: directory) }
        directory = dir
        files = new
        invalidateSize()
        setNeedsDisplay()
    }

    // MARK: - Drawing

    private var label: String {
        files.isEmpty ? (flag("multiple") ? "No files chosen" : "No file chosen") : files.count == 1 ? files[0].name : "\(files.count) files"
    }

    private var buttonTitle: String { flag("multiple") ? "Choose files" : "Choose file" }

    /// The button's margin box: its border box and the margins around it (CSS px; `height: 100%` of the content box).
    private func button(in content: CGRect) -> (box: CGRect, end: CGFloat, style: NNComputedStyle?) {
        let s = part(.controlThumb)
        let px = { (p: NNProp) in CGFloat(s?[p].number ?? 0) }
        let f = s.map { document?.fonts.font(for: $0) ?? font } ?? font
        let text = (buttonTitle as NSString).size(withAttributes: [.font: f])
        let line = s?.lineHeightPx.map { CGFloat($0) } ?? Self.normalLineHeight(f)
        let h = px(.paddingTop) + px(.paddingBottom) + px(.borderTopWidth) + px(.borderBottomWidth)
        let w = px(.paddingLeft) + px(.paddingRight) + px(.borderLeftWidth) + px(.borderRightWidth)
        var height = line + h
        if case .percent(let p)? = s?[.height] { height = content.height * CGFloat(p) / 100 } else if let v = s?[.height].number { height = CGFloat(v) }
        var width = ceil(text.width) + w
        if let v = s?[.width].number { width = CGFloat(v) }
        let box = CGRect(x: content.minX + px(.marginLeft), y: content.midY - height / 2, width: width, height: height)
        return (box, box.maxX + px(.marginRight), s)
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let b = button(in: CGRect(x: 0, y: 0, width: 0, height: lineHeight))
        let zero = ("0" as NSString).size(withAttributes: [.font: font]).width
        let text = (("No file chosen" as NSString).size(withAttributes: [.font: font])).width
        let px = CGFloat(NNYoga.scale) // rounded up at the device scale, as Chrome lays out
        return CGSize(width: ceil(max(34 * zero, b.end + text) * px) / px, height: max(lineHeight, b.box.height))
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let content = bounds.inset(by: insets)
        let b = button(in: content)
        drawPart(ctx, b.box, b.style, fallback: nil)
        let px = { (p: NNProp) in CGFloat(b.style?[p].number ?? 0) }
        let inner = b.box.inset(by: UIEdgeInsets(top: px(.paddingTop) + px(.borderTopWidth), left: px(.paddingLeft) + px(.borderLeftWidth),
                                                 bottom: px(.paddingBottom) + px(.borderBottomWidth), right: px(.paddingRight) + px(.borderRightWidth)))
        let buttonFont = b.style.map { document?.fonts.font(for: $0) ?? font } ?? font
        let title: [NSAttributedString.Key: Any] = [.font: buttonFont, .foregroundColor: color(b.style) ?? color(style) ?? .label]
        let t = (buttonTitle as NSString).size(withAttributes: title)
        (buttonTitle as NSString).draw(at: CGPoint(x: inner.midX - t.width / 2, y: inner.midY - t.height / 2), withAttributes: title)
        ctx.saveGState()
        ctx.clip(to: CGRect(x: b.end, y: bounds.minY, width: max(0, content.maxX - b.end), height: bounds.height))
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color(style) ?? .label]
        let l = (label as NSString).size(withAttributes: attrs)
        (label as NSString).draw(at: CGPoint(x: b.end, y: content.midY - l.height / 2), withAttributes: attrs)
        ctx.restoreGState()
    }

    // MARK: - Picking

    private var accept: [String] {
        (string("accept") ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty }
    }

    /// A tap, a label's click, `showPicker()`: the camera, the photo library or the Files picker.
    @discardableResult
    override func showPicker() -> Bool {
        guard let element, !NNForms.isDisabled(element), !picking, let presenter = NNIslandsRuntime.shared.presentingViewController else { return false }
        let media = !accept.isEmpty && accept.allSatisfy { $0.hasPrefix("image/") || $0.hasPrefix("video/") }
        let videos = accept.contains { $0.hasPrefix("video/") }, images = accept.isEmpty || accept.contains { $0.hasPrefix("image/") }
        var picker: UIViewController? = prop("capture") != nil ? camera(images: images, videos: videos) : nil
        if picker == nil, media || prop("capture") != nil {
            picker = NNPhotoPicker.make(delegate: self, limit: flag("multiple") ? 0 : 1, images: images, videos: videos)
        }
        if picker == nil {
            let documents = UIDocumentPickerViewController(forOpeningContentTypes: contentTypes, asCopy: true)
            documents.allowsMultipleSelection = flag("multiple")
            documents.delegate = self
            picker = documents
        }
        guard let picker else { return false }
        beginPicking(picker)
        presenter.present(picker, animated: true)
        return true
    }

    func beginPicking(_ picker: UIViewController) {
        picking = true
        activePicker = picker
        NNPickerDismissal.watch(picker) { [weak self] in self?.cancelled() }
    }

    /// `accept` as content types: MIME types and wildcards, `.ext` extensions; anything when empty.
    private var contentTypes: [UTType] {
        let types = accept.compactMap { a -> UTType? in
            switch a {
            case "image/*": return .image
            case "video/*": return .movie
            case "audio/*": return .audio
            case _ where a.hasPrefix("."): return UTType(filenameExtension: String(a.dropFirst()))
            default: return UTType(mimeType: a)
            }
        }
        return types.isEmpty ? [.item] : types
    }

    /// Files from a picker (any thread): copied into a fresh directory, then the list, `input` and `change` on main.
    nonisolated fileprivate func finish(_ sources: [(url: URL, name: String?)], cleanup: Bool) {
        let dir = Self.newDirectory()
        var picked: [NNPickedFile] = []
        for (i, s) in sources.enumerated() {
            let name = s.name ?? s.url.lastPathComponent
            let dest = dir.appendingPathComponent("\(i)").appendingPathComponent(name)
            try? FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            guard (try? FileManager.default.copyItem(at: s.url, to: dest)) != nil else { continue }
            if cleanup { try? FileManager.default.removeItem(at: s.url) }
            let attrs = try? FileManager.default.attributesOfItem(atPath: dest.path)
            let type = UTType(filenameExtension: dest.pathExtension)?.preferredMIMEType ?? ""
            let modified = (attrs?[.modificationDate] as? Date) ?? Date()
            picked.append(NNPickedFile(url: dest, name: name, type: type, size: (attrs?[.size] as? NSNumber)?.intValue ?? 0,
                                       lastModified: (modified.timeIntervalSince1970 * 1000).rounded(.down)))
        }
        DispatchQueue.main.async { MainActor.assumeIsolated { self.chose(picked, in: dir) } }
    }

    private func chose(_ picked: [NNPickedFile], in dir: URL) {
        guard !picked.isEmpty else { try? FileManager.default.removeItem(at: dir); return cancelled() }
        picking = false
        setFiles(picked, in: dir)
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            document.dispatch("input", at: el)
            document.dispatch("change", at: el)
        }
    }

    fileprivate func cancelled() {
        picking = false
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            document.dispatch("cancel", at: el)
        }
    }

    /// Caches/nn-files, emptied of what earlier processes left on first use (a lazy static: once, thread-safe).
    nonisolated private static let root: URL = {
        let root = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("nn-files")
        try? FileManager.default.removeItem(at: root)
        return root
    }()

    nonisolated private static func newDirectory() -> URL {
        let dir = root.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    #if DEBUG
    /// Automation: picks these files (paths on this machine) as the pickers do.
    func choose(paths: [String]) {
        picking = true
        let sources = paths.map { (url: URL(fileURLWithPath: $0), name: String?.none) }
        DispatchQueue.global(qos: .userInitiated).async { self.finish(sources, cleanup: false) }
    }
    #endif
}

extension NNFileControl: UIDocumentPickerDelegate {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard NNPickerDismissal.finish(controller) else { return }
        let sources = urls.map { (url: $0, name: String?.none) }
        DispatchQueue.global(qos: .userInitiated).async { self.finish(sources, cleanup: true) }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if NNPickerDismissal.finish(controller) { cancelled() }
    }
}

#if NN_NO_CAMERA // no code of the app opens the camera (src/cli/permissions.ts usesCamera): no camera API reference in the binary
extension NNFileControl {
    /// `capture` in markup that arrived at run time: the photo library, as on a device without a camera.
    private func camera(images: Bool, videos: Bool) -> UIViewController? {
        NSLog("next-native: <input capture> opens the photo library: this build has no camera; add \"permissions\": {\"camera\": \"<why the app takes photos>\"} to next-native.config.json and rebuild")
        return nil
    }
}
#else
extension NNFileControl: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    private func camera(images: Bool, videos: Bool) -> UIViewController? {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return nil }
        let camera = UIImagePickerController()
        camera.sourceType = .camera
        camera.mediaTypes = (images ? [UTType.image.identifier] : []) + (videos ? [UTType.movie.identifier] : [])
        camera.delegate = self
        return camera
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard NNPickerDismissal.finish(picker) else { return }
        picker.dismiss(animated: true)
        let movie = info[.mediaURL] as? URL
        let image = info[.originalImage] as? UIImage
        DispatchQueue.global(qos: .userInitiated).async {
            if let movie { return self.finish([(movie, "video.mov")], cleanup: true) }
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
            guard let data = image?.jpegData(compressionQuality: 0.9), (try? data.write(to: tmp)) != nil else { return self.finish([], cleanup: false) }
            self.finish([(tmp, "image.jpg")], cleanup: true) // Safari's name for a photo from the camera
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        guard NNPickerDismissal.finish(picker) else { return }
        picker.dismiss(animated: true)
        cancelled()
    }
}
#endif

extension NNFileControl: NNPhotoPickerDelegate {
    func picker(_ picker: UIViewController, didFinishPicking results: [NSObject]) {
        guard NNPickerDismissal.finish(picker) else { return }
        picker.dismiss(animated: true)
        let providers = results.compactMap { $0.value(forKey: "itemProvider") as? NSItemProvider }
        guard !providers.isEmpty else { return cancelled() }
        let group = DispatchGroup()
        let lock = NSLock()
        var sources: [(Int, URL, String)] = []
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        for (i, provider) in providers.enumerated() {
            guard let type = provider.registeredTypeIdentifiers.compactMap({ UTType($0) }).first(where: { $0.conforms(to: .image) || $0.conforms(to: .movie) }) else { continue }
            group.enter()
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                // the file is deleted when this returns: copied right here
                if let url {
                    let ext = url.pathExtension.isEmpty ? (type.preferredFilenameExtension ?? "") : url.pathExtension
                    let name = (provider.suggestedName ?? url.deletingPathExtension().lastPathComponent) + (ext.isEmpty ? "" : "." + ext)
                    let copy = tmp.appendingPathComponent("\(i)-" + UUID().uuidString)
                    if (try? FileManager.default.copyItem(at: url, to: copy)) != nil { lock.lock(); sources.append((i, copy, name)); lock.unlock() }
                }
                group.leave()
            }
        }
        group.notify(queue: .global(qos: .userInitiated)) {
            self.finish(sources.sorted { $0.0 < $1.0 }.map { (url: $0.1, name: Optional($0.2)) }, cleanup: true)
            try? FileManager.default.removeItem(at: tmp)
        }
    }
}

// The launch screen's last render (SPEC §4.4 "Launch snapshot", next-native.config.json `launchSnapshot: true`): a
// client component on the launch route draws nothing before its JS runs (it has no server HTML natively), so a page
// whose content is client state (a local-first app's numbers, read from localStorage) showed its frame first and its
// content ~80 ms later. With the option on, the runtime keeps what the launch screen's islands last rendered (their
// element trees as native has them) and the next cold launch shows it in their placeholders in the first frame, before
// JavaScript; each island's first commit replaces it, and the CSS animations of what it commits continue from the first
// frame's clock (no second entrance). Kept 5 s after the islands first mount and when the app resigns active (the app
// switcher) or goes to the background.
// Only plain elements are kept: overlays, toasters and dialogs (out of flow) are left out, and an island with server
// children, or whose render holds another native primitive (`nn-*` elements: slots, web islands, overrides), media or a
// frame, keeps none; event handlers (`$` props), `autoFocus` and a password field's value are left out. One file per app (Caches), the deployment's and route's:
// another deployment or launch route never shows it (format: `magic`). Release and debug alike. Android twin:
// js/NNLaunchSnapshot.kt (the same file).

import Foundation
import QuartzCore

@MainActor
enum NNLaunchSnapshot {
    /// Caches/next-native/launch-snapshot (tests: another file).
    static var file: URL? = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
        .appendingPathComponent("next-native/launch-snapshot")
    private static let queue = DispatchQueue(label: "next-native.launch-snapshot", qos: .utility)

    /// The placeholders a launch filled (consumed by their island's first mount: `take`), and when the first frame
    /// that shows them began (the clock the islands' first commits continue on).
    private static var filled: [ObjectIdentifier: NNElement] = [:]
    private static var clock: CFTimeInterval?

    // MARK: - Keep

    /// The file: `nn-launch-snapshot 1`, the deployment's key and the route, then a line per top-level island of the
    /// screen in document order: its client reference (`<id>#<export>`), a tab and its render as one flat JSON array
    /// in tree order (an element `1, tag, props, child count`, then its children; a text `2, text`), or `-` (refused).
    private static let magic = "nn-launch-snapshot 1"

    /// The launch screen's top-level islands (`islands`, document order; the screen shows `bundle`'s initial route) as
    /// rendered now.
    static func keep(_ islands: [NNElement], bundle: NNBundle) {
        guard bundle.manifest.launchSnapshot == true, let key = bundle.key, let file else { return }
        let data = Data(text(of: islands, key: key, route: bundle.manifest.initialRoute).utf8)
        queue.async {
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
        }
    }

    /// No current render of the launch page to keep (the screen shows another route): the file goes, so the next launch
    /// shows none rather than an older one.
    static func forget() {
        guard let file else { return }
        queue.async { try? FileManager.default.removeItem(at: file) }
    }

    /// The file's text for `islands` (top-level placeholders, document order).
    static func text(of islands: [NNElement], key: String, route: String) -> String {
        var out = "\(magic)\n\(key)\n\(route)\n"
        for el in islands {
            guard let ref = el.island else { continue }
            var tree = ""
            let kept = ref.children.isEmpty && write(children: el, to: &tree)
            out += "\(ref.client.id)#\(ref.client.exportName)\t" + (kept ? "[\(tree)]" : "-") + "\n"
        }
        return out
    }

    private static func text(_ s: String) -> String { NNPropsJSON.plain(.string(s))?.text ?? "\"\"" }

    /// `el`'s shown children in tree order (see `magic`), or false when one cannot be kept.
    private static func write(children el: NNElement, to out: inout String) -> Bool {
        for c in shown(el) {
            if !out.isEmpty { out += "," }
            if c.tag == NNElement.textTag { out += "2," + text(c.text ?? ""); continue }
            guard keeps(c) else { return false }
            var props = NNObject()
            for (k, v) in c.props where !k.hasPrefix("$") && k != "autoFocus" && k != "dangerouslySetInnerHTML" && v != .undefined {
                if k == "value" || k == "defaultValue", c.props["type"]?.string == "password" { continue }
                props[k] = v
            }
            guard let json = NNPropsJSON.plain(.object(props)) else { return false }
            out += "1," + text(c.tag) + "," + json.text + ",\(shown(c).count)"
            guard write(children: c, to: &out) else { return false }
        }
        return true
    }

    /// Left out (out of flow, presented by native or not drawn: the island's mount brings them) and refused (in flow,
    /// drawn by what only the island's JS or the platform has: the island keeps nothing).
    private static let dropped: Set<String> = ["nn-overlay", "nn-toaster", "dialog", "script", "template"]
    private static let unkept: Set<String> = ["video", "audio", "iframe", "canvas", "object", "embed"]

    private static func shown(_ el: NNElement) -> [NNElement] { el.children.filter { !$0.isHidden && !dropped.contains($0.tag) } }

    private static func keeps(_ el: NNElement) -> Bool {
        !el.tag.hasPrefix("nn-") && !unkept.contains(el.tag) && el.props["data-nn-primitive"] == nil
    }

    // MARK: - Show

    /// At a cold launch, before the launch screen's first layout: fills `islands` (its top-level placeholders, document
    /// order) with the kept render when it is this deployment's and route's. Returns how many it filled and how many
    /// islands the file kept (-1: no file of this deployment and route).
    @discardableResult
    static func show(in islands: [NNElement], document: NNDocument, bundle: NNBundle, route: String) -> (filled: Int, kept: Int) {
        guard bundle.manifest.launchSnapshot == true, let key = bundle.key, route == bundle.manifest.initialRoute,
              let file, let data = queue.sync(execute: { try? Data(contentsOf: file) }) else { return (0, -1) }
        return fill(islands, document: document, data: data, key: key, route: route)
    }

    /// Fills `islands` from a file's `data` when it is `key`'s and `route`'s: each placeholder takes the kept render of
    /// the same client reference at the same occurrence (the second `Card` the second kept `Card`'s).
    static func fill(_ islands: [NNElement], document: NNDocument, data: Data, key: String, route: String) -> (filled: Int, kept: Int) {
        let lines = data.split(separator: UInt8(ascii: "\n"))
        guard lines.count >= 3, lines.prefix(3).map({ String(decoding: $0, as: UTF8.self) }) == [magic, key, route] else { return (0, -1) }
        var kept: [String: [Data?]] = [:] // client reference → its kept trees in document order (nil: refused)
        for line in lines.dropFirst(3) {
            guard let tab = line.firstIndex(of: UInt8(ascii: "\t")) else { continue }
            let tree = Data(line[(tab + 1)...])
            kept[String(decoding: line[..<tab], as: UTF8.self), default: []].append(tree == Data("-".utf8) ? nil : tree)
        }
        var seen: [String: Int] = [:], count = 0
        for el in islands {
            guard let island = el.island else { continue }
            let ref = island.client.id + "#" + island.client.exportName
            let k = seen[ref, default: 0]
            seen[ref] = k + 1
            guard island.children.isEmpty, el.children.isEmpty, let trees = kept[ref], k < trees.count, let tree = trees[k],
                  let ops = (try? FlightJSONReader.foundationValue(ArraySlice(tree), ordered: true)) as? [Any] else { continue }
            var at = 0
            while at < ops.count { append(ops, &at, to: el, in: document) }
            filled[ObjectIdentifier(el)] = el
            count += 1
        }
        if count > 0 { clock = CACurrentMediaTime() }
        return (count, kept.values.reduce(0) { $0 + $1.count { $0 != nil } })
    }

    /// The node at `at` (and its children) appended to `parent`.
    private static func append(_ ops: [Any], _ at: inout Int, to parent: NNElement, in document: NNDocument) {
        let op = (ops[at] as? NSNumber)?.intValue
        if op == 2, at + 1 < ops.count {
            document.append(document.createText(ops[at + 1] as? String ?? ""), to: parent)
            at += 2
            return
        }
        guard op == 1, at + 3 < ops.count else { at = ops.count; return } // undecodable: the rest is dropped
        let props = (ops[at + 2] as? NNOrderedMap<Any>)?.mapValues(NNValue.init(foundation:)) ?? NNObject()
        let e = document.createElement(ops[at + 1] as? String ?? "div", props: props)
        document.append(e, to: parent)
        let n = (ops[at + 3] as? NSNumber)?.intValue ?? 0
        at += 4
        for _ in 0..<n where at < ops.count { append(ops, &at, to: e, in: document) }
    }

    /// Before `el`'s island mounts: the kept render goes (its first commit replaces it in the same layout). The first
    /// frame's clock when `el` showed one: the CSS animations of the elements that commit start at it
    /// (`NNDocument.animationClock`, NNBoxAnimations), as those of the elements it replaces had.
    static func take(_ el: NNElement, in document: NNDocument) -> CFTimeInterval? {
        guard filled.removeValue(forKey: ObjectIdentifier(el)) != nil else { return nil }
        for c in el.children { document.remove(c) }
        return clock
    }
}

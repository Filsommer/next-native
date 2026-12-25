// Container queries (`container-type`, `@container`, cq* units; SPEC §14). Styles resolve with the query containers
// around each element (NNContainers, nearest first) at the content-box size each container had in the last layout.
// After a layout, a container whose size changed (or was laid out for the first time) restyles the descendants whose
// rules depend on it (`NNStyleDependency.container`: conditions or cq* units), and the flush resolves and lays out
// once more. Containment makes that converge: a container's size does not depend on its content (natively: no
// min-content for inline-size containers in flex rows; NNDocument.syncItems), and passes are bounded anyway. A
// resize or rotation re-resolves everything with the old sizes, then the containers' new sizes restyle what changed.

import Foundation

struct NNWeakElement { weak var element: NNElement? }

extension NNDocument {
    /// The containers `el`'s children see: `el` itself before `outer` when its container-type is not `normal`.
    func childContainers(_ el: NNElement, _ s: NNComputedStyle, outer: NNContainers) -> NNContainers {
        guard let type = s[.containerType].keyword, s.display != "contents" else { return outer }
        // `anchored` (CSS Anchor Positioning 1 §6), alone or with a size type: its anchor pass's option (DOM/NNAnchors)
        let words = type.split(separator: " ")
        let anchored = words.contains("anchored"), sized = words.contains("inline-size") || words.contains("size")
        guard anchored || sized else { return outer }
        if sized { queryContainers.append(NNWeakElement(element: el)) }
        let name = s[.containerName].keyword ?? "none"
        let names = name == "none" ? [] : name.split(separator: " ").map(String.init)
        let size = el.containerSize
        let container = NNContainers.Container(names: names, size: words.contains("size"), width: size.map { Double($0.width) },
                                               height: size.map { Double($0.height) }, anchored: anchored ? anchors.option(of: el) : nil, sized: sized)
        return NNContainers([container] + outer.list)
    }

    /// `el`'s rules read a query container (conditions or cq* units): the containers around it are measured after each
    /// layout. Found through the ancestors, not the style walk: rows of a virtual list resolve when the list builds
    /// them (DOM/Virtual), outside it. Only elements under a container walk (`childContainers` is nil above the first).
    func markQueryContainers(around el: NNElement) {
        var e = el.parent
        while let cur = e, cur.childContainers != nil {
            if let type = cur.style?[.containerType].keyword, type == "inline-size" || type == "size" { cur.hasContainerDependents = true }
            e = cur.parent
        }
    }

    /// After a layout: containers with dependents that were laid out at another size restyle them; true when the
    /// document resolves and lays out again.
    func updateQueryContainers() -> Bool {
        var changed = false
        for ref in queryContainers {
            guard let el = ref.element, el.hasContainerDependents, let box = el.box, !box.layoutFrame.isNull else { continue }
            let size = box.contentSize
            if let old = el.containerSize, abs(old.width - size.width) < 0.01, abs(old.height - size.height) < 0.01 { continue }
            el.containerSize = size
            markContainerDependents(el)
            changed = true
        }
        return changed
    }

    /// An element whose style attribute reads a container (a cq* length: `background: linear-gradient(green 5cqw, …)`),
    /// as a rule's `.container` dependency (NNStyleTable).
    static func inlineReadsContainers(_ el: NNElement) -> Bool {
        el.inlineDecls.contains { NNEnvLength.usesContainerUnits($0.value) }
    }

    /// The same query container in both styles (type and name; none in both): else `el` became one, stopped being
    /// one or was renamed, and the descendants that query containers see others (`markContainerDependents`, from
    /// restyle: the walk's force stops at a child whose style did not change, so a deep `@xs:w-12` kept its width).
    static func sameQueryContainer(_ a: NNComputedStyle, _ b: NNComputedStyle) -> Bool {
        func type(_ s: NNComputedStyle) -> String? {
            guard let t = s[.containerType].keyword, t != "normal", s.display != "contents" else { return nil }
            return t
        }
        let t = type(a)
        return t == type(b) && (t == nil || a[.containerName] == b[.containerName])
    }

    /// Descendants whose rules read a container (any of them: named conditions may skip the nearest) are styled again.
    func markContainerDependents(_ el: NNElement) {
        for child in el.children where !child.isText {
            if child.rules?.dependency.contains(.container) == true || Self.inlineReadsContainers(child) { child.styleDirty = true }
            markContainerDependents(child)
        }
    }
}

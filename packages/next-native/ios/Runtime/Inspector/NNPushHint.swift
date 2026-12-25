#if DEBUG
// The dev push hint: on a layout's element, one line saying whether a push under
// it would read better as a whole-screen native push (`data-native-push="screen"`, NNSegmentTransition.pushesScreen) than
// as the default in-layout slide, and why. `next-native check` says the same from the source (compiler/push-screen.ts);
// this judges the screen as drawn, per layout on the `children` chain (the part between the segment boundary at depth
// d − 1 and the one at d):
//   * not already a whole-screen push: no `data-native-push="screen"` above the segment, and not a layout chain that draws
//     nothing outside the segment (NNSegmentTransition.showsOnly: such pushes open a document of their own already),
//   * no visible sticky or fixed box outside the segment (any layout's: the slide is what keeps a bar still), and
//     nothing beside the page (a sidebar: the slide moves pages within the content column, NNSegmentTransition.column),
//   * markup of its own that shows (else an outer layout draws what is around the page: its own line says),
//   * client state of its own, which keeps it as the slide (said so): an <input> / <textarea> / <select> / <video> /
//     <audio> in it, or an app client component drawing it that holds useState / useReducer / useRef /
//     useActionState / useOptimistic (runtime/dev/inspect.js `__nnLayoutState`, from React's dev hook list).
// Shown in the inspector panel and `inspect` (`native.push`) and in the agent tree (`nodes[].native.push`). iOS only:
// Android has no whole-screen push to opt into (the attribute does nothing there).

import UIKit

@MainActor
enum NNPushHint {
    static let suggestion = "add data-native-push=\"screen\" to this layout's element for a whole-screen native push"

    /// The line for each layout element on the screen's `children` chain that has one.
    static func hints(in screen: NNScreenController) -> [ObjectIdentifier: String] {
        var out: [ObjectIdentifier: String] = [:]
        guard let root = screen.document.root else { return out }
        let positioning = screen.document.positioning
        func shows(_ v: UIView) -> Bool { !v.isHidden && v.alpha > 0.01 && v.bounds.width > 0.5 && v.bounds.height > 0.5 }
        func inside(_ el: NNElement, _ of: NNElement) -> Bool { el.closest { $0 === of } != nil }
        var depth = 1
        while let segment = screen.segment(at: depth) {
            defer { depth += 1 }
            guard let outer = depth == 1 ? root : screen.segment(at: depth - 1) else { continue }
            if NNSegmentTransition.pushesScreen(segment) || NNSegmentTransition.showsOnly(segment, in: screen) { continue }
            // a sidebar or rail beside the page: the slide moves pages within the content column (ipad-split-column-slide)
            if NNSegmentTransition.column(beside: segment, in: screen) != nil { continue }
            // a bar that stays still: the slide's case
            if (positioning.fixed + positioning.sticky).contains(where: { box in
                shows(box.view) && (box.owner.map { !inside($0, segment) } ?? true)
            }) { continue }
            // the layout's own elements: what holds the segment (outermost first), and the rest of its part
            var holders: [NNElement] = []
            var e = segment.parent
            while let el = e, el !== outer { holders.insert(el, at: 0); e = el.parent }
            if depth == 1 { holders.insert(root, at: 0) }
            let held = Set(holders.map(ObjectIdentifier.init))
            var own: [NNElement] = []
            var stack = outer.children.filter { !$0.isText }
            while let el = stack.popLast() {
                // the page, and another slot's boundary (a modal's), are not the layout's
                if el === segment || (el.tag == NNSegments.tag && !held.contains(ObjectIdentifier(el))) { continue }
                own.append(el)
                stack.append(contentsOf: el.children.filter { !$0.isText })
            }
            var draws = false
            for el in own {
                guard let v = el.boxView, shows(v), !v.isDescendant(of: screen.document.fixedView) else { continue }
                if !held.contains(ObjectIdentifier(el)) { draws = true; break }
                // a holder's own text or inline content beside {children} (an anonymous run, its own text box)
                if (v as? NNTextView)?.text != nil { draws = true; break }
                if v.contentView.subviews.contains(where: { sub in
                    guard let sub = sub as? NNBoxView, shows(sub), let owner = sub.box?.owner else { return false }
                    return !inside(owner, segment) && (sub.box?.isAnonymous == true || !held.contains(ObjectIdentifier(owner)) || owner === el)
                }) { draws = true; break }
            }
            guard draws, let target = holders.first(where: { !$0.tag.hasPrefix("nn-") && $0.tag != "html" }) else { continue }
            out[ObjectIdentifier(target)] = state(own, in: screen).map {
                "the in-layout slide; this layout holds client state (\($0)): a whole-screen push would draw the same instance on both screens"
            } ?? "\(suggestion) (its markup around {children} scrolls with the page, no sticky / fixed bar, no client state)"
        }
        return out
    }

    /// What holds client state among a layout's elements, else nil.
    private static func state(_ own: [NNElement], in screen: NNScreenController) -> String? {
        if let field = own.first(where: { ["input", "textarea", "select", "video", "audio"].contains($0.tag) }) { return "<\(field.tag)>" }
        let ids = own.map(\.id).filter { $0 > 0 } // drawn by client components
        guard !ids.isEmpty, let json = NNIslandsRuntime.shared.engine?.query("__nnLayoutState", [ids], as: .string),
              let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return nil }
        return "\(o["component"] as? String ?? "a client component")'s \(o["hook"] as? String ?? "state"), \(o["file"] as? String ?? "")"
    }
}
#endif

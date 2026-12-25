// An overflow scroll can coast while the worker finishes previous JS tasks.
// The main thread still owns the event walk and every UIKit object.
#if NN_EXPERIMENTAL_JS_WORKER
import UIKit

@MainActor
final class NNWorkerRelease {
    static let enabled = ProcessInfo.processInfo.arguments.contains("-NNCoastOnRelease")

    private weak var document: NNDocument?
    private weak var root: NNElement?
    private weak var target: NNElement?
    private weak var scroll: NNOverflowScrollView?
    private weak var window: UIWindow?
    private weak var host: NNIslandsRuntime?
    private weak var session: NNIslandScreen?
    private weak var engine: NNJSEngine?
    private let offset: CGPoint
    private let payload: [String: Any]

    init?(_ document: NNDocument, _ scroll: NNOverflowScrollView, _ target: NNElement, _ payload: [String: Any]) {
        guard let screen = document.delegate as? NNScreenController,
              let host = screen.islandHost as? NNIslandsRuntime,
              let session = host.session(for: screen), host.visibleScreen === session,
              let engine = host.engine, engine.worker != nil, !engine.isModal,
              let window = scroll.window, document.isConnected(target),
              document.element(target.id) === target else { return nil }
        self.document = document
        self.root = document.root
        self.target = target
        self.scroll = scroll
        self.window = window
        self.host = host
        self.session = session
        self.engine = engine
        self.offset = scroll.contentOffset
        self.payload = payload
    }

    // One FIFO job keeps stopPropagation and the document listener in order
    // with the last move and the next press. A full queue uses normal dispatch.
    private var submitted = false
    func submit() {
        guard !submitted, let channel = engine?.worker else { return }
        submitted = true
        if !channel.post(motion: true, { [self] in
            _ = channel.read {
                MainActor.assumeIsolated { NNEventLoop.runAsTask { self.deliver() } }
            }
        }) { deliver() }
    }

    private var currentDocument: NNDocument? {
        guard let document, let root, document.root === root,
              let screen = document.delegate as? NNScreenController,
              let host, screen.islandHost === host, let session,
              host.session(for: screen) === session, host.visibleScreen === session,
              let engine, host.engine === engine else { return nil }
        return document
    }

    // Keep later contacts in this FIFO while an earlier press is pending.
    // The document stores preventDefault flags for one press at a time.
    private var queuedPressEvents = 0
    private var delivered = false

    private func clearIfIdle() {
        if delivered && queuedPressEvents == 0 && document?.pendingRelease === self {
            document?.pendingRelease = nil
        }
    }

    private func deliver() {
        defer { delivered = true; clearIfIdle() }
        guard let document = currentDocument,
              let target, document.isConnected(target), document.element(target.id) === target,
              let window, let scroll, scroll.window === window else { return }
        NNFormsBridge.duringLift(scroll, at: offset) {
            document.pointer(.panEnd, at: target, payload: payload)
        }
    }

    // Another press can start and end before the release handler commits.
    // Keep only weak references to the original path. A fresh hit test could
    // pick a different action, as could dispatching to a recycled numeric ID.
    @MainActor final class Press {
        private let release: NNWorkerRelease
        private weak var view: NNDocumentView?
        private var path: [NNWeakElement] = []

        fileprivate init(_ release: NNWorkerRelease, _ target: NNElement, in view: NNDocumentView) {
            self.release = release
            self.view = view
            var node: NNElement? = target
            while let element = node {
                path.append(NNWeakElement(element: element))
                node = element.parent
            }
        }

        private func valid(_ target: NNElement, in document: NNDocument) -> Bool {
            guard release.currentDocument === document, view?.document === document,
                  let window = release.window, view?.window === window,
                  document.element(target.id) === target else { return false }
            var node: NNElement? = target
            for original in path {
                guard let element = node, element === original.element else { return false }
                node = element.parent
            }
            return node == nil && path.last?.element === document.root
        }

        private static let downNames = Set(NNPointerPhase.down.events.map {
            "on" + $0.prefix(1).uppercased() + $0.dropFirst()
        })

        private static let moveNames: Set<String> = ["onPointerMove"]

        private func listens(_ listeners: Set<String>) -> Bool {
            if let host = release.host, !host.documentEvents.isDisjoint(with: listeners) { return true }
            return path.contains { ref in
                guard let names = ref.element?.props["$events"]?.array else { return false }
                return names.contains { value in value.string.map(listeners.contains) ?? false }
            }
        }

        // UIKit can ask whether a pan may start before its afterEvent block
        // runs. Keep the payload until either that block or the pan takes it.
        private var down: [String: Any]?

        func scheduleDown(_ payload: [String: Any]) {
            down = payload
            NNEventLoop.afterEvent { self.startIfNeeded() }
        }

        private func startIfNeeded() {
            guard let payload = down else { return }
            down = nil
            begin(payload: payload)
        }

        func begin(payload: [String: Any]) {
            // With no listener the ordinary down walk only resets local flags.
            // Keep the following noncancelable pan independent of a busy queue.
            if release.queuedPressEvents == 0 && !listens(Self.downNames) {
                guard let document = release.currentDocument, let target = path.first?.element,
                      valid(target, in: document) else { return }
                document.pointer(.down, at: target, payload: payload)
                return
            }
            pointer(.down, payload: payload)
        }

        // A down listener can install a cancelable first move. Only the pan
        // decision needs an answer now. Recheck identity after JS commits.
        func prepareForPan() -> Bool {
            guard let engine = release.engine, !engine.isModal, let channel = engine.worker else { return false }
            release.submit()
            startIfNeeded()
            if release.document?.pendingRelease != nil &&
                (release.queuedPressEvents > 0 || NNDocumentView.waitsForMove(path.first?.element)) {
                guard channel.script({ true }) == true, release.document?.pendingRelease == nil else { return false }
            }
            guard let document = release.currentDocument, let target = path.first?.element else { return false }
            return valid(target, in: document)
        }

        func pointer(_ phase: NNPointerPhase, payload: [String: Any]) {
            // Before the drag threshold a move only dispatches pointermove.
            // A queued down may still install that listener.
            if phase == .move && release.queuedPressEvents == 0 && !listens(Self.moveNames) { return }
            send { document, target in document.pointer(phase, at: target, payload: payload) }
        }

        func finish(payload: [String: Any], noTap: Bool) {
            send { [self] document, target in
                document.pointer(.up, at: target, payload: payload)
                guard !noTap, valid(target, in: document),
                      document.pointer(.tap, at: target, payload: payload),
                      valid(target, in: document) else { return }
                document.click(target, payload: payload)
            }
        }

        // Keep the entire walk in order, even a link with no JS listener.
        // The release may already have returned with the down still queued.
        private func send(_ action: @escaping @MainActor (NNDocument, NNElement) -> Void) {
            guard let channel = release.engine?.worker, channel.isOpen else { return }
            let run = { @MainActor [self] in
                guard let document = release.currentDocument, let target = path.first?.element,
                      valid(target, in: document) else { return }
                action(document, target)
            }
            guard release.document?.pendingRelease != nil else { run(); return }
            release.queuedPressEvents += 1
            if !channel.post(waitForSpace: true, motion: true, { [self] in
                _ = channel.read {
                    MainActor.assumeIsolated {
                        defer { self.completeEvent() }
                        NNEventLoop.runAsTask(run)
                    }
                }
            }) { completeEvent() }
        }

        private func completeEvent() {
            release.queuedPressEvents -= 1
            release.clearIfIdle()
        }
    }

    func press(_ target: NNElement, in view: NNDocumentView) -> Press {
        Press(self, target, in: view)
    }
}

extension NNFormsBridge {
    // The view continues to decelerate during delivery.
    @MainActor static var lift: (scroll: UIScrollView, offset: CGPoint)?
    @MainActor static func duringLift(_ scroll: UIScrollView, at point: CGPoint, _ action: () -> Void) {
        let prior = lift
        lift = (scroll, point)
        defer { lift = prior }
        action()
    }
    // A scroll command that sets just one axis keeps the other one the
    // handler can read. A script write ends the projection for this scroll.
    @MainActor static func reportedOffset(_ scroll: UIScrollView) -> CGPoint {
        guard let lift, lift.scroll === scroll else { return scroll.contentOffset }
        return lift.offset
    }

    // Recalculate the sticky ancestors of a particular measurement
    // using the offset at release. Leave the live views and their hit tests alone.
    private struct LiftPosition {
        var windowDelta = CGPoint.zero
        var translations: [ObjectIdentifier: CGPoint] = [:]
    }
    @MainActor private static func liftPosition(from view: UIView?, in document: NNDocument) -> LiftPosition {
        var result = LiftPosition()
        guard let lift, let view, lift.offset != lift.scroll.contentOffset,
              let owner = lift.scroll.superview, view !== lift.scroll, view.isDescendant(of: lift.scroll) else { return result }
        let root = document.view
        let now = lift.scroll.convert(lift.scroll.contentOffset, to: root)
        let then = lift.scroll.convert(lift.offset, to: root)
        var delta = CGPoint(x: now.x - then.x, y: now.y - then.y)

        // A nested scrollport moves with this one. Its own sticky children still
        // use their local scroll offset. A sticky ancestor of that port can move.
        var boxes: [NNBox] = []
        var cursor: UIView? = view
        while let cur = cursor, cur !== lift.scroll {
            if cur is UIScrollView { boxes.removeAll() }
            if let v = cur as? NNBoxView, let s = v.style {
                if NNPositioning.clipsAsScroller(s) { boxes.removeAll() }
                if s[.position].keyword == "sticky", let box = v.box { boxes.append(box) }
            }
            cursor = cur.superview
        }
        let port = boxes.isEmpty ? CGRect.zero : owner.convert(owner.bounds, to: root)
        for box in boxes.reversed() {
            guard let s = box.owner?.style, let container = box.view.superview else { continue }
            let origin = container.convert(CGPoint.zero, to: root)
            let local = port.offsetBy(dx: -origin.x - delta.x, dy: -origin.y - delta.y)
            let (lo, hi, _) = NNPositioning.limits(box, s, container: container)
            let f = box.layoutFrame
            let x = NNPositioning.shift(f.minX, f.maxX, local.minX, local.maxX, s[.left].number, s[.right].number, lo.x, hi.x)
            let y = NNPositioning.shift(f.minY, f.maxY, local.minY, local.maxY, s[.top].number, s[.bottom].number, lo.y, hi.y)
            let shift = CGPoint(x: f.midX + x - box.view.center.x, y: f.midY + y - box.view.center.y)
            result.translations[ObjectIdentifier(box.view)] = shift
            let point = container.convert(shift, to: root)
            delta.x += point.x - origin.x
            delta.y += point.y - origin.y
        }
        let zero = root.convert(CGPoint.zero, to: nil), point = root.convert(delta, to: nil)
        result.windowDelta = CGPoint(x: point.x - zero.x, y: point.y - zero.y)
        return result
    }

    // A display:contents wrapper can have a pinned header and a moving row.
    // Calculate each child's position before taking the union.
    @MainActor private static func liftFrame(of el: NNElement, in document: NNDocument, child: Bool = false) -> CGRect? {
        let own = document.frames(of: el).map { document.view.convert($0, to: nil) }
        let frames = own.isEmpty ? el.children.filter { !$0.isText }.compactMap {
            liftFrame(of: $0, in: document, child: true)
        } : own
        guard let first = frames.first else { return nil }
        let bounds = frames.dropFirst().reduce(first) { $0.union($1) }
        guard child, !own.isEmpty else { return bounds }
        let delta = liftPosition(from: el.boxView, in: document).windowDelta
        return bounds.offsetBy(dx: delta.x, dy: delta.y)
    }

    @MainActor
    static func liftTarget(_ el: NNElement, in document: NNDocument, row: CGRect?, listView: UIView?, rowsView: UIView?)
        -> (frame: CGRect, visible: CGRect??, row: CGRect?, listView: UIView?)? {
        guard let physicalFrame = row.flatMap({ rowsView?.convert($0, to: nil) }) ?? liftFrame(of: el, in: document) else { return nil }
        let position = liftPosition(from: el.boxView ?? rowsView, in: document)
        let frame = physicalFrame.offsetBy(dx: position.windowDelta.x, dy: position.windowDelta.y)
        let left = { (r: CGRect?) -> CGRect? in r.flatMap { $0.isNull ? nil : $0 } }
        let visible: CGRect?? = el.box.map { left(liftVisibleFrame($0.view, position)) } ?? (row != nil ? listView.map { left(liftVisibleFrame($0, position)?.intersection(frame)) } : nil)
        return (frame, visible, row, listView)
    }

    @MainActor
    private static func liftVisibleFrame(_ view: UIView, _ position: LiftPosition) -> CGRect? {
        var r = view.bounds, cur: UIView = view
        while let s = cur.superview {
            r = cur.convert(r, to: s)
            if let d = position.translations[ObjectIdentifier(cur)] {
                r = r.offsetBy(dx: d.x, dy: d.y)
            }
            if let lift, lift.scroll === s {
                r = r.offsetBy(dx: s.bounds.minX - lift.offset.x, dy: s.bounds.minY - lift.offset.y)
            }
            if s.clipsToBounds { r = r.intersection(s.bounds); if r.isNull { return nil } }
            cur = s
        }
        return r
    }
}
#endif

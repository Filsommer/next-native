// Push and pop animations inside the app's one screen (SPEC §10.4). The layouts stay in the document; only the content
// of the route segment a navigation swaps moves:
//
//   push  the outgoing content (its own views, moved out of the document before the swap, and pictures of its
//         `position: fixed` boxes) slides 30 % to the left under a dimming layer, while the live document with the new
//         segment slides in from the right edge over it;
//   pop   the reverse: the outgoing page slides off to the right, the live document with the page below comes back
//         from the left.
//
// The outgoing content's views are the parked (or soon freed) segment's own: the document's layout leaves views it
// no longer shows where they are, and puts them back in place when the segment is restored. No snapshot of the scroll
// view is taken for that (one costs ~14 ms of main thread in the simulator, right in the tap's first frame).
//
// The layouts' fixed chrome (a tab bar, toasts: the document's fixed layer) never moves, and their sticky chrome that
// is on screen (a header stuck at the top) is held still above the moving content for the transition. So is the
// layouts' in-flow markup above the swapped segment (a docs layout's header, a route group's banner) when it shows at
// the same place before and after (both pages scrolled alike): only the layout's content area moves. Back swipes
// drive a pop interactively: from the left edge, or anywhere with a rightward horizontal pan, as iOS 26 does.
//
// The system tab bar (on the router's view, outside the screen) belongs to the tabs' layout: when a navigation leaves
// that layout (a page outside it pushed over the bar, back out of a tab section) the bar moves with the outgoing content,
// and when one enters it (back to a tab, a pushed tab section) it comes with the incoming content, as UIKit moves a tab
// bar controller's bar for `hidesBottomBarWhenPushed` (`carry`).
//
// Beside a layout's sidebar (a wide window: `column`) the pages move within the content column, as a navigation
// controller's do in a column of that size: the column's width, its parallax, clipped to it; what the layouts draw beside
// it stays (fixed boxes live, the rest a picture of the scroll view).
//
// Under a layout that draws something of its own above or below the segment on screen (a section header, a footer, a
// tab bar: `band`), only the segment's part of the screen moves, decided by ownership, not position: the band between
// the layouts' boxes (the status bar's band too when nothing of the layouts is above it), plus the pages' own fixed
// boxes wherever they are (a page's `fixed bottom-0` composer moves with it, in its order at rest against the layout's
// sticky footer: under one after it in the document, over one with a lower z-index). The pages are
// square there, and nothing of the moving page (its background, its corners, its status bar band) shows outside it:
// the layouts' part is the picture taken before the swap, still. The full-screen
// card look (rounded, shadowed) is for slides that move the whole screen.
//
// The motion and the look are UINavigationController's on iOS 26 (measured frame by frame against one,
// native-document-push.md §3): a critically damped spring of 0.3 s response that
// leaves at speed (no slow first frames), the page below 30 % behind under a 0.1 dim, a faint shadow around the moving
// page, and its corners rounded like the display's while it moves (square again once it settled).
//
// Tab switches (`--native-tabbar-transition`, NNTabBar.transition) use the same capture: the leaving tab's content
// (its own views, pictures of its fixed boxes), the layouts' chrome still (the system tab bar is outside the screen; a
// markup bar in the fixed layer stays live above), and only the contents animate:
//
//   fade   Material 3's fade-through (MDC-Android MaterialFadeThrough, M3 tokens): 450 ms on the emphasized path; the
//          outgoing content fades out by 35 % of the eased progress, then the incoming one fades in, growing from 92 %
//          about the screen's centre the whole way (Core Animation keyframes sampled from the path: the render server
//          plays them while the new tab's content settles);
//   slide  the two contents move sideways together by the content's width, by the tabs' order (a pager), on a
//          critically damped spring of stiffness 400 from rest (Compose's StiffnessMediumLow: slideInHorizontally's and
//          HorizontalPager's).
//
// A tab chosen while one runs starts from what is on screen (`Interrupted`): the content that was coming in leaves
// from its opacity and place, a picture of the one that was still leaving goes on leaving.
//
// A layout picks the motion of the segments it swaps (`--native-segment-transition` on the element around `{children}`,
// inherited: `Motion`): `slide` (the push and pop above), `fade`
// (`crossFade`: the outgoing content, captured as for a push, fades out over the live document in 200 ms, inside the
// segment's band: the layouts' still band, the column beside a sidebar and their fixed chrome stay) or `none` (no
// transition: the swap shows at once, as on the web). A navigation's view transition wins over all three.
//
// A push that opens a document of its own (NNPage.opensDocument: nothing of the layouts above the swapped segment on
// screen around it) is not animated here: `document` hands the outgoing content and the screen to the router's
// UINavigationController (NNDocumentStack), and UIKit draws the push, the pop and the back swipe.

import UIKit

@MainActor
final class NNSegmentTransition {
    enum Kind {
        case push, pop
        /// A tab switch's fade-through (`scales`: false with Reduce Motion) or slide (`forward`: to a later tab).
        case fade(scales: Bool), slide(forward: Bool)
        /// A segment's `fade` (`--native-segment-transition`), push or pop.
        case crossFade
    }

    /// `--native-segment-transition`: how a layout's swapped segment comes and goes.
    enum Motion: String {
        case automatic, slide, fade, none

        func tapMotion(wholeScreen: Bool) -> Motion {
            self == .automatic ? (wholeScreen ? .slide : .none) : self
        }
    }

    /// The motion of `segment`'s swaps: the declared `--native-segment-transition` its wrapper has (inherited, so one on
    /// `html` or any layout above counts), else the nearest `native-segment-transition-*` class `styles` has no rule
    /// for (an app without the Tailwind utilities), else automatic. Reduce Motion turns `fade` into `none` (`slide` stays UIKit's push, which
    /// Reduce Motion keeps; an app opts out with `motion-reduce:native-segment-transition-none`).
    static func motion(of segment: NNElement?, styles: NNStyleTable) -> Motion {
        let found = declaredMotion(of: segment, styles: styles)
        return found == .fade && UIAccessibility.isReduceMotionEnabled ? .none : found
    }

    static func declaredMotion(of segment: NNElement?, styles: NNStyleTable) -> Motion {
        var e = segment?.parent
        while let el = e {
            // its own declaration (a value its parent does not have): an inherited one is read where it is declared,
            // so a class of a nearer element (no utilities) wins over it; a class with a rule (the utilities) already
            // spoke through the cascade, which another rule may have won (`fade md:native-segment-transition-none`)
            if let declared = el.style?.native["--native-segment-transition"], declared != el.parent?.style?.native["--native-segment-transition"] {
                return Motion(rawValue: declared.trimmingCharacters(in: .whitespaces)) ?? .automatic
            }
            let classes = el.className.split(separator: " ")
            for m in [Motion.none, .fade, .slide] {
                let c = "native-segment-transition-\(m.rawValue)"
                if classes.contains(Substring(c)), !styles.hasClassRule(c) { return m }
            }
            e = el.parent
        }
        return .automatic
    }

    /// A segment's cross-fade (Android's `config_shortAnimTime`, its framework's short fade; NNSegmentSlide.FADE_MS).
    static let crossFadeDuration: TimeInterval = 0.2
    var isTabSwitch: Bool { if case .fade = kind { return true }; if case .slide = kind { return true }; return false }
    /// What an interrupted tab switch left on screen (`onScreen`): the opacity and transform of the content that was
    /// coming in (now the outgoing content's, which starts from there), and a picture of what was still leaving.
    struct Interrupted { var alpha: CGFloat; var transform: CGAffineTransform; var picture: UIView? }
    var interrupted: Interrupted?

    let kind: Kind
    private weak var screen: NNScreenController?
    /// The content being left, as it was on screen.
    private let outgoing: UIView
    /// The leaving segment's top-level views, moved into `outgoing` (clipped like the scroll view) for the animation,
    /// with their place in the document (the layout does not set a frame that did not change: a restored segment's views
    /// must come back where they were).
    private var moved: [(view: UIView, center: CGPoint)] = []
    /// The leaving fixed box that holds the focused field: the live views (not pictures) in `outgoing`, with their
    /// place in the fixed layer.
    private var movedFixed: [(view: UIView, home: UIView, center: CGPoint)] = []
    /// The scroll views around the leaving content in the layouts (an `overflow-y: auto` wrapper under a header), with
    /// their offsets: the swap shrank their content (the offset came back to its new end); a cancelled pop puts them back.
    private var scrollers: [(view: UIScrollView, offset: CGPoint)] = []
    private let movedClip = UIView()
    /// The screen's child view controllers whose views are among the moved ones (a SwiftUI component's hosting
    /// controller): parented to the view controller `outgoing` leaves in for a document push (NNDocumentStack), the
    /// screen's again at the end.
    private var travelling: [UIViewController] = []
    /// The layouts' sticky chrome held still: pictures over the moving content, the originals hidden meanwhile; `over`:
    /// painted over a fixed box at rest (NNPositioning.raise: in the fixed layer, a chat's composer under the footer).
    private(set) var chrome: [(picture: UIView, original: UIView, over: Bool)] = []
    /// Live fixed boxes of the incoming content that move with it (push), or the layer they are lowered into for a pop
    /// (`lowerLayer`: under the outgoing page, in the fixed layer's coordinates; back in the fixed layer at the end).
    private var incomingFixed: [UIView] = []
    private let lowerLayer = UIView()
    private weak var lowering: NNElement?
    private var layoutObserver: NSObjectProtocol?
    private let dim = UIView()
    /// The layouts' markup above the swapped segment, held still (a picture of the scroll view taken before the swap,
    /// clipped to the band above both pages' content, over both moving pages), and where the leaving content started.
    private var stillPicture: UIView?
    private var still: UIView?
    private let leavingTop: CGFloat?
    private let scrollY: CGFloat
    private let shadow = NNEdgeShadow()
    /// The content column beside the layouts' sidebar(s) (view x), nil: the pages move across the whole screen. While it
    /// runs, `columnClip` (the column) holds both pages, `columnPage` the live document's: the scroll view, the entering
    /// content's fixed boxes and the carried views, in the screen view's coordinates (bounds = frame).
    private(set) var column: ClosedRange<CGFloat>?
    private let columnClip = UIView(), columnPage = UIView()
    /// The leaving segment's band (view y) between the layouts' boxes above and below it (`band(of:)`), nil: edge to edge;
    /// the frames of its fixed boxes (they move with it, outside the band too). While a push or pop runs in a band
    /// (`slideBand`), `columnClip` shows only the band and the pages' fixed boxes' rows, `columnPage` (the live page) only
    /// the band, and a push's outgoing page is cut at the incoming page's edge (`trail`).
    private let leavingBand: ClosedRange<CGFloat>?
    private var leavingFixed: [CGRect] = []
    private(set) var slideBand: ClosedRange<CGFloat>?
    private let trail = UIView()
    /// Views from outside the screen carried by the animation (`carry`): with the outgoing content, or in `carrier`,
    /// which moves with the incoming content; `home` puts one that came back where it lives once the animation ended.
    private let carrier = UIView()
    private var carried: [(view: UIView, home: (() -> Void)?)] = []
    private var animator: UIViewPropertyAnimator?
    /// Takes the touches while the animation runs (over the screen's views). Not `isUserInteractionEnabled = false` on
    /// the screen's view: UIKit resigns the first responder of a view whose interaction goes off, so a field the new
    /// page focused from a mount effect (React Native's autoFocus) lost the keyboard when the push started after it
    /// (a visited or fully prefetched page mounts first), and got it back when the animation ended.
    private let cover = UIView()
    private(set) var isInteractive = false
    private var boosting = false
    /// Called once the animation ended: true when it completed, false when an interactive pop was cancelled.
    var onEnd: ((Bool) -> Void)?
    /// A document's push or pop (NNDocumentStack): UIKit moves the views to the stack's `level` (set before `run`);
    /// interactive: UIKit's own back swipe, begun already.
    var document: (stack: NNDocumentStack, level: Int)?

    static let parallax: CGFloat = 0.3
    static let dimAlpha: CGFloat = 0.1
    /// UINavigationController's push and pop on iOS 26: x(t) fits a critically damped spring of response 0.3 s
    /// (ω = 2π / 0.3) leaving at 8 widths/s, within 0.6 pt per frame (UIViewPropertyAnimator(duration:dampingRatio:)
    /// starts at rest: the first frames barely moved, the slide looked late).
    static let omega = 2 * CGFloat.pi / 0.3
    static func spring(velocity: CGFloat = 8) -> UISpringTimingParameters {
        return UISpringTimingParameters(mass: 1, stiffness: omega * omega, damping: 2 * omega, initialVelocity: CGVector(dx: velocity, dy: 0))
    }

    /// Material 3's fade-through: `motionDurationLong1`, the content fading out by 35 % of the eased progress, the
    /// incoming one from 92 % (MDC-Android MaterialFadeThrough, FadeThroughProvider, ScaleProvider).
    nonisolated static let fadeDuration: TimeInterval = 0.45
    nonisolated static let fadeThreshold: CGFloat = 0.35
    nonisolated static let fadeScale: CGFloat = 0.92
    /// The time fraction at which the eased progress reaches `fadeThreshold` (the outgoing content gone, the incoming
    /// one not shown yet): a keyframe of its own.
    nonisolated static let fadeThresholdTime: CGFloat = {
        var lo: CGFloat = 0, hi: CGFloat = 1
        for _ in 0..<40 { let x = (lo + hi) / 2; if emphasized(x) < fadeThreshold { lo = x } else { hi = x } }
        return (lo + hi) / 2
    }()
    /// A tab slide's spring: critically damped, stiffness 400 (ω 20 rad/s), from rest.
    static let slideSpring = UISpringTimingParameters(mass: 1, stiffness: 400, damping: 40, initialVelocity: .zero)

    /// Material 3's emphasized easing (`motionEasingEmphasizedInterpolator`, two cubic Béziers: a path no single
    /// CAMediaTimingFunction draws): the progress at time fraction `x`.
    nonisolated static func emphasized(_ x: CGFloat) -> CGFloat {
        let x = min(max(x, 0), 1)
        let (a, b, c, d): (CGPoint, CGPoint, CGPoint, CGPoint) = x < 0.166666
            ? (.zero, CGPoint(x: 0.05, y: 0), CGPoint(x: 0.133333, y: 0.06), CGPoint(x: 0.166666, y: 0.4))
            : (CGPoint(x: 0.166666, y: 0.4), CGPoint(x: 0.208333, y: 0.82), CGPoint(x: 0.25, y: 1), CGPoint(x: 1, y: 1))
        func bezier(_ p0: CGFloat, _ p1: CGFloat, _ p2: CGFloat, _ p3: CGFloat, _ t: CGFloat) -> CGFloat {
            let u = 1 - t
            return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
        }
        var lo: CGFloat = 0, hi: CGFloat = 1 // (x grows with t in both segments)
        for _ in 0..<32 { let t = (lo + hi) / 2; if bezier(a.x, b.x, c.x, d.x, t) < x { lo = t } else { hi = t } }
        return bezier(a.y, b.y, c.y, d.y, (lo + hi) / 2)
    }

    /// The display's corner radius (iOS 26: a container-concentric corner at the window's edge), 0 before iOS 26, whose
    /// navigation controller kept moving pages square.
    private static func displayRadius(in view: UIView) -> CGFloat {
        guard #available(iOS 26.0, *), let window = view.window else { return 0 }
        let probe = UIView(frame: window.bounds)
        probe.isHidden = true
        probe.isUserInteractionEnabled = false
        window.addSubview(probe)
        defer { probe.removeFromSuperview() }
        probe.cornerConfiguration = .corners(radius: .containerConcentric())
        return probe.effectiveRadius(corner: .topLeft)
    }

    /// Rounds (or squares again, radius 0) the page that moves.
    private static func round(_ v: UIView, _ radius: CGFloat) {
        v.layer.cornerRadius = radius
        v.layer.cornerCurve = .continuous
        if radius > 0 { v.clipsToBounds = true }
    }

    /// Captures what the screen shows (before the document changes). `leaving`: the content the navigation takes away
    /// (its fixed boxes are part of the picture); the sticky boxes outside it are the layouts' chrome.
    init(screen: NNScreenController, kind: Kind, leaving: NNElement?) {
        self.screen = screen
        self.kind = kind
        let view = screen.view!
        outgoing = UIView(frame: view.bounds)
        outgoing.backgroundColor = view.backgroundColor ?? .systemBackground
        scrollY = screen.scrollView.contentOffset.y
        let leavingTop = leaving.flatMap { $0 === screen.document.root ? nil : Self.top(of: $0, in: screen) }
        let column = leaving.flatMap { Self.column(beside: $0, in: screen) }
        self.column = column
        // a layout that opted into whole-screen pushes (`pushesScreen`): what leaves is the whole screen, its layouts'
        // markup around the page too (a picture under the segment's own views, which still leave the document as below)
        let whole = leaving.map { $0 !== screen.document.root && Self.pushesScreen($0) } ?? false
        leavingBand = whole ? nil : leaving.flatMap { Self.band(of: $0, in: screen, column: column) }
        if whole, let picture = screen.scrollView.snapshotView(afterScreenUpdates: false) {
            picture.frame = screen.scrollView.frame
            outgoing.addSubview(picture)
        }
        if let leaving, leaving !== screen.document.root {
            // the segment's own views, at the same place on screen, clipped like the scroll view
            movedClip.frame = screen.scrollView.frame
            movedClip.clipsToBounds = true
            outgoing.addSubview(movedClip)
            // the page's status bar and home indicator bands (NNPageBand: in the scroll view, which stays with the page
            // that comes): copies under its views, else the outgoing page showed white strips there while it moved
            Self.copyBands(of: screen, into: movedClip)
            let views = Self.topViews(of: leaving, in: screen)
            // the views move inside the window (into `outgoing` there until `run` places it), so a focused field in them
            // keeps the first responder and its keyboard until its page has left (end): the keyboard does what UIKit
            // does with its field's view controller, and nothing lays the leaving page out meanwhile (out of the window
            // UIKit resigned the field at once: the keyboard dropped and its hide relaid the page out while it left, the
            // composer jumped up, and it came back stuck:)
            view.insertSubview(outgoing, at: 0)
            if case .pop = kind {
                for v in views {
                    var s = v.superview
                    while let cur = s, cur !== screen.scrollView {
                        if let sv = cur as? UIScrollView, !scrollers.contains(where: { $0.view === sv }) { scrollers.append((sv, sv.contentOffset)) }
                        s = cur.superview
                    }
                }
            }
            for v in views {
                guard let superview = v.superview else { continue }
                let original = v.center
                let center = superview.convert(v.center, to: movedClip)
                movedClip.addSubview(v)
                v.center = center
                moved.append((v, original))
            }
            travelling = screen.children.filter { c in c.viewIfLoaded.map { cv in views.contains { cv.isDescendant(of: $0) } } ?? false }
        } else if let picture = screen.scrollView.snapshotView(afterScreenUpdates: false) {
            // the whole tree is replaced (another root layout, or a swap at the root: a first visit whose segment had no
            // place yet): a picture of it, with copies of its bands over it. On a device the picture is drawn at the next
            // commit, after the change has painted the bands for the page that comes (the iPhone's white bands on a dark
            // page leaving); the copies keep what the page showed.
            picture.frame = screen.scrollView.frame
            outgoing.addSubview(picture)
            let bands = UIView(frame: picture.frame)
            bands.isUserInteractionEnabled = false
            outgoing.addSubview(bands)
            Self.copyBands(of: screen, into: bands)
            // a sticky `top: 0` box that extends its background up into the status bar (its bleed: bounds above 0,
            // NNPositioning.place) covers the band at rest: pictured over the copies, else they hid it there
            for box in screen.document.positioning.sticky where box.view.bounds.minY < 0 && !box.view.isHidden {
                guard let picture = box.view.snapshotView(afterScreenUpdates: false) else { continue }
                picture.frame = box.view.convert(box.view.bounds, to: view)
                outgoing.addSubview(picture)
            }
        }
        // The scroll view alone can show the first element's background under the status icons.
        // Match the resting screen's paint order for both the live segment and snapshot paths.
        screen.copyStatusStrip(into: outgoing)
        let positioning = screen.document.positioning
        for box in positioning.fixed where (whole || box.owner.map({ Self.isInside($0, leaving) }) == true) && !box.view.isHidden {
            leavingFixed.append(box.view.convert(box.view.bounds, to: view))
            if let home = box.view.superview, NNDocumentStack.firstResponder(in: box.view) != nil {
                // the focused field's fixed box: the live view moves, as the segment's (a picture holds no focus)
                let center = box.view.center
                let c = home.convert(center, to: outgoing)
                outgoing.addSubview(box.view)
                box.view.center = c
                movedFixed.append((box.view, home, center))
                continue
            }
            guard let picture = box.view.snapshotView(afterScreenUpdates: false) else { continue }
            picture.frame = box.view.convert(box.view.bounds, to: view)
            outgoing.addSubview(picture)
        }
        for box in positioning.sticky where box.owner.map({ !Self.isInside($0, leaving) }) == true && !box.view.isHidden {
            let frame = box.view.convert(box.view.bounds, to: view)
            guard frame.intersects(view.bounds), let picture = box.view.snapshotView(afterScreenUpdates: false) else { continue }
            picture.frame = frame
            chrome.append((picture, box.view, positioning.raised.contains { $0 === box }))
        }
        dim.backgroundColor = .black
        dim.isUserInteractionEnabled = false
        // (the in-layout slide's still band: not for a whole-screen push, whose layouts' markup leaves with it)
        self.leavingTop = whole ? nil : leavingTop.flatMap { $0 > view.safeAreaInsets.top + 1 ? $0 : nil }
        if self.leavingTop != nil || column != nil || leavingBand != nil {
            stillPicture = screen.scrollView.snapshotView(afterScreenUpdates: false)
            stillPicture?.frame = screen.scrollView.frame
        }
    }

    /// Still copies of the page's status bar and home indicator bands (NNPageBand) as painted now, in `container`.
    private static func copyBands(of screen: NNScreenController, into container: UIView) {
        for case let band as NNPageBand in screen.scrollView.subviews {
            guard let picture = band.picture() else { continue }
            picture.frame = screen.scrollView.convert(band.frame, to: container)
            container.addSubview(picture)
        }
    }

    /// The views of a segment's outermost boxes in the scrolling document, in document order (fixed boxes are in the
    /// fixed layer: pictures of them are taken instead).
    private static func topViews(of segment: NNElement, in screen: NNScreenController) -> [UIView] {
        var out: [UIView] = []
        func walk(_ el: NNElement) {
            if let v = el.boxView {
                if v.superview != nil, !v.isDescendant(of: screen.document.fixedView) { out.append(v) }
                return
            }
            el.children.forEach { if !$0.isText { walk($0) } }
        }
        walk(segment)
        return out
    }

    /// Where a segment's content starts on screen (view coordinates): the top of its topmost box in the scrolling
    /// document (its fixed boxes do not count); nil when it has none.
    private static func top(of segment: NNElement, in screen: NNScreenController) -> CGFloat? {
        let view = screen.view!
        var top: CGFloat?
        var stack = [segment]
        while let el = stack.popLast() {
            if let v = el.boxView {
                guard !v.isHidden, !v.isDescendant(of: screen.document.fixedView) else { continue }
                let y = v.convert(v.bounds, to: view).minY
                top = min(top ?? y, y)
                continue
            }
            stack.append(contentsOf: el.children.filter { !$0.isText })
        }
        return top
    }

    /// Where a segment's content is on screen (view coordinates), nil without a box.
    private static func frame(of segment: NNElement, in screen: NNScreenController) -> CGRect? {
        let frames = topViews(of: segment, in: screen).filter { !$0.isHidden && $0.bounds.width > 0.5 }.map { $0.convert($0.bounds, to: screen.view) }
        return frames.dropFirst().reduce(frames.first) { $0?.union($1) }
    }

    /// The column `segment`'s content is in when the layouts draw something beside it (a sidebar, a rail): from there to the
    /// next such box or the screen's edge (a centred page keeps the whole column). A fixed or absolute box counts from
    /// half the screen's height (not a floating button, a toast), one in flow or sticky from 44 pt beside the content.
    /// nil: nothing beside it, or a layout that asks for whole-screen pushes (`pushesScreen`).
    static func column(beside segment: NNElement, in screen: NNScreenController) -> ClosedRange<CGFloat>? {
        let view = screen.view!, bounds = view.bounds
        guard segment !== screen.document.root, !pushesScreen(segment), let content = frame(of: segment, in: screen),
              content.minX > 1 || content.maxX < bounds.width - 1 else { return nil }
        let shown = content.intersection(bounds)
        var left: CGFloat = 0, right = bounds.width
        for (v, floating) in layoutBoxes(around: segment, in: screen) {
            guard !v.isHidden, v.alpha > 0.01, v.bounds.width > 0.5 else { continue }
            let r = v.convert(v.bounds, to: view)
            let height = floating ? r.intersection(bounds).height : min(r.maxY, shown.maxY) - max(r.minY, shown.minY)
            guard height >= (floating ? bounds.height / 2 : max(1, min(44, shown.height / 2))) else { continue }
            if r.maxX <= content.minX + 1 { left = max(left, r.maxX) } else if r.minX >= content.maxX - 1 { right = min(right, r.minX) }
        }
        return left > 1 || right < bounds.width - 1 ? left...right : nil
    }

    /// What the layouts draw around `segment` (not the boxes that hold it, nothing of it): their fixed and sticky boxes,
    /// their outermost boxes in flow (`floating`: fixed or absolute).
    private static func layoutBoxes(around segment: NNElement, in screen: NNScreenController) -> [(view: UIView, floating: Bool)] {
        var holders = Set<ObjectIdentifier>()
        var e = segment.parent
        while let el = e { holders.insert(ObjectIdentifier(el)); e = el.parent }
        var out: [(view: UIView, floating: Bool)] = []
        let positioning = screen.document.positioning
        for (boxes, floating) in [(positioning.fixed, true), (positioning.sticky, false)] {
            for box in boxes { if let o = box.owner, !holders.contains(ObjectIdentifier(o)), !isInside(o, segment) { out.append((box.view, floating)) } }
        }
        var stack: [NNElement] = screen.document.root.map { [$0] } ?? []
        while let el = stack.popLast() {
            if el === segment { continue }
            if !holders.contains(ObjectIdentifier(el)), let v = el.boxView {
                if !v.isDescendant(of: screen.document.fixedView) { out.append((v, el.style?[.position].keyword == "absolute")) }
                continue
            }
            stack.append(contentsOf: el.children.filter { !$0.isText })
        }
        return out
    }

    /// The band (view y) `segment`'s slide moves in: between what the layouts draw above and below its content on
    /// screen, nil: edge to edge (`band(content:)`).
    static func band(of segment: NNElement, in screen: NNScreenController, column: ClosedRange<CGFloat>?) -> ClosedRange<CGFloat>? {
        guard segment !== screen.document.root, let content = frame(of: segment, in: screen) else { return nil }
        let view = screen.view!
        let boxes = layoutBoxes(around: segment, in: screen).filter { !$0.view.isHidden && $0.view.alpha > 0.01 }.map { $0.view.convert($0.view.bounds, to: view) }
        return band(content: content, height: view.bounds.height, column: column ?? 0...view.bounds.width, boxes: boxes)
    }

    /// The band between the layouts' boxes above and below `content` on a screen `h` high (view y; boxes at least half as
    /// wide as the column, on screen: a header, a footer, a tab bar, not a floating button or a sidebar): from the
    /// screen's edge where there is none (the status bar's and home indicator's bands are then the page's); nil: from
    /// edge to edge. Twin of NNLayoutMath.bandEdges (Kotlin).
    nonisolated static func band(content: CGRect, height h: CGFloat, column: ClosedRange<CGFloat>, boxes: [CGRect]) -> ClosedRange<CGFloat>? {
        let c0 = max(content.minY, 0), c1 = min(content.maxY, h)
        guard c1 > c0 else { return nil }
        let mid = (c0 + c1) / 2, width = column.upperBound - column.lowerBound
        var top: CGFloat = 0, bottom = h
        for r in boxes {
            let y0 = max(r.minY, 0), y1 = min(r.maxY, h)
            guard y1 - y0 > 0.5, min(r.maxX, column.upperBound) - max(r.minX, column.lowerBound) >= width / 2 else { continue }
            if y1 <= mid { top = max(top, y1) } else if y0 >= mid { bottom = min(bottom, y0) }
        }
        return top <= 1 && bottom >= h - 1 ? nil : top...bottom
    }

    /// The band of the layouts' markup above both pages' content, held still: when both are scrolled alike, the markup
    /// above the higher one is the same picture before and after. Its height, 0 for none.
    private func stillBand(entering: NNElement?, screen: NNScreenController) -> CGFloat {
        guard let leavingTop, let entering, entering !== screen.document.root, abs(screen.scrollView.contentOffset.y - scrollY) < 1,
              let enteringTop = Self.top(of: entering, in: screen) else { return 0 }
        let band = min(leavingTop, enteringTop)
        return band > 1 ? band : 0
    }

    /// A view outside the screen (the system tab bar) that leaves with the outgoing content (`leaving`) or comes with
    /// the incoming one, from where it is on screen now; `home` puts a coming one back in place when the animation ends
    /// (a leaving one is removed then). Before `run` too: the router hides or shows the bar while the document changes.
    func carry(_ v: UIView, leaving: Bool, home: (() -> Void)? = nil) {
        guard let root = screen?.view else { return }
        let container = leaving ? outgoing : carrier
        let frame = v.superview.map { $0.convert(v.frame, to: container.window != nil ? container : root) } ?? v.frame
        carried.removeAll { $0.view === v }
        container.addSubview(v)
        v.frame = frame
        carried.append((v, leaving ? nil : home))
    }

    func carries(_ v: UIView) -> Bool { carried.contains { $0.view === v } }

    /// Whether everything the document shows (its boxes in flow, sticky and fixed, and the text or inline content a
    /// wrapper draws beside `{children}`) is inside `segment`, apart from the boxes that hold it (the root layout's
    /// `html`, `body`, the layouts' wrappers around `{children}`): then a document of
    /// its own (NNPage.opensDocument) shows the same layouts around its page, and a view controller's view can move it whole.
    static func showsOnly(_ segment: NNElement, in screen: NNScreenController) -> Bool {
        let positioning = screen.document.positioning
        func shows(_ v: UIView) -> Bool { !v.isHidden && v.alpha > 0.01 && v.bounds.width > 0.5 && v.bounds.height > 0.5 }
        for box in positioning.fixed + positioning.sticky where shows(box.view) && box.owner.map({ isInside($0, segment) }) != true {
            return false
        }
        var holders = Set<ObjectIdentifier>()
        var e = segment.parent
        while let el = e { holders.insert(ObjectIdentifier(el)); e = el.parent }
        var stack: [NNElement] = screen.document.root.map { [$0] } ?? []
        while let el = stack.popLast() {
            if el === segment { continue }
            let holds = holders.contains(ObjectIdentifier(el))
            if !holds, let v = el.boxView, !v.isDescendant(of: screen.document.fixedView), shows(v) { return false }
            // a wrapper's own content beside `{children}`: text or inline content (an `<a>← Back</a>`, a `<span>`) is
            // an anonymous run (owner: the wrapper) or the wrapper's own text box, no element of its own in the walk
            if holds, let v = el.boxView {
                for case let sub as NNBoxView in v.contentView.subviews where shows(sub) {
                    guard let owner = sub.box?.owner else { continue }
                    let held = owner !== el && sub.box?.isAnonymous == false && holders.contains(ObjectIdentifier(owner))
                    if !held && !isInside(owner, segment) { return false }
                }
                if (v as? NNTextView)?.text != nil { return false } // (its own inline content)
            }
            if holds || el.boxView == nil { stack.append(contentsOf: el.children.filter { !$0.isText }) }
        }
        return true
    }

    /// Evaluate at push time, just like the animation. Nil preserves pre-migration bundles.
    static func backSwipe(_ segment: NNElement?, whole: @autoclosure () -> Bool) -> Bool? {
        let attr = "data-native-back-swipe"
        switch segment?.parent?.closest({ $0.props[attr] != nil })?.props[attr]?.string {
        case "on": return true
        case "off": return false
        case "auto": return whole()
        default: return nil
        }
    }

    /// A layout above `segment` marked `data-native-push="screen"` (docs/REFERENCE.md "Pushes under a layout";
    /// layout-push-variants variant B; `next-native check` and Inspector/NNPushHint say where it fits) asks for a whole-screen push: a real UINavigationController push (NNDocumentStack) even
    /// though it draws markup of its own around the page (an in-flow large title, a back link, an intro that scroll with
    /// the page). The layouts stay one React tree (their client state is kept); the screen that leaves is a picture.
    static func pushesScreen(_ segment: NNElement) -> Bool {
        var e = segment.parent
        while let el = e {
            if (el.props["data-native-push"] ?? el.props["data-nn-push"])?.string == "screen" { return true }
            e = el.parent
        }
        return false
    }

    private static func isInside(_ el: NNElement, _ root: NNElement?) -> Bool {
        guard let root else { return false }
        return el.closest { $0 === root } != nil
    }

    /// After the swap: animates from the captured content to the document's. `entering`: the content the navigation
    /// put in (its fixed boxes move with it). Interactive: paused at the start, driven by `update` and `finish`.
    func run(entering: NNElement?, interactive: Bool = false) {
        guard let screen, let view = screen.view else { return end(true) }
        isInteractive = interactive
        if let (stack, level) = document {
            carrier.frame = view.bounds
            carrier.isUserInteractionEnabled = false
            NNFrameRate.begin()
            boosting = true
            // (held until UIKit's completion: the router lets go of a transition another navigation interrupts, `release`)
            let done: (Bool) -> Void = { completed in self.end(completed) }
            if interactive { return stack.adoptSwipe(screen: screen, outgoing: outgoing, travelling: travelling, carrier: carrier, done: done) }
            let move = { [self] in stack.move(to: level, screen: screen, outgoing: outgoing, travelling: travelling, carrier: carrier, done: done) }
            guard let waits, waits() else { return move() }
            // (`waits`: the picture of what goes covers the page that came until then, as `begin`; Racketshop's DE -> EN
            // flag opens another document. A navigation that interrupts it: `release`, whose picture `end` takes off)
            view.addSubview(outgoing)
            func poll() {
                NNFirstFrame.after { [weak self] in
                    guard let self else { return }
                    if self.ended { return self.end(true) }
                    if waits() { poll() } else { move() }
                }
            }
            poll()
            return
        }
        let scroll = screen.scrollView
        if let c = column, let entering, let content = Self.frame(of: entering, in: screen),
           content.minX < c.lowerBound - 1 || content.maxX > c.upperBound + 1 { column = nil } // (the new page is wider)
        let w = travel
        let positioning = screen.document.positioning
        let fixed = positioning.fixed.filter { box in box.owner.map { Self.isInside($0, entering) } == true && !box.view.isHidden }
        // a push or pop under a layout that draws above or below the segment: only the band both pages' content is in
        // moves, when the layouts' boxes around it are where they were (the same band: the layouts' picture taken before
        // the swap is what shows after it; a chat scrolled to its end over a sticky footer too). An in-flow footer under
        // pages of different heights moves with the swap: the whole screen slides, as before (a band of both showed the
        // old footer twice on a push and none on a back swipe)
        let pushOrPop: Bool = { if case .push = kind { return true }; if case .pop = kind { return true }; return false }()
        if pushOrPop, carried.isEmpty, let leavingBand, stillPicture != nil, let entering,
           let entered = Self.band(of: entering, in: screen, column: column),
           abs(entered.lowerBound - leavingBand.lowerBound) < 1, abs(entered.upperBound - leavingBand.upperBound) < 1 {
            slideBand = leavingBand
        }
        let clipped = column != nil || slideBand != nil
        let x0 = column?.lowerBound ?? 0
        let pageRect = CGRect(x: x0, y: slideBand?.lowerBound ?? view.bounds.minY, width: w,
                              height: slideBand.map { $0.upperBound - $0.lowerBound } ?? view.bounds.height)
        scroll.backgroundColor = view.backgroundColor ?? .systemBackground
        // (beside a sidebar the moving page's left corners are not the display's: square, as UIKit's column; in a band
        // too: the full-screen card look only for a page that moves the whole screen)
        let radius = x0 > 1 || slideBand != nil ? 0 : Self.displayRadius(in: view)
        dim.frame = clipped ? pageRect : view.bounds
        carrier.frame = view.bounds
        carrier.isUserInteractionEnabled = false
        // the layouts' markup above both pages' content (below the status bar, where a sticky header's background
        // reaches) stays: the picture taken before the swap, over both moving pages
        let band = stillBand(entering: entering, screen: screen)
        let top = view.safeAreaInsets.top
        var stays: [CGRect] = band > top + 1 && slideBand == nil ? [CGRect(x: 0, y: top, width: view.bounds.width, height: band - top)] : []
        if let c = column { // and what the layouts draw beside the column
            stays += [CGRect(x: 0, y: 0, width: c.lowerBound, height: view.bounds.height),
                      CGRect(x: c.upperBound, y: 0, width: view.bounds.width - c.upperBound, height: view.bounds.height)].filter { $0.width > 1 }
        }
        if !stays.isEmpty || slideBand != nil, let stillPicture {
            let still = UIView(frame: CGRect(origin: .zero, size: view.bounds.size))
            if slideBand == nil { // (in a band: all of it, under the pages, which show only in their part)
                let mask = CAShapeLayer(), path = CGMutablePath()
                stays.forEach { path.addRect($0) }
                mask.path = path
                still.layer.mask = mask
            }
            still.isUserInteractionEnabled = false
            still.backgroundColor = view.backgroundColor ?? .systemBackground
            still.addSubview(stillPicture)
            self.still = still
        } else if interactive, case .pop = kind, let leavingBand, let leavingTop, let stillPicture {
            // Restoring a different scroll position can move an in-flow header off screen. There is
            // then no common band to pin. Keep only the exposed header on the outgoing page, under
            // its live content. The status strip, fixed controls and sticky views have their own copies.
            let bottom = min(leavingTop, leavingBand.lowerBound)
            if bottom > top + 1 {
                let header = UIView(frame: CGRect(x: 0, y: top, width: view.bounds.width, height: bottom - top))
                header.isUserInteractionEnabled = false
                header.clipsToBounds = true
                stillPicture.frame.origin.y -= top
                header.addSubview(stillPicture)
                outgoing.insertSubview(header, at: 0)
            }
        }
        let host = clipped ? columnClip : view, page = clipped ? columnPage : scroll
        if clipped {
            // the column's clip with the live page's view in it, both in the screen view's coordinates: the scroll view
            // keeps its place, safe area and focus (a move inside the window), the layouts' picture covers beside it
            let frame = CGRect(x: x0, y: view.bounds.minY, width: w, height: view.bounds.height)
            for v in [columnClip, columnPage, outgoing] { v.frame = frame; v.bounds = frame; v.clipsToBounds = true }
            if slideBand != nil {
                // the live page shows its band only; the outgoing one its band (its views, its background) and its fixed
                // boxes wherever they are; the clip: the band and the rows of both pages' fixed boxes
                // Keep the live parent's top at the screen edge. Starting below the header
                // removes UIKit's top inset and lifts the revealed page. Keep the lower edge
                // at the band boundary, as a sticky footer relies on that geometry.
                // A keyboard pan can put the screen's bounds origin below the band's start.
                let liveTop = min(frame.minY, pageRect.minY)
                let liveRect = CGRect(x: x0, y: liveTop, width: w, height: pageRect.maxY - liveTop)
                columnPage.frame = liveRect
                columnPage.bounds = liveRect
                outgoing.frame = pageRect
                outgoing.bounds = pageRect
                if pageRect.minY > frame.minY && (!leavingFixed.isEmpty || !fixed.isEmpty) {
                    // The shared clip below also admits fixed rows. Only the live page needs a
                    // second crop in that case, so its content cannot spill into those rows.
                    let crop = CALayer()
                    crop.frame = pageRect
                    crop.backgroundColor = UIColor.black.cgColor
                    columnPage.layer.mask = crop
                }
                outgoing.clipsToBounds = false
                if movedClip.superview === outgoing {
                    let f = movedClip.frame, r = f.intersection(pageRect)
                    movedClip.frame = r
                    movedClip.bounds.origin = CGPoint(x: r.minX - f.minX, y: r.minY - f.minY)
                }
                columnClip.clipsToBounds = false
                let mask = CAShapeLayer(), path = CGMutablePath()
                path.addRect(pageRect)
                for f in leavingFixed + fixed.map({ $0.view.convert($0.view.bounds, to: view) }) { path.addRect(CGRect(x: x0, y: f.minY, width: w, height: f.height)) }
                mask.path = path
                columnClip.layer.mask = mask
            }
            columnPage.backgroundColor = view.backgroundColor ?? .systemBackground
            view.insertSubview(columnClip, aboveSubview: scroll)
            columnClip.addSubview(columnPage)
            columnPage.addSubview(scroll)
        }
        // over the pages, the layouts' picture and their sticky boxes' (beside a column under the status bar's strip); in
        // a band, under them
        if let still {
            if !clipped { view.insertSubview(still, belowSubview: screen.document.fixedView) }
            else if slideBand != nil { view.insertSubview(still, belowSubview: columnClip) } else { view.insertSubview(still, aboveSubview: columnClip) }
        }
        for (picture, original, over) in chrome {
            // (in a band they are outside it, in the layouts' picture under the pages, whose own fixed boxes move over
            // them as at rest: a composer with a z-index over the layout's sticky footer; one the positioning paints over
            // the leaving or the entering page's fixed boxes at rest stays over them: the footer after the chat's composer
            // in the document, on the back swipe and on the push to the chat)
            if slideBand == nil || over || positioning.raised.contains(where: { $0.view === original }) {
                view.insertSubview(picture, belowSubview: screen.document.fixedView)
            }
            original.isHidden = true
        }
        if case .crossFade = kind { return runCrossFade(host: host, page: page, scroll: scroll, in: view, entering: entering) }
        if isTabSwitch {
            incomingFixed = column == nil ? fixed.map(\.view) : []
            if column != nil { lowerFixed(of: entering, above: scroll, in: view) } // (they fade or move with the column)
            movers = column == nil ? [scroll] + incomingFixed : [page]
            return runTab(host: host, page: page, in: view, width: w)
        }
        switch kind {
        case .fade, .slide, .crossFade: break
        case .push:
            if slideBand != nil { // (cut at the incoming page's edge: its fixed boxes outside the band go under it too)
                trail.frame = CGRect(x: x0, y: view.bounds.minY, width: w, height: view.bounds.height)
                trail.bounds = trail.frame
                trail.clipsToBounds = true
                host.insertSubview(trail, belowSubview: page)
                trail.addSubview(outgoing)
            } else {
                host.insertSubview(outgoing, belowSubview: page)
            }
            dim.alpha = 0
            outgoing.addSubview(dim)
            if !clipped { incomingFixed = fixed.map(\.view) } else { lowerFixed(of: entering, above: scroll, in: view) }
            host.insertSubview(shadow, aboveSubview: slideBand != nil ? trail : outgoing)
            if clipped { page.addSubview(carrier) } else { host.insertSubview(carrier, aboveSubview: scroll) }
            shadow.place(around: slideBand == nil ? page.frame : pageRect, radius: radius)
            movers = !clipped ? [scroll, carrier] + incomingFixed : slideBand != nil ? [page, lowerLayer] : [page]
            for v in movers + [shadow] { v.transform = CGAffineTransform(translationX: w, y: 0) }
            Self.round(page, radius)
        case .pop:
            // the page below's own fixed boxes (and its sticky boxes raised over them: NNPositioning.raise) go under the
            // outgoing page and move with the document: the live views, lowered out of the fixed layer for the animation
            // (pictures of them needed snapshotView(afterScreenUpdates: true), whose commit showed the page below without
            // the outgoing one for a frame as each back swipe began); again after every layout while it runs (a fixed box
            // mounted or removed puts all of the layer's views back in it: NNBox.setItems); in their order at the end
            lowerFixed(of: entering, above: scroll, in: view)
            dim.alpha = Self.dimAlpha
            if clipped { page.addSubview(carrier) } else { host.insertSubview(carrier, aboveSubview: lowerLayer) }
            host.insertSubview(dim, aboveSubview: !clipped ? carrier : slideBand != nil ? lowerLayer : page)
            host.insertSubview(shadow, aboveSubview: dim)
            host.insertSubview(outgoing, aboveSubview: shadow)
            shadow.place(around: outgoing.frame, radius: radius)
            Self.round(outgoing, radius)
            movers = !clipped ? [scroll, carrier] + incomingFixed : slideBand != nil ? [page, lowerLayer] : [page]
            for v in movers { v.transform = CGAffineTransform(translationX: -w * Self.parallax, y: 0) }
        }
        let animator = UIViewPropertyAnimator(duration: 0.5, timingParameters: Self.spring()) // (the spring sets the duration)
        animator.addAnimations { [self] in
            switch kind {
            case .push:
                for v in movers + [shadow] { v.transform = .identity }
                outgoing.transform = CGAffineTransform(translationX: -w * Self.parallax, y: 0)
                dim.alpha = Self.dimAlpha
                if slideBand != nil { trail.frame.size.width = 0 }
            case .pop:
                for v in movers { v.transform = .identity }
                for v in [outgoing, shadow] { v.transform = CGAffineTransform(translationX: w, y: 0) }
                dim.alpha = 0
            case .fade, .slide, .crossFade: break
            }
        }
        animator.addCompletion { [weak self] position in self?.end(position == .end) }
        self.animator = animator
        NNFrameRate.begin() // pushes, pops and back swipes at the display's top rate (Render/NNFrameRate.swift)
        boosting = true
        if interactive {
            animator.pauseAnimation()
        } else {
            begin(animator, in: view)
        }
    }

    /// While true (each frame), the transition waits at its start: the picture of what goes covers the page that came
    /// (NNRouter.entered: its islands have not mounted, or one waits outside every Suspense boundary), as Chrome shows
    /// the old page until React commits the new one with its client components. Before, a page whose islands mounted
    /// late slid in without them (Racketshop's English home: its white body, the [locale] layout's client root waiting
    /// 0.5 s: C-194; Android NNNavigator.startSlide).
    var waits: (() -> Bool)?

    /// Starts `animator` (touches held), once `waits` lets it.
    private func begin(_ animator: UIViewPropertyAnimator, in view: UIView) {
        holdTouches(in: view)
        guard let waits, waits() else { return animator.startAnimation() }
        // (not started meanwhile: the start is already on the views, the outgoing picture over the moved page. A paused
        // animator resumed from 0 showed its end at once: a push inside a layout whose page has a client component, the
        // islands' one-frame wait, never slid)
        func poll() {
            NNFirstFrame.after { [weak self] in
                guard let self, !self.ended, self.animator === animator, animator.state == .inactive, !self.isInteractive else { return }
                if waits() { poll() } else { animator.startAnimation() }
            }
        }
        poll()
    }

    /// A tab switch's fade-through or slide (after the swap; `movers`: the live content). The outgoing content goes over
    /// the live document, under the layouts' still pictures and the fixed layer; what an interrupted switch left
    /// (`interrupted`) starts the outgoing content where it was and its picture goes on leaving.
    private func runTab(host: UIView, page: UIView, in view: UIView, width w: CGFloat) {
        host.insertSubview(outgoing, aboveSubview: page)
        let left = interrupted?.picture
        if let left { host.insertSubview(left, belowSubview: outgoing) }
        bases = movers.map { ($0, $0.alpha, $0.transform) }
        let startAlpha = interrupted?.alpha ?? 1, start = interrupted?.transform ?? .identity
        let centre = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        // the transform that scales a live view by `s` about the screen's centre and moves it by `dx`, after its own
        func placed(_ v: UIView, _ base: CGAffineTransform, scale s: CGFloat, dx: CGFloat) -> CGAffineTransform {
            let p = v.superview?.convert(centre, from: view) ?? centre
            return base.concatenating(CGAffineTransform(translationX: (1 - s) * (p.x - v.center.x) + dx, y: (1 - s) * (p.y - v.center.y)).scaledBy(x: s, y: s))
        }
        outgoing.transform = start
        outgoing.alpha = startAlpha
        NNFrameRate.begin()
        boosting = true
        switch kind {
        case .slide(let forward):
            let d: CGFloat = forward ? 1 : -1, from = start.tx, by = -d * w - from // (from where the leaving content is now)
            for (v, _, base) in bases { v.transform = placed(v, base, scale: 1, dx: from + d * w) }
            let animator = UIViewPropertyAnimator(duration: 0.5, timingParameters: Self.slideSpring) // (the spring sets the duration)
            let leftStart = left?.transform ?? .identity
            animator.addAnimations { [self] in
                for (v, _, base) in bases { v.transform = base }
                outgoing.transform = start.translatedBy(x: by / max(start.a, 0.01), y: 0)
                left?.transform = leftStart.translatedBy(x: by / max(leftStart.a, 0.01), y: 0)
            }
            animator.addCompletion { [weak self] position in self?.end(position == .end) }
            self.animator = animator
            animator.startAnimation()
        default:
            let scales: Bool = { if case .fade(let s) = kind { return s }; return false }()
            let leftAlpha = left?.alpha ?? 0
            func frame(_ e: CGFloat) {
                let out = 1 - min(e / Self.fadeThreshold, 1), come = min(max((e - Self.fadeThreshold) / (1 - Self.fadeThreshold), 0), 1)
                outgoing.alpha = startAlpha * out
                left?.alpha = leftAlpha * out
                let s = scales ? Self.fadeScale + (1 - Self.fadeScale) * e : 1
                for (v, alpha, base) in bases {
                    v.alpha = alpha * come
                    v.transform = placed(v, base, scale: s, dx: 0)
                }
            }
            frame(0)
            // a block animation, not keyframes inside a property animator: UIKit finished that animator early on iOS 26.4
            // (real taps on the tab bar controller, Halo's Settings -> Portfolio: after ~150 ms, the new content shown at
            // once; nothing took our layers' animations off, UIKit's own tracking ended it); the keys it adds are taken
            // off by `complete` (an interruption), and its completion ends the switch
            let layers = ([outgoing, left].compactMap { $0 } + bases.map(\.view)).map(\.layer)
            let before = layers.map { Set($0.animationKeys() ?? []) }
            UIView.animateKeyframes(withDuration: Self.fadeDuration, delay: 0,
                                    options: [.calculationModeLinear, UIView.KeyframeAnimationOptions(rawValue: UIView.AnimationOptions.curveLinear.rawValue)]) {
                // every 1/120 s, and the moment the outgoing content is gone (e = 35 %): a segment across it would show
                // both contents at once (linear between its ends), which a fade-through never does
                var at: CGFloat = 0
                for x in ((1...54).map { CGFloat($0) / 54 } + [Self.fadeThresholdTime]).sorted() where x > at {
                    UIView.addKeyframe(withRelativeStartTime: Double(at), relativeDuration: Double(x - at)) {
                        frame(x == Self.fadeThresholdTime ? Self.fadeThreshold : Self.emphasized(x))
                    }
                    at = x
                }
            } completion: { [weak self] _ in self?.end(true) }
            fadeKeys = zip(layers, before).flatMap { layer, had in (layer.animationKeys() ?? []).filter { !had.contains($0) }.map { (layer, $0) } }
        }
    }

    /// A segment's `fade`: the outgoing content over the live document and the entering content's fixed boxes (lowered
    /// under it), under the layouts' still pictures and fixed chrome, fades out.
    private func runCrossFade(host: UIView, page: UIView, scroll: UIScrollView, in view: UIView, entering: NNElement?) {
        lowerFixed(of: entering, above: scroll, in: view)
        host.insertSubview(outgoing, aboveSubview: column == nil ? lowerLayer : page)
        let animator = UIViewPropertyAnimator(duration: Self.crossFadeDuration, curve: .easeInOut) { [outgoing] in outgoing.alpha = 0 }
        animator.addCompletion { [weak self] position in self?.end(position == .end) }
        self.animator = animator
        NNFrameRate.begin()
        boosting = true
        begin(animator, in: view)
    }

    /// A tab switch's fade: the animations it added (layer, key), taken off when it is interrupted.
    private var fadeKeys: [(layer: CALayer, key: String)] = []

    /// The live views a tab switch animates, with the opacity and transform they had (given back at the end).
    private var bases: [(view: UIView, alpha: CGFloat, transform: CGAffineTransform)] = []

    /// A running tab switch, now (before another tab is chosen): the incoming content's opacity and transform, and a
    /// picture of the outgoing content where it is, nil once it is gone (a fade past its first 35 %).
    func onScreen() -> Interrupted? {
        guard isTabSwitch, !ended, animator.map({ $0.state != .stopped }) == true || !fadeKeys.isEmpty, let first = bases.first else { return nil } // (.inactive: waiting in `begin`)
        let shown = first.view.layer.presentation() ?? first.view.layer
        var picture: UIView?
        if let going = outgoing.layer.presentation(), going.opacity > 0.01, outgoing.superview != nil,
           let p = outgoing.snapshotView(afterScreenUpdates: false) {
            p.bounds = outgoing.bounds
            p.center = outgoing.center
            p.transform = going.affineTransform()
            p.alpha = CGFloat(going.opacity)
            p.isUserInteractionEnabled = false
            picture = p
        }
        return Interrupted(alpha: CGFloat(shown.opacity) / max(first.alpha, 0.01), transform: shown.affineTransform(), picture: picture)
    }

    /// How far the moving page goes: the column's width, else the screen's.
    var travel: CGFloat { column.map { $0.upperBound - $0.lowerBound } ?? screen?.view.bounds.width ?? 0 }
    /// What moves the live document in: the scroll view with the carried views and fixed boxes, or the column's page.
    private var movers: [UIView] = []

    /// The entering content's fixed boxes go into `lowerLayer`, over the scroll view (`lower`).
    private func lowerFixed(of entering: NNElement?, above scroll: UIView, in view: UIView) {
        guard let screen else { return }
        let layer = screen.document.positioning.fixedRoot.view.contentView
        lowerLayer.bounds = layer.bounds
        lowerLayer.center = layer.superview?.convert(layer.center, to: view) ?? view.center
        lowerLayer.isUserInteractionEnabled = false
        // (in a band: over the live page in the clip, not in it: they show outside the band too)
        if slideBand != nil { columnClip.insertSubview(lowerLayer, aboveSubview: columnPage) } else { scroll.superview?.insertSubview(lowerLayer, aboveSubview: scroll) }
        incomingFixed.append(lowerLayer)
        lowering = entering
        lower()
        layoutObserver = NotificationCenter.default.addObserver(forName: NNDocument.didLayout, object: screen.document, queue: nil) { [weak self] _ in
            MainActor.assumeIsolated { self?.lower() }
        }
    }

    /// The entering content's views in the fixed layer (its fixed boxes, its sticky boxes raised over them) go
    /// under the outgoing page, in their order there; a lowered view the layer no longer has (its box left) goes.
    private func lower() {
        guard let screen, lowerLayer.superview != nil else { return }
        let positioning = screen.document.positioning, layer = positioning.fixedRoot.view.contentView
        let boxes = positioning.fixedRoot.items + positioning.raised
        for v in lowerLayer.subviews where !boxes.contains(where: { $0.view === v }) { v.removeFromSuperview() }
        for v in layer.subviews where boxes.contains(where: { $0.view === v && $0.owner.map { Self.isInside($0, lowering) } == true }) {
            lowerLayer.addSubview(v)
        }
    }

    private func holdTouches(in view: UIView) {
        cover.frame = view.bounds
        view.addSubview(cover) // on top: the touch ends there
    }

    /// Interactive pop: the finger moved; `fraction` of `travel`.
    func update(_ fraction: CGFloat) {
        guard document == nil else { return } // (UIKit's swipe)
        animator?.fractionComplete = min(max(fraction, 0), 1)
    }

    /// Interactive pop: the finger lifted. Completes when it moved far or fast enough to the right, else cancels.
    func finish(velocity: CGFloat) {
        guard document == nil else { return }
        let width = travel
        guard let animator, width > 0 else { return end(true) }
        let fraction = animator.fractionComplete
        let complete = velocity > 300 || (fraction > 0.5 && velocity > -300)
        animator.isReversed = !complete
        let remaining = complete ? 1 - fraction : fraction
        // the finger's speed toward the end it goes to, relative to the distance left, at most ω: a critically damped
        // spring that starts faster than ω overshoots (let go at 90 % with 3,000 pt/s: the page below 6.6 pt past its
        // place and back; a flicked cancel: the outgoing page 24 pt past the left edge)
        let speed = min(max((complete ? velocity : -velocity) / max(width * remaining, 1), 0), Self.omega)
        if let view = screen?.view { holdTouches(in: view) }
        animator.continueAnimation(withTimingParameters: Self.spring(velocity: speed), durationFactor: 1)
    }

    /// Ends a running animation at once (another navigation starts).
    func complete() {
        if document != nil { return release() }
        if !fadeKeys.isEmpty, !ended { // (a tab switch's fade: its animations off, then its end)
            for (layer, key) in fadeKeys { layer.removeAnimation(forKey: key) }
            fadeKeys = []
            return end(true)
        }
        guard let animator, animator.state != .stopped else { return }
        if animator.state == .inactive { animator.startAnimation() } // (still waiting: `begin`)
        animator.stopAnimation(false)
        animator.finishAnimation(at: animator.isReversed ? .start : .end)
    }

    /// A document's push or pop that another navigation interrupts (or one the router does not run): UIKit's animation
    /// cannot be cut short (iOS 17-25), so what the transition holds goes back now, before the document changes, as the
    /// slide's `complete` gives it back (the content it took away, whose restored segment takes its views again; the
    /// tab bar it carries), and a picture of the outgoing content moves on in its place until UIKit ends (`end`). Before
    /// this, the router let go of the transition and its end never came: the opaque outgoing view stayed over the screen
    /// in the view controller below, blank after the history went back to it.
    func release() {
        guard !ended else { return }
        if let host = outgoing.superview, let picture = outgoing.snapshotView(afterScreenUpdates: false) {
            picture.frame = outgoing.frame
            picture.isUserInteractionEnabled = false
            host.insertSubview(picture, aboveSubview: outgoing)
            standIn = picture
        }
        end(true)
    }
    private var ended = false
    private var standIn: UIView?

    private func end(_ completed: Bool) {
        // (released already: UIKit's animation ended, only its picture is left)
        guard !ended else { standIn?.removeFromSuperview(); standIn = nil; return }
        ended = true
        fadeKeys = []
        if boosting { NNFrameRate.end(); boosting = false }
        cover.removeFromSuperview()
        guard let screen else { onEnd?(completed); onEnd = nil; return }
        let scroll = screen.scrollView
        for v in [scroll, outgoing, shadow, carrier, columnPage] + incomingFixed { v.transform = .identity }
        for (v, alpha, transform) in bases { v.alpha = alpha; v.transform = transform }
        bases = []
        outgoing.alpha = 1
        interrupted?.picture?.removeFromSuperview()
        interrupted = nil
        if columnClip.superview === screen.view { // the scroll view back in its place in the screen
            // (the outgoing page stays in the window: a cancelled pop's focused field keeps its first responder, below)
            if outgoing.isDescendant(of: columnClip) { screen.view.insertSubview(outgoing, belowSubview: columnClip) }
            screen.view.insertSubview(scroll, aboveSubview: columnClip)
            columnClip.removeFromSuperview()
        }
        Self.round(scroll, 0)
        Self.round(outgoing, 0)
        let carried = self.carried
        self.carried = []
        for (v, home) in carried {
            v.removeFromSuperview()
            home?()
        }
        carrier.removeFromSuperview()
        if completed { // a field of the page that left goes with it (its keyboard's hide notification before the views leave)
            NNDocumentStack.firstResponder(in: outgoing)?.resignFirstResponder()
        } else { // cancelled: the restored segment takes its views back (unpop) while they are in the window, so a field in
            // them keeps the first responder (removed with `outgoing` first, UIKit resigned it: the keyboard dropped)
            for (v, center) in moved where v.superview === movedClip { v.center = center } // (their place in the document)
            for (v, home, center) in movedFixed where v.superview === outgoing { home.addSubview(v); v.center = center } // (the layout restacks it)
            let done = onEnd
            onEnd = nil
            done?(false)
            restoreScrollers()
        }
        for (v, _, center) in movedFixed where v.superview === outgoing { v.removeFromSuperview(); v.center = center } // (parked with its page)
        movedFixed = []
        // the moved views leave with the parked or freed segment (a restored one took its views back already)
        for (v, center) in moved where v.superview === movedClip {
            v.removeFromSuperview()
            v.center = center
        }
        moved = []
        NNDocumentStack.adopt(travelling, by: screen) { outgoing.removeFromSuperview() } // (out of the leaving controller's view first: UIKit's check)
        travelling = []
        trail.removeFromSuperview()
        columnClip.layer.mask = nil
        columnPage.layer.mask = nil
        still?.removeFromSuperview()
        still = nil
        dim.removeFromSuperview()
        shadow.removeFromSuperview()
        // the lowered views go back into the fixed layer in the positioning's paint order (the document's layout set their
        // centers meanwhile in the fixed layer's coordinates, which are the lowering layer's)
        if let observer = layoutObserver { NotificationCenter.default.removeObserver(observer) }
        layoutObserver = nil
        if lowerLayer.superview != nil {
            screen.document.positioning.restack()
            lowerLayer.subviews.forEach { $0.removeFromSuperview() } // (boxes gone meanwhile)
            lowerLayer.removeFromSuperview()
        }
        for (picture, original, _) in chrome {
            picture.removeFromSuperview()
            original.isHidden = false
        }
        scroll.backgroundColor = nil
        animator = nil
        let done = onEnd
        onEnd = nil
        done?(completed)
        if !completed { restoreScrollers() }
    }

    /// A cancelled pop: the layouts' scroll views around the content that came back are where they were (its field,
    /// revealed above the keyboard by one of them, stays revealed; the swap had brought them back to the new end).
    private func restoreScrollers() {
        let scrollers = self.scrollers
        self.scrollers = []
        guard !scrollers.isEmpty else { return }
        screen?.view.layoutIfNeeded() // (their content sizes: the restored content's; NNBoxView keeps an offset inside them)
        for (sv, offset) in scrollers where sv.window != nil && sv.contentOffset != offset { sv.contentOffset = offset }
    }
}

/// The soft shadow of the page that moves over the other one: a shadow of its own shape (its rounded corners too: a
/// square strip along its edge showed as a straight band beside the round corners
/// §1). The page's other edges are off screen.
private final class NNEdgeShadow: UIView {
    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = nil
        // as faint as UINavigationController's on iOS 26 (native-document-push §3)
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = NNEdgeShadow.opacity
        layer.shadowRadius = NNEdgeShadow.radius
        layer.shadowOffset = .zero
    }

    static let opacity: Float = 0.04
    static let radius: CGFloat = 9

    /// The shadow of a page at `frame` whose corners have `radius`.
    func place(around frame: CGRect, radius: CGFloat) {
        transform = .identity
        self.frame = frame
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: radius).cgPath
    }

    required init?(coder: NSCoder) { fatalError("not used") }
}

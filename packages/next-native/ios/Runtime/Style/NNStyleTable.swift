// Decoder for the style table v1 (styles.json), pre-indexed for fast lookups:
// every entry's condition is parsed once and its props are decoded into (NNProp, value) declarations with
// shorthands expanded in place, which keeps the cascade order of styles.md §4 ("expand at apply time").

import Foundation

public struct NNDecl: Equatable, Sendable {
    public let prop: NNProp
    public let value: NNStyleValue
    /// A logical declaration (`margin-inline-start`, `border-start-end-radius`): `prop` is its left-to-right side, which
    /// an rtl box mirrors (NNProp.mirrored) in the cascade (NNStyleResolver.specified), so logical and physical
    /// declarations still override each other in cascade order.
    public var flips = false
    /// A style attribute's `!important` declaration (NNInlineStyle.decls): above every author declaration, the
    /// `!important` ones too (CSS Cascade 5 §6.1; NNStyleResolver.specified).
    public var important = false
}

final class NNStyleEntry: @unchecked Sendable { // a reference, as Android's: rule sets list them (a copy per rule set was
    // ~45 MB of the iOS radix-themes /sink page's footprint, android-heap-per-box); changed once built only by
    // NNStyleTable.scriptVar (main thread), which every rule set listing it then sees
    let order: Int
    let condition: NNCondition
    private(set) var decls: [NNDecl]
    /// Element-local custom properties the entry sets (`--tw-ring-color`…): read by composed values.
    private(set) var vars: [(name: String, value: String)]
    /// `--native-*` custom properties the entry sets (SPEC §10; NNNativeStyle.swift).
    let native: [(name: String, value: String)]
    /// Structural conditions beyond the class/tag the entry is filed under.
    let selector: NNSelector?
    /// What the entry's result depends on: its condition, its selector, and cq* units in its values (`.container`).
    let dependency: NNStyleDependency
    /// A route-scoped sheet's entry: the sheet's index (NNStyleTable.loadSheets); -1 for the global sheets'.
    let sheet: Int32
    /// Tables with route-scoped sheets: the run of entries only source order separates (styles.json `groups`), inside
    /// which the sheets' insertion order decides.
    let group: Int32
    /// A run-time stylesheet's entry (NNStyleTable.setRuntimeSheets): its place beside the build's entry of the same
    /// order, negative before it, positive after it (runtime/web/sheets.js); 0 for the build's entries.
    let tie: Int32
    /// A run-time entry's `!important` (the build's are by order: importantEntries).
    let runtimeImportant: Bool

    init(order: Int, condition: NNCondition, decls: [NNDecl], vars: [(name: String, value: String)],
         native: [(name: String, value: String)], selector: NNSelector?, dependency: NNStyleDependency, sheet: Int32 = -1,
         group: Int32 = 0, tie: Int32 = 0, runtimeImportant: Bool = false) {
        self.order = order; self.condition = condition; self.decls = decls; self.vars = vars; self.native = native
        self.selector = selector; self.dependency = dependency; self.sheet = sheet; self.group = group
        self.tie = tie; self.runtimeImportant = runtimeImportant
        updatePartVars()
    }

    /// The table can replace precomputed values with CSS templates on the first script write.
    /// Keep these names on the entry so rule sets already in use see the new dependencies.
    fileprivate private(set) var partVars: Set<String> = []

    fileprivate func replaceDeclarations(_ next: [NNDecl], _ variables: [(name: String, value: String)],
                                         targets: Set<NNProp>, names: Set<String>) {
        decls = decls.filter { !targets.contains($0.prop) } + next
        vars = vars.filter { !names.contains($0.name) } + variables
        updatePartVars()
    }

    private func updatePartVars() {
        guard !condition.pseudo.isEmpty || condition.atoms.contains(.state(.placeholder)) else { return }
        var out: Set<String> = []
        func names(_ v: NNStyleValue) {
            switch v {
            case .template(let t): out.formUnion(NNStyleTable.varNames(t))
            case .list(let l): l.forEach(names)
            case .object(let o): o.values.forEach(names)
            default: break
            }
        }
        for d in decls { names(d.value) }
        for v in vars { out.formUnion(NNStyleTable.varNames(v.value)) }
        partVars = out
    }

    /// The user agent's (orders below `uaEntries`); a run-time entry is the author's.
    func isUA(_ uaEntries: Int) -> Bool { tie == 0 && order < uaEntries }
    /// An author `!important` entry (orders from `importantEntries`, or a run-time one's own flag).
    func isImportant(_ importantEntries: Int) -> Bool { tie == 0 ? order >= importantEntries : runtimeImportant }
}

/// The entries that can apply to one (tag, classes, parent classes) combination, sorted by cascade order.
public struct NNRuleSet {
    let entries: [NNStyleEntry]
    /// Which environment or tree changes can change the result.
    public let dependency: NNStyleDependency
    /// Class names absent from the table (typos or classes Tailwind never generated).
    public let unknownClasses: [String]
    /// The pseudo-elements (`.before`, `.after`) some entry gives `content`: only then is a ::before/::after box
    /// resolved for the element (DOM/NNGeneratedContent); `.firstLetter` when some entry styles its ::first-letter;
    /// `.marker` when some entry gives its ::marker `content` (DOM/NNListMarker); `.detailsContent` when some entry styles
    /// a details' ::details-content (DOM/NNDetails).
    /// Empty for almost every element (preflight's `::before` rules set no content), which keeps the common path free.
    public internal(set) var generates: NNElementState = []
    /// Some entry is an `@starting-style` one (the `starting` atom): only then is a starting style resolved for an
    /// element that had no before-change style (NNDocument.startingStyle). False for almost every element.
    public internal(set) var hasStarting = false
    /// The compounds of ancestors whose sibling position some entry's selector reads (NNSelector.positionAncestors):
    /// empty for almost every element.
    var positionAncestors: [NNSelector.Compound] = []

    /// The universal focus-visible rules make even html depend on state. Only
    /// entries testing a changed bit can affect the press.
    func readsState(_ changed: NNElementState) -> Bool {
        entries.contains { entry in
            if let selector = entry.selector, !selector.states.isDisjoint(with: changed) { return true }
            return entry.condition.atoms.contains { atom in
                switch atom {
                case .state(let s), .notState(let s): return !s.isDisjoint(with: changed)
                default: return false
                }
            }
        }
    }

    /// Control parts and pseudo-elements can read inherited properties after the host cascade.
    /// Their entries are shared by all matching elements, including after a script variable switch.
    func partReads(anyOf changes: Set<String>) -> Bool {
        entries.contains { !$0.partVars.isEmpty && !changes.isDisjoint(with: $0.partVars) }
    }
}

public struct NNFontFace: Sendable {
    public var weight: ClosedRange<Double>
    public let italic: Bool
    /// Bundle-relative font files; the first is the primary (latin) subset, the rest are unicode-range subsets.
    public let files: [String]
    /// The files' unicode-range as (first, last) code point pairs; nil: a file without one (every character).
    public var ranges: [UInt32]? = nil
    /// `size-adjust` (CSS Fonts 5 §4.9): the face's glyphs and metrics at this multiple of the font size.
    public var sizeAdjust: Double = 1
    /// `font-stretch` (CSS Fonts 4 §4.4): the face's widths in percent (100: normal).
    public var stretch: ClosedRange<Double> = 100...100
    /// `font-weight` / `font-stretch` descriptors `auto` (absent: CSS Fonts 4 §4.5's initial value): the ranges of the
    /// face's `wght` / `wdth` axes once its file is read (NNFontRegistry.faces), normal for a face without the axis.
    public var autoWeight = false, autoStretch = false
    /// The `font-variation-settings` descriptor (`"wdth" 125, "wght" 600.7`): over the axes of font-weight and
    /// font-stretch, under the property's (CSS Fonts 4 §7.2).
    public var variations: String? = nil
    /// The metrics override descriptors (CSS Fonts 4 §4.10: `ascent-override`, `descent-override`, `line-gap-override`)
    /// as fractions of the used font size, nil each where `normal` (the font's own): the face's CSS line metrics.
    public var ascentOverride: Double? = nil, descentOverride: Double? = nil, lineGapOverride: Double? = nil
    /// The `font-feature-settings` descriptor (CSS Fonts 4 §4.8) as the property's text (`"smcp" 1`): under the
    /// element's font-variant and font-feature-settings (§7.2).
    public var features: String? = nil
}

/// One @keyframes stop: offset 0…1 and its declarations (`animationTimingFunction` = easing to the next stop). A
/// keyframe selector with a timeline range name (`entry 20%`) has the name in `range` and its fraction in `offset`:
/// placed on a view timeline as the animation plays (NNBoxAnimations.layout), ignored by any other (Chrome 158).
public struct NNKeyframe {
    public let offset: Double
    public let decls: [NNDecl]
    public var range: String? = nil
}

/// The route-scoped sheets of a tree, as a browser document has them (NNStyleTable.loadSheets): those the payloads it
/// showed linked, by the order they were inserted: only their entries apply, as a browser keeps every stylesheet a
/// navigation inserted, and within a cascade group (`NNStyleEntry.group`) a sheet inserted later wins
///. A soft navigation adds to the shown tree's set; another root layout's tree (a
/// full load in Next) gets a new one, and the tree it replaced keeps its own for going back (NNDocument.sheets).
public final class NNSheetSet {
    fileprivate(set) var rank: [Int32: Int32] = [:]
    fileprivate var groupRanks: [Int] = []
    fileprivate var cache: [String: NNRuleSet] = [:]
    /// The table's run-time sheets generation the cache is of (NNStyleTable.setRuntimeSheets).
    fileprivate var generation = 0
    /// The table whose sheets `rank` names (loadSheets): a set of another table (dev's previous one) is built again
    /// from its links (NNDocument.showSheets).
    public fileprivate(set) weak var owner: NNStyleTable?
    /// The set a new table built from this one's links while a document showed it (NNDocument.setStyles): a history
    /// entry recorded with this set shows that one, with the sheets the document inserted since (Chrome keeps them until
    /// a full load: /x after /y → back has y's rules).
    public internal(set) var successor: NNSheetSet?
    /// Unique to the set as its sheets are now (a new one when loadSheets adds to it): an element's rules matched against
    /// the set name it (NNElement.rulesStamp), so a tree parked under it keeps them for going back (NNDocument.restyleAll).
    public fileprivate(set) var stamp = NNSheetSet.nextStamp()
    private static var stamps = 0
    fileprivate static func nextStamp() -> Int { stamps &+= 1; return stamps }
    public init() {}
}

public final class NNStyleTable {
    /// Per bundle, also available before the renderer materializes server rows.
    var virtualList: String?
    public enum DecodeError: Error { case notATable, unsupportedVersion(Int) }

    /// The root element's font size, which rem lengths are of: the converter's (every rem folded to px but inline styles'
    /// and runtime keyframes'), or with `remRuntime` the root's computed font size, set by the document as it styles
    /// <html> (NNDocument.rootFontChanged).
    public internal(set) var rem: Double
    /// The rem the converter folded the table's lengths to (`rem` at load).
    public let foldedRem: Double
    /// The table keeps rem lengths (`.rem`, `Nrem` in text) for the runtime: <html>'s font size can change at run time
    /// (converter index.ts rootFontSize).
    public let remRuntime: Bool
    /// The app opts into the OS text size (`<meta name="text-scale" content="scale">`): Android's initial font size
    /// follows the font scale (`medium`); iOS keeps Safari's, which takes no such opt-in.
    public let textScale: Bool
    /// The initial font size (`medium`, the root's when nothing sets it, of rem in the root's own font-size): 16, or
    /// round(16 × fontScale) on Android with `textScale`.
    public internal(set) var medium: Double = 16
    /// The user agent's normal entries: orders 0 ..< uaEntries (SVG presentation attributes go after them).
    public let uaEntries: Int
    /// The author's `!important` entries: orders importantEntries … (the user agent's important ones after them; .max: none).
    public let importantEntries: Int
    /// Whether any value holds the converter's `light-dark(…)` template (light-dark() or a system color that differs by
    /// color scheme): only then do finished templates resolve it (NNStyleResolver.compute). Most apps ship
    /// lightningcss's var() polyfill instead.
    public let lightDark: Bool
    /// `@position-try` rules by name (CSS Anchor Positioning 1 §5.2): each one's declarations (DOM/NNAnchors).
    public let positionTry: [String: [NNProp: NNStyleValue]]
    public let fonts: [String: [NNFontFace]]
    /// The metrics of the font a computed style selects, for the font-relative units (`ch`, `ex`, `cap`, `ic`, `lh`):
    /// set by the document from its fonts (NNFonts.units); nil (the macOS tests) uses CSS's fallbacks (NNFontUnits).
    public var fontUnits: ((_ family: String, _ size: Double, _ weight: Double, _ italic: Bool, _ lang: String?, _ adjust: String?) -> NNFontUnits)?
    /// The root element's style (set by the document as it styles <html>): the root font units (`rch`, `rex`, `rcap`,
    /// `ric`, `rlh`) are its font's, at `rem`; nil: CSS's fallbacks.
    public var rootStyle: NNComputedStyle?
    /// The stylesheet's @keyframes, and those an inline style defines at run time (`define(keyframes:)`).
    public private(set) var keyframes: [String: [NNKeyframe]]
    /// Keyframes defined at run time: an inline style's `$keyframes` (the Motion shim's repeating animations and its
    /// per-key transform timings: runtime/shims/motion.js) and run-time sheets' @keyframes (setRuntimeSheets), a JSON object of name → [[offset, {style object}]…], each
    /// stop's declarations parsed as an inline style's (`animationTimingFunction`: its easing to the next stop). Names
    /// are the shim's (content hashes) or a run-time sheet's; a text that already defines what stands is skipped. Kotlin twin:
    /// NNStyleTable.defineKeyframes.
    /// `missing`: only names the table has none of (a prepended run-time sheet's @keyframes: setRuntimeSheets).
    public func define(keyframes text: String, missing: Bool = false) {
        guard !definedKeyframes.contains(text), let data = text.data(using: .utf8),
              let all = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        definedKeyframes.insert(text)
        for (name, list) in all {
            guard let stops = list as? [[Any]], !missing || keyframes[name] == nil else { continue }
            // a text whose name this one redefines is no longer what stands: defined again, it applies again (a
            // run-time sheet going A -> B -> A)
            if let was = keyframeSource.updateValue(text, forKey: name), was != text { definedKeyframes.remove(was) }
            keyframes[name] = stops.compactMap { stop in
                guard stop.count == 2, let offset = (stop[0] as? NSNumber)?.doubleValue, let decls = stop[1] as? [String: Any] else { return nil }
                var style = NNOrderedMap<Any>()
                for k in decls.keys.sorted() { style.set(k, decls[k]!) }
                return NNKeyframe(offset: offset, decls: NNInlineStyle.decls(style, fonts: fonts, rem: rem))
            }.sorted { $0.offset < $1.offset }
        }
    }
    private var definedKeyframes = Set<String>()
    /// The text that last defined each name (define(keyframes:)).
    private var keyframeSource = [String: String]()
    /// @property initial values of element-local vars (template text).
    let initialVars: [String: String]
    /// The custom properties `:root` declares (`--popover`, `--radius`…), light and dark (the dark set lists what differs):
    /// what `var()` in an inline `style` object, and the resolver's var() an ancestor does not set, resolve against.
    private var rootVars: (light: [String: String], dark: [String: String])
    /// The CSS text of the root vars the converter typed (a color as hex, a length as px), per scheme: what
    /// `getComputedStyle(<html>).getPropertyValue("--x")` answers in islands (customVar), as Chrome serializes them.
    private let rootVarText: (light: [String: String], dark: [String: String])
    /// Root vars whose value reads other vars (`--default-font-family: var(--font-geist-sans)`, a next/font class's var):
    /// the root element resolves them against its own (NNStyleResolver), and every element inherits what it gets.
    private(set) var rootTemplates: [String]
    /// What a root template that is invalid on the root element is: missing for every element (no fallback to its text).
    static let invalidVar = "\u{0}invalid"
    /// Element-local custom properties (`@property … inherits: false`): every other one an element sets inherits.
    let localVars: Set<String>

    // An index and a count answer ordinary nth-child. Visibility that depends on
    // sibling content needs the actual element sequence, even outside the viewport.
    private var siblingVisibility = Set<ObjectIdentifier>()
    private var visibilityAncestors: [(Int32, NNSelector.Compound)] = []
    var hasSiblingVisibility: Bool { !siblingVisibility.isEmpty || !visibilityAncestors.isEmpty }

    private static func needsSiblings(_ c: NNSelector.Compound) -> Bool {
        !c.nthOf.isEmpty || c.relations.contains { $0.combinator == "+" || $0.combinator == "~" }
            || c.has.contains { $0.combinator == "+" || $0.combinator == "~" }
            || c.negations.contains(where: needsSiblings) || c.pseudos.contains { item in
                switch item.0 {
                case .nth(_, _, _, let ofType), .only(let ofType): return ofType
                default: return false
                }
            }
    }

    func needsSiblingElements(_ row: (tag: String, className: String), in parentClasses: String) -> Bool {
        if !siblingVisibility.isEmpty {
            let entries = rules(tag: row.tag, className: row.className, parentClassName: parentClasses).entries
            if entries.contains(where: { siblingVisibility.contains(ObjectIdentifier($0)) }) { return true }
        }
        guard !visibilityAncestors.isEmpty else { return false }
        let names = Self.classNames(row.className)
        return visibilityAncestors.contains { sheet, c in
            (sheet < 0 || sheets.rank[sheet] != nil) && (c.tag == nil || c.tag == row.tag)
                && c.classes.allSatisfy { names.contains($0) }
        }
    }
    /// Dark mode themed on <html> (`.dark { --vars }`, `:root[data-theme=dark] { --vars }`, Mantine's
    /// `[data-mantine-color-scheme='dark']`): the dark scheme is <html> having this class (attribute "class") or attribute
    /// value, as a theme shim sets it (NNDocument.setRootTheme), not the system appearance.
    public let darkRoot: (attribute: String, value: String)?
    /// With darkRoot: the dark scheme is <html>'s theme or the system's appearance (a media block on :root with the theme
    /// block's tokens: Tailwind's `@custom-variant dark` over both; StyleTable.darkSystem).
    public let darkSystem: Bool
    /// With darkSystem: a light theme on <html> (`:root.light`) that beats the media block: the system's dark is the
    /// scheme only without it (StyleTable.lightRoot).
    public let lightRoot: (attribute: String, value: String)?
    /// Classes whose elements other elements' styles depend on (relation compounds: `group`, `peer`…).
    public private(set) var relationClasses: Set<String> = []
    /// An entry sets a counter property or reads counters in `content` (the document then evaluates CSS counters).
    public private(set) var usesCounters: Bool = false
    /// Classes of related elements tested with :has() (`group-has-*`): structure changes below one restyle its subtree.
    public private(set) var relationHasClasses: Set<String> = []
    /// Related compounds with a :has() and no class (NNSelector.relationHasOthers). Empty for most apps.
    private(set) var relationHasOthers: [NNSelector.Compound] = []
    /// The props their :has() conditions test (NNSelector.hasProps) and the classes: only a change of one of these below
    /// them restyles their subtrees (any className or `checked` change restyled the whole document, Racketshop's `<html>`).
    private(set) var relationHasOthersProps: Set<String> = [], relationHasOthersClasses: Set<String> = []
    /// Relation compounds that may be <html>'s with a descendant :has() (NNSelector.rootHasCompounds): web islands'
    /// pages mirror what natively matches their arguments (NNWebIslandView.rootHas). Empty for most apps.
    private(set) var rootHasCompounds: [NNSelector.Compound] = []
    /// Attributes whose changes restyle the element's relatives when a relation without classes looks at them
    /// (`details[open] > summary`).
    public private(set) var relationAttributes: Set<String> = []
    /// Every attribute name tested by any selector in this table (O(1) guard for value-echo no-ops).
    public private(set) var usedAttributes: Set<String> = []
    private(set) var invalidation = NNAttributeIndex()
    /// A data attribute whose relations reach only into the element's own subtree.
    private(set) var subtreeAttributes: Set<String> = []
    /// The props :has() compounds test (NNSelector.hasProps): changing one restyles the elements above that read it.
    public private(set) var hasProps: Set<String> = []
    /// The compounds an element of a web island may be tested against, as CSS (NNSelector.islandQueries): its page
    /// answers them (NNWebIslandView). Empty for most apps: no :has() and no sibling relation.
    public private(set) var islandQueries: [String] = []
    /// The element states some entry tests (its condition or a compound of its selector): Forms/NNFormStates keeps the
    /// value-driven form states only when one is.
    public private(set) var usedStates: NNElementState = []
    /// The relation compounds that test states (NNSelector.stateRelations): a state change on an element one can match
    /// restyles the elements it reaches (NNDocument.stateChanged).
    private(set) var stateRelations: [(relation: NNSelector.StateRelation, reach: [NNSelector.Reach])] = []
    /// The states those compounds test: a change of no other one restyles any relative.
    public private(set) var relationStates: NNElementState = []
    let inherited: [Bool]
    /// The inherited properties before NNProp.svgStart (the cascade copies these from the parent: ~30 of 144), and the
    /// SVG properties that do not inherit (reset when the parent's SVG properties are taken as a whole).
    let inheritedProps: [NNProp]
    let svgResets: [NNProp]
    private var tags: [String: [NNStyleEntry]]
    private var classes: [String: [NNStyleEntry]]
    /// Whether a rule selects `.name` (a utility the app's CSS has: NNSegmentTransition.declaredMotion).
    func hasClassRule(_ name: String) -> Bool { classes[name] != nil }
    func isEmptyClass(_ name: String) -> Bool { classes[name]?.isEmpty == true }
    private var children: [String: [NNStyleEntry]]
    /// Entries for the descendants of an element with the class whose subject has no class or type (`.x *`, Tailwind 4's
    /// `**:` variants), their selectors keeping the whole chain.
    private var descendants: [String: [NNStyleEntry]]
    /// The classes `descendants` files entries under: an element's ancestors having some of them select those entries.
    public private(set) var descendantClasses: Set<String>
    /// Some entry is an `@starting-style` one (NNRuleSet.hasStarting): only then does a subtree shown again after
    /// `display: none` restyle to find its starting styles (NNDocument.resolveStyles).
    public private(set) var hasStarting: Bool
    /// The rule sets resolve against (cache included): the route-scoped sheets of the tree being styled (NNDocument
    /// sets its own), else of the one shown last. A table without route-scoped sheets has only this one.
    public var sheets = NNSheetSet()
    /// Route-scoped sheets (styles.json `sheets`, by their path below /_next/) and those only some root layouts load.
    private let sheetIndex: [String: Int32]
    private let rootSheets: Set<Int32>
    /// next/dynamic imports' sheets (styles.json `sheetChunks`): a sheet and the chunks a shown payload's scripts must all
    /// name (the page that loads the import).
    private let sheetChunks: [(sheet: Int32, chunks: [String])]
    public var loadedSheets: Set<Int32> { Set(sheets.rank.keys) }
    /// Whether `set` (of this table) holds a sheet only some root layouts load: going back to a page that linked no
    /// stylesheet starts its set again then (NNDocument.showSheets). Android: NNStyleTable.holdsRootSheets.
    func holdsRootSheets(_ set: NNSheetSet) -> Bool { set.owner === self && set.rank.keys.contains(where: rootSheets.contains) }
    /// styles.json `groups` (tables with route-scoped sheets).
    private let groups: [Int]
    private var layerDeclarations: [Int32: [(Int, Int)]] = [:]
    /// styles.json `cascade` (layers, runs, end): where run-time stylesheets' rules go (runtime/web/sheets.js asks for it:
    /// NNFormsBridge "styleCascade"); nil in a table from before them.
    public private(set) var cascade: [String: Any]?
    /// The run-time sheets' entries set last (setRuntimeSheets), and how many times they changed: a rule set cached
    /// before (NNSheetSet.cache, of any tree) is dropped when its generation is older.
    private var runtimeSheetsJSON = ""
    private var generation = 0
    /// The run-time sheets the app's islands set last, for a table loaded later in the same run (dev: a CSS edit swaps the
    /// table; the scripts that inserted them do not run again).
    public static var lastRuntimeSheets: String?

    /// Run-time stylesheets (`<style>` elements scripts insert, runtime/web/sheets.js files their rules): `json` holds
    /// all the document has, as entries filed as the build's (`{tags, classes, children, descendants}` of [order, cond,
    /// {"$inline": [[key, value]…]}, match | null, tie, important]); they replace those set before. Declarations are
    /// typed as an inline style's (NNInlineStyle: the converter's value rules); the custom properties they declare switch
    /// the build's entries reading them to templates (scriptVar). Whether the entries changed: the caller restyles the
    /// documents styling with this table. Kotlin twin: NNStyleTable.setRuntimeSheets.
    @discardableResult
    public func setRuntimeSheets(_ json: String) -> Bool {
        guard json != runtimeSheetsJSON, case .object(let root)? = try? FlightJSONReader.parse(ArraySlice(Data(json.utf8)), revive: false) else { return false }
        runtimeSheetsJSON = json
        var starting = false
        func merge(_ map: inout [String: [NNStyleEntry]], _ key: String) {
            for (k, list) in map where list.contains(where: { $0.tie != 0 }) {
                let own = list.filter { $0.tie == 0 }
                map[k] = own.isEmpty ? nil : own
            }
            for (k, raws) in root[key]?.tableListsOfLists ?? [:] {
                var list = map[k] ?? []
                for raw in raws {
                    guard let e = runtimeEntry(raw) else { continue }
                    if e.condition.starting { starting = true }
                    // after the entries of a lower order or of its own order with a lower tie (the build's: 0)
                    let at = list.firstIndex { $0.order > e.order || ($0.order == e.order && $0.tie > e.tie) } ?? list.endIndex
                    list.insert(e, at: at)
                }
                if !list.isEmpty { map[k] = list }
            }
        }
        merge(&tags, "tags")
        merge(&classes, "classes")
        merge(&children, "children")
        merge(&descendants, "descendants")
        descendantClasses = Set(descendants.keys)
        if starting { hasStarting = true }
        deriveSets()
        // a custom property a run-time rule declares (`:root { --brand: … }`, `.scope { --brand: … }`): the build's
        // rules reading it had the build's value substituted; they take their templates, as for a script's setProperty
        var declared = Set<String>()
        for bucket in [tags, classes, children, descendants] { for list in bucket.values { for e in list where e.tie != 0 { for v in e.vars { declared.insert(v.name) } } } }
        for name in declared.sorted() { _ = scriptVar(name) }
        // their @keyframes (sheets.js): an appended sheet's over the build's of the same name, a prepended sheet's only
        // where the build has none (a removed sheet's stay defined)
        if let k = root["keyframes"]?.stringValue { define(keyframes: k) }
        if let k = root["keyframesBefore"]?.stringValue { define(keyframes: k, missing: true) }
        generation += 1
        sheets.cache.removeAll()
        return true
    }

    private func runtimeEntry(_ raw: [FlightValue]) -> NNStyleEntry? {
        guard raw.count == 6, let order = raw[0].tableInt, let cond = raw[1].stringValue, let pairs = raw[2].tableObject?["$inline"]?.tableArray,
              let tie = raw[4].tableInt else { return nil }
        var style = NNOrderedMap<Any>()
        for p in pairs { if let kv = p.tableStrings, kv.count == 2 { style[kv[0]] = kv[1] } }
        let condition = NNCondition(cond)
        let selector = raw[3].tableObject.map(NNSelector.init(json:))
        let decls = NNInlineStyle.decls(style, fonts: fonts, rem: rem)
        var dependency = condition.dependency.union(selector?.dependency ?? [])
        if decls.contains(where: { NNEnvLength.usesContainerUnits($0.value) }) { dependency.insert(.container) }
        let vars = NNInlineStyle.vars(style).sorted { $0.key < $1.key }.map { (name: $0.key, value: $0.value) }
        let native = NNInlineStyle.native(style).sorted { $0.key < $1.key }.map { (name: $0.key, value: $0.value) }
        return NNStyleEntry(order: order, condition: condition, decls: decls, vars: vars, native: native, selector: selector, dependency: dependency,
                            group: groups.isEmpty ? 0 : Int32(Self.group(of: order, in: groups)), tie: Int32(tie), runtimeImportant: raw[5].tableInt == 1)
    }
    public var hasScopedSheets: Bool { !sheetIndex.isEmpty }

    public init(json: Data) throws {
        // read as parsed, without a Foundation copy ([String: Any], NSNumber) and its `as?` casts: at launch the first
        // cast of each type pair searches every loaded image's protocol conformances, ~40 % of the table's decode on
        // the simulator
        guard case .object(let root) = try FlightJSONReader.parse(ArraySlice(json), revive: false) else { throw DecodeError.notATable }
        let version = root["v"]?.tableInt ?? 0
        guard version == 1 else { throw DecodeError.unsupportedVersion(version) }
        rem = root["rem"]?.tableDouble ?? 16
        foldedRem = rem
        if case .bool(true)? = root["remRuntime"] { remRuntime = true } else { remRuntime = false }
        if case .bool(true)? = root["textScale"] { textScale = true } else { textScale = false }
        uaEntries = root["ua"]?.tableInt ?? 0
        importantEntries = root["important"]?.tableInt ?? .max
        if case .bool(true)? = root["lightDark"] { lightDark = true } else { lightDark = false }
        darkRoot = root["darkRoot"]?.tableStrings.flatMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
        if case .bool(true)? = root["darkSystem"] { darkSystem = true } else { darkSystem = false }
        lightRoot = root["lightRoot"]?.tableStrings.flatMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
        // the page's @counter-style rules
        NNCounterStyle.define((root["counterStyles"]?.tableObject ?? [:]).dictionary(compactMapping: \.tableObject))
        // the page's @position-try rules (DOM/NNAnchors): each one's declarations by property
        positionTry = (root["positionTry"]?.tableObject ?? [:]).dictionary(compactMapping: { v -> [NNProp: NNStyleValue]? in
            guard let o = v.tableObject else { return nil }
            return Dictionary(Self.decodeDecls(o).decls.map { ($0.prop, $0.value) }, uniquingKeysWith: { _, b in b })
        })
        let inheritedNames = Set(root["inherited"]?.tableStrings ?? [])
        inherited = NNProp.allCases.map { inheritedNames.contains($0.name) }
        inheritedProps = NNProp.coreCases.filter { inheritedNames.contains($0.name) }
        svgResets = NNProp.svgCases.filter { !inheritedNames.contains($0.name) }
        let groups = (root["groups"]?.tableDoubles ?? []).map { Int($0) }
        self.groups = groups
        if let d = root["layerDeclarations"]?.tableDoubles {
            for i in stride(from: 0, to: d.count - 2, by: 3) {
                layerDeclarations[Int32(d[i]), default: []].append((Int(d[i + 1]), Int(d[i + 2])))
            }
        }
        if let c = root["cascade"]?.tableObject {
            var out: [String: Any] = ["layers": c["layers"]?.tableStrings ?? [], "runs": c["runs"]?.tableDoubles ?? [], "end": c["end"]?.tableDouble ?? 0]
            // the folded :root vars' declaration orders (runtime/web/sheets.js: a run-time :root rule before one loses it)
            if let names = c["rootVars"]?.tableStrings, let at = c["rootAt"]?.tableDoubles { out["rootVars"] = names; out["rootAt"] = at }
            cascade = out
        }
        var starting = false
        tags = Self.decodeEntries(root["tags"], groups: groups, starting: &starting)
        classes = Self.decodeEntries(root["classes"], groups: groups, starting: &starting)
        children = Self.decodeEntries(root["children"], groups: groups, starting: &starting)
        descendants = Self.decodeEntries(root["descendants"], groups: groups, starting: &starting)
        hasStarting = starting
        descendantClasses = Set(descendants.keys)
        sheetIndex = Dictionary((root["sheets"]?.tableStrings ?? []).enumerated().map { ($1, Int32($0)) }) { a, _ in a }
        rootSheets = Set((root["rootSheets"]?.tableDoubles ?? []).map { Int32($0) })
        let sheetIndex = sheetIndex
        sheetChunks = (root["sheetChunks"]?.tableArray ?? []).compactMap { v in
            guard let l = v.tableStrings, l.count > 1, let s = sheetIndex[l[0]] else { return nil }
            return (s, Array(l.dropFirst()))
        }
        fonts = Self.decodeFonts(root["fonts"])
        initialVars = root["initial"]?.tableStringMap ?? [:]
        let vars = root["vars"]?.tableObjects ?? [:]
        func text(_ set: FlightObject?) -> [String: String] {
            (set ?? [:]).dictionary(compactMapping: { v in
                switch v {
                case .string(let s): return s
                case .number(let n): return NSNumber(value: n).description // numbers: px lengths (as JSONSerialization's)
                case .bool(let b): return NSNumber(value: b).description
                default:
                    // a wide-gamut color (`{"p3": [r, g, b, a]}`: shadcn v4's oklch `--chart-1`) as CSS text NNCSSText reads
                    guard let p3 = v.tableObject?["p3"]?.tableDoubles, p3.count == 4 else { return nil }
                    return "color(display-p3 \(p3[0]) \(p3[1]) \(p3[2]) / \(p3[3]))"
                }
            })
        }
        let light = text(vars["light"])
        let dark = light.merging(text(vars["dark"])) { $1 }
        rootVars = (light, dark)
        let texts = vars["text"]
        rootVarText = (texts?["light"]?.tableStringMap ?? [:], texts?["dark"]?.tableStringMap ?? [:])
        rootTemplates = dark.keys.filter { (light[$0] ?? "").contains("var(") || (dark[$0] ?? "").contains("var(") }.sorted()
        scriptVarsText = root["scriptVars"]?.tableObject?["data"]?.stringValue
        scriptNames = Set(root["scriptVars"]?.tableObject?["names"]?.tableStrings ?? [])
        syntax = root["syntax"]?.tableStringMap ?? [:]
        // tables from before the runtime custom properties: every var an entry sets is element-local (`--tw-*`)
        localVars = root["local"]?.tableStrings.map(Set.init) ?? Set(Self.allVarNames(root))
        keyframes = (root["keyframes"]?.tableListsOfLists ?? [:]).mapValues { frames in
            frames.compactMap { f in
                guard f.count == 2, let props = f[1].tableObject else { return nil }
                if let offset = f[0].tableDouble { return NNKeyframe(offset: offset, decls: Self.decodeDecls(props).decls) }
                guard let named = f[0].tableArray, named.count == 2, let range = named[0].stringValue, let fraction = named[1].tableDouble else { return nil }
                return NNKeyframe(offset: fraction, decls: Self.decodeDecls(props).decls, range: range) // `["entry", 0.2]`
            }
        }
        deriveSets()
    }

    /// What the entries' selectors and conditions tell the documents (relations, states, :has() props, counters): at
    /// launch, and again when run-time sheets change the entries (setRuntimeSheets).
    private func deriveSets() {
        invalidation = NNAttributeIndex()
        for map in [tags, classes, children, descendants] {
            for entries in map.values { for entry in entries { invalidation.add(entry) } }
        }
        for name in children.keys { invalidation.broad.insert("." + name) }
        for name in descendants.keys { invalidation.broad.insert("." + name) }
        let selectors = [tags, classes, children, descendants].flatMap { $0.values.joined() }.compactMap(\.selector)
        relationClasses = Set(selectors.flatMap(\.relationClasses))
        relationHasClasses = Set(selectors.flatMap(\.relationHasClasses))
        relationHasOthers = selectors.flatMap(\.relationHasOthers)
        relationHasOthersProps = Set(relationHasOthers.flatMap(NNSelector.hasProps))
        relationHasOthersClasses = Set(relationHasOthers.flatMap { $0.has.flatMap(\.2.classes) })
        rootHasCompounds = selectors.flatMap { $0.rootHasCompounds }
        relationAttributes = Set(selectors.flatMap(\.relationAttributes))
        var allAttrs = Set<String>()
        for s in selectors { s.usedAttributes(into: &allAttrs) }
        usedAttributes = allAttrs
        subtreeAttributes = relationAttributes.filter { $0.hasPrefix("data-") }
        // A sibling combinator can reach another subtree. Conservatively exclude
        // tests inside :has(), negations and nth-child filters as well.
        func narrow(_ c: NNSelector.Compound, local: Bool) {
            if !local { for a in c.attributes { subtreeAttributes.remove(a.name) } }
            for (comb, r) in c.relations { narrow(r, local: local && (comb == " " || comb == ">")) }
            for n in c.negations { narrow(n, local: false) }
            for h in c.has { narrow(h.2, local: false) }
            for o in c.nthOf { for x in o.of { narrow(x, local: false) } }
        }
        for selector in selectors where !subtreeAttributes.isEmpty { narrow(selector.subject, local: true) }
        hasProps = Set(selectors.flatMap(\.hasProps))
        var queries = Set<String>()
        for s in selectors { s.islandQueries(into: &queries) }
        islandQueries = queries.sorted()
        var used = selectors.reduce(into: NNElementState()) { $0.formUnion($1.states) }
        siblingVisibility.removeAll()
        visibilityAncestors.removeAll()
        for e in [tags, classes, children, descendants].flatMap({ $0.values.joined() }) {
            if let selector = e.selector, e.condition.pseudo.isEmpty,
               e.decls.contains(where: { $0.prop == .display || $0.prop == .visibility }) {
                if Self.needsSiblings(selector.subject) { siblingVisibility.insert(ObjectIdentifier(e)) }
                for c in selector.positionAncestors where !c.classes.isEmpty && Self.needsSiblings(c) {
                    visibilityAncestors.append((e.sheet, c))
                }
            }
            for a in e.condition.atoms { if case .state(let s) = a { used.formUnion(s) } else if case .notState(let s) = a { used.formUnion(s) } }
        }
        usedStates = used
        var stateRelations: [NNSelector.StateRelation: Set<NNSelector.Reach>] = [:] // by the entries' keys: their subjects' class or tag
        for (key, list) in tags { for e in list { e.selector?.stateRelations(subjectClass: nil, subjectTag: key, into: &stateRelations) } }
        for (key, list) in classes { for e in list { e.selector?.stateRelations(subjectClass: key, subjectTag: nil, into: &stateRelations) } }
        for e in [children, descendants].flatMap({ $0.values.joined() }) { e.selector?.stateRelations(subjectClass: nil, subjectTag: nil, into: &stateRelations) }
        self.stateRelations = stateRelations.map { ($0.key, Array($0.value)) }
        relationStates = stateRelations.keys.reduce(into: NNElementState()) { $0.formUnion($1.states) }
        usesCounters = [tags, classes, children, descendants].contains { $0.values.contains { $0.contains { e in
            e.decls.contains { $0.prop == .counterReset || $0.prop == .counterIncrement || $0.prop == .counterSet || ($0.prop == .content && NNCounters.reads($0.value)) }
        } } }
    }

    /// `text` with its `var(--x[, fallback])` references to `:root` custom properties replaced (light or dark values).
    /// Others take their fallback (or nothing), unless `keepUnknown`: then they stay as written, for the resolver, which
    /// substitutes the element's own and inherited custom properties (inline custom properties and composed values).
    public func substituteRootVars(_ text: String, dark: Bool, keepUnknown: Bool = false) -> String {
        guard text.contains("var(") else { return text }
        if liveRoot == nil {
            let kept = liveVars.union(entryVars)
            liveRoot = kept.isEmpty ? rootVars : (rootVars.light.filter { !kept.contains($0.key) }, rootVars.dark.filter { !kept.contains($0.key) })
        }
        let vars = dark ? liveRoot!.dark : liveRoot!.light
        return keepUnknown ? NNCSSText.substituteKnown(text, vars: vars) : NNCSSText.substitute(text, vars: vars, initial: initialVars)
    }

    /// A runtime template's text finished for an element: its custom properties (`lookup`, then @property initial values)
    /// substituted and its `rem` lengths in px at this table's root font size, so NNCSSText parses (and memoizes) text that
    /// says everything: a table built for another deployment (a prepare's dry run, a switch) changes nothing it returns
    /// for this one (SPEC §15). nil: a var() without fallback is missing (invalid at computed-value time).
    /// `rem`: instead of the root's font size (the root's own templates: the initial size).
    func finish(_ text: String, lookup: (String) -> String?, rem r: Double? = nil) -> String? {
        guard let t = NNCSSText.substitute(text, lookup: lookup, initial: initialVars) else { return nil }
        guard remRuntime, r == nil, NNCSSText.has(t, "rem") else { return NNCSSText.remUnits(t, rem: r ?? rem) }
        // a table with runtime rem keeps rem in its templates: their px text at the current root size, made once per
        // text (the regex per element and template cost runtime-rem pages 2× a folded one's compute on a rem shadow)
        if remTextsAt != rem || remTexts.count > 4096 { remTexts.removeAll(keepingCapacity: true); remTextsAt = rem }
        if let done = remTexts[t] { return done }
        let done = NNCSSText.remUnits(t, rem: rem)
        remTexts[t] = done
        return done
    }
    private var remTexts: [String: String] = [:]
    private var remTextsAt = Double.nan

    /// The `:root` custom property `name` in the light or dark scheme: what every element of the page inherits unless an
    /// ancestor sets it (NNStyleResolver's var() lookup falls back to it).
    func rootVar(_ name: String, dark: Bool) -> String? { dark ? rootVars.dark[name] : rootVars.light[name] }
    // MARK: - Custom properties set at run time

    /// styles.json `scriptVars`: what entries and root vars become once something sets a global custom property at run
    /// time, as JSON text parsed when that first happens (scriptVar).
    private let scriptVarsText: String?
    private lazy var scriptVars: FlightObject? = scriptVarsText.flatMap { (try? FlightJSONReader.parse(ArraySlice(Array($0.utf8)), revive: false))?.tableObject }
    private let scriptNames: Set<String>
    /// The custom properties something set at run time (a script on <html>'s style, an element's inline style) that the
    /// table knows: an inline style's var() keeps them for the resolver (substituteRootVars, readsLiveVar).
    private(set) var liveVars: Set<String> = []
    private var liveRoot: (light: [String: String], dark: [String: String])?
    private var switched: Set<Int> = []
    private var entriesByOrder: [Int: [NNStyleEntry]]?

    /// Something set custom property `name` at run time (`documentElement.style.setProperty("--primary", …)`, an
    /// element's `style={{ "--primary": … }}`): the first time, the entries reading it (and the root vars defined with
    /// it, which then compute on <html>: `--color-primary: var(--primary)`) take their templates (styles.json
    /// `scriptVars`), whose var()s the resolver substitutes per element. The build substitutes global vars, so without
    /// this a script's value would restyle nothing. Whether anything changed: the documents styling with the table
    /// restyle then (NNDocument.scriptVarsSet). Main thread. Android: NNStyleTable.kt scriptVar (lockstep).
    func scriptVar(_ name: String) -> Bool {
        guard name.hasPrefix("--"), !liveVars.contains(name),
              scriptNames.contains(name) || rootVars.dark[name] != nil || initialVars[name] != nil else { return false }
        let index = scriptIndex
        if entriesByOrder == nil, !index.entries.isEmpty {
            var byOrder: [Int: [NNStyleEntry]] = [:]
            // the build's entries (a run-time one of the same order keeps its own declarations: tie != 0)
            for bucket in [tags, classes, children, descendants] { for list in bucket.values { for e in list where e.tie == 0 { byOrder[e.order, default: []].append(e) } } }
            entriesByOrder = byOrder
        }
        // what reads a reached var, to a fixed point: the root vars defined with one (`--color-primary: var(--primary)`),
        // and the entries; a custom property a switched entry declares is reached too (`.a { --x: var(--primary) }`
        // switched: `.b { color: var(--x) }` reads it). Only what reads a reached var is visited (scriptIndex).
        var reached: Set<String> = [name], queue = [name]
        while let n = queue.popLast() {
            for k in index.root[n] ?? [] where reached.insert(k).inserted { queue.append(k) }
            for (order, props) in index.entries[n] ?? [] {
                guard !switched.contains(order), let list = entriesByOrder?[order] else { continue }
                switched.insert(order)
                let (decls, vars, _) = Self.decodeDecls(props)
                let targets = Set(decls.map(\.prop)), names = Set(vars.map(\.name))
                for e in list {
                    e.replaceDeclarations(decls, vars, targets: targets, names: names)
                }
                for v in names.sorted() where reached.insert(v).inserted { queue.append(v) }
            }
        }
        for k in reached.sorted() where index.light[k] != nil || index.dark[k] != nil {
            if let t = index.light[k] { rootVars.light[k] = t }
            rootVars.dark[k] = index.dark[k] ?? index.light[k] ?? rootVars.dark[k]
            if !rootTemplates.contains(k) { rootTemplates.append(k); rootTemplates.sort() }
        }
        liveVars.formUnion(reached)
        liveRoot = nil
        return true
    }

    /// styles.json `scriptVars` parsed and indexed once, the first time something switches: the entries (by cascade
    /// order) and the root vars each custom property's `var()`s are read by, and the root templates (light, dark). A
    /// switch then visits only what reads the vars it reaches (a 32-var theme preset on shadcn-v4's 3.7 MB table took
    /// 12.9 G instructions scanning every template per var:).
    private lazy var scriptIndex: (entries: [String: [(order: Int, props: FlightObject)]], root: [String: [String]],
                                   light: [String: String], dark: [String: String]) = {
        let root = scriptVars?["root"]?.tableObject
        let light = root?["light"]?.tableStringMap ?? [:], dark = root?["dark"]?.tableStringMap ?? [:]
        var entries: [String: [(order: Int, props: FlightObject)]] = [:], byVar: [String: [String]] = [:]
        for (key, raw) in scriptVars?["entries"]?.tableObject ?? [:] {
            guard let order = Int(key), let props = raw.tableObject else { continue }
            for n in Self.varNames(in: props) { entries[n, default: []].append((order, props)) }
        }
        for (k, t) in light.merging(dark, uniquingKeysWith: { a, _ in a }) { for n in Self.varNames(t) where n != k { byVar[n, default: []].append(k) } }
        return (entries, byVar, light, dark)
    }()

    /// Whether `text` reads a custom property something set at run time (an inline style's var() then stays a reference).
    func readsLiveVar(_ text: String) -> Bool {
        (!liveVars.isEmpty || !entryVars.isEmpty) && Self.varNames(text).contains { liveVars.contains($0) || entryVars.contains($0) }
    }

    /// The root vars some entry sets on an element (`<html>`'s under a condition: Radix Themes' P3 palette under `ios`,
    /// a theme preset's `:root[data-theme=x]`; a theme class's): an inline style's var() keeps them for the resolver, which
    /// reads the element's inherited value (substituting :root's at style time missed the override). Android: entryVars.
    private lazy var entryVars: Set<String> = {
        var out = Set<String>()
        for bucket in [tags, classes, children, descendants] { for list in bucket.values { for e in list { for v in e.vars where rootVars.dark[v.name] != nil { out.insert(v.name) } } } }
        return out
    }()

    /// The custom properties `var()`s in `text` name.
    static func varNames(_ text: String) -> Set<String> {
        var out: Set<String> = []
        var rest = text[...]
        while let r = rest.range(of: "var(") {
            let name = rest[r.upperBound...].drop { $0 == " " }.prefix { $0 != "," && $0 != ")" && $0 != " " }
            if name.hasPrefix("--") { out.insert(String(name)) }
            rest = rest[r.upperBound...]
        }
        return out
    }
    private static func varNames(in props: FlightObject) -> Set<String> {
        var out: Set<String> = []
        for v in props.values {
            if let s = v.stringValue { out.formUnion(varNames(s)) } else if let s = v.tableObject?["$css"]?.stringValue { out.formUnion(varNames(s)) }
        }
        return out
    }

    /// Registered custom properties whose syntax is `<color>` or `<length>` alone (styles.json `syntax`): customVar
    /// serializes their computed value, and transitions interpolate them (NNLayoutAnimations: var transitions).
    let syntax: [String: String]

    /// Every `:root` custom property's name (either scheme) and every registered one with an initial value: the golden
    /// dumps' customVar records.
    var customVarNames: [String] { Array(Set(rootVars.dark.keys).union(initialVars.keys)) }

    /// Custom property `name` as an element has it (CSSOM getPropertyValue, islands' getComputedStyle: NNFormsBridge):
    /// its own or inherited value (`inherited`), else the `:root` one in the scheme as its CSS text, else its @property
    /// initial value (the converter emits every registered property's, as the table's text: a `<color>` one reads
    /// `#rrggbbaa` where Chrome serializes `rgba(…)`); "" when it has none (or it is invalid at computed-value time).
    /// The element-local ones composed values read (`local`) are not kept per element: an element reads their initial
    /// value even where it sets one (Chrome: its own). Android: NNStyleTable.kt customVar (lockstep).
    func customVar(_ name: String, inherited: NNInheritedVars?, dark: Bool) -> String {
        let root = { () -> String? in
            guard let v = self.rootVar(name, dark: dark) else { return nil }
            // a dark var that is the light one (`dark` lists only the differences) has the light declaration's text
            let text = dark ? self.rootVarText.dark[name] ?? (v == self.rootVars.light[name] ? self.rootVarText.light[name] : nil) : self.rootVarText.light[name]
            return text ?? v
        }
        let v = (localVars.contains(name) ? nil : inherited?[name]) ?? root() ?? initialVars[name]
        return v == nil || v == Self.invalidVar ? "" : registered(name, v!.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// A registered custom property's value as Chrome serializes its computed value: a `<color>` in sRGB as `rgb(r, g, b)`
    /// / `rgba(r, g, b, a)` (lab(), oklch(), color() keep their text), a `<length>` in px; others as their text.
    func registered(_ name: String, _ text: String) -> String {
        switch syntax[name] {
        case "color"?:
            let lower = text.lowercased()
            guard !["lab(", "lch(", "oklab(", "oklch(", "color("].contains(where: lower.hasPrefix),
                  case .color(let c)? = NNCSSText.colorValue(.color, text, currentColor: NNColor(r: 0, g: 0, b: 0)), !c.displayP3 else { return text }
            return Self.rgbText(c)
        case "length"?:
            let t = text.lowercased()
            let (unit, scale): (String, Double) = t.hasSuffix("rem") ? ("rem", rem) : t.hasSuffix("px") ? ("px", 1) : ("", 0)
            guard scale > 0, let n = Double(t.dropLast(unit.count)) else { return t == "0" ? "0px" : text }
            return Self.shortNumber(n * scale) + "px"
        default: return text
        }
    }
    /// An sRGB colour as Chrome serializes a computed one: `rgb(r, g, b)` / `rgba(r, g, b, a)` (a registered `<color>`,
    /// getComputedStyle's colours: NNFormsBridge.computedStyle).
    static func rgbText(_ c: NNColor) -> String {
        let ch = { (x: Double) in String(Int((x * 255).rounded())) }
        if c.a >= 1 { return "rgb(\(ch(c.r)), \(ch(c.g)), \(ch(c.b)))" }
        // alpha as Chrome writes it: 2 decimals when they give the same 8-bit value, else 3
        let byte = (c.a * 255).rounded(), two = (c.a * 100).rounded() / 100
        return "rgba(\(ch(c.r)), \(ch(c.g)), \(ch(c.b)), \(shortNumber((two * 255).rounded() == byte ? two : (c.a * 1000).rounded() / 1000)))"
    }
    /// A number as CSS writes it: no trailing zeros (`0.5`, `16`).
    static func shortNumber(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(format: "%.6f", n).replacingOccurrences(of: "\\.?0+$", with: "", options: .regularExpression)
    }

    /// A class no rule styles that is still no typo (`unknownClasses`): one the table knows as a parent's or an
    /// ancestor's (`.group:hover .x`), Tailwind's group / peer markers (`group/button`: no rule when no `group-hover/button:`
    /// class uses it) and the colour-scheme class a theme library puts on `<html>` (next-themes' `light`). Android: lockstep.
    func isMarker(_ c: String) -> Bool {
        children[c] != nil || descendants[c] != nil || c == "group" || c == "peer" || c.hasPrefix("group/") || c.hasPrefix("peer/")
            || c == "light" || c == "dark"
    }

    /// Entries for an element: `*`, its tag (and `:root` for `html`), its classes, the entries its parent's classes give
    /// their children, then those its ancestors' classes give their descendants (`ancestorClasses`: the classes of
    /// `descendantClasses` some ancestor has, `ancestorClasses(parent:parentClasses:)`). Cached per combination. Not
    /// thread-safe: use from one thread (the main thread in the app).
    public func rules(tag: String, className: String, parentClassName: String = "", ancestorClasses: [String] = []) -> NNRuleSet {
        let key = ancestorClasses.isEmpty ? tag + "|" + className + "|" + parentClassName
            : tag + "|" + className + "|" + parentClassName + "|" + ancestorClasses.joined(separator: " ")
        if sheets.generation != generation { sheets.cache.removeAll(); sheets.generation = generation }
        if let hit = sheets.cache[key] { return hit }
        var lists: [[NNStyleEntry]] = [tags["*"] ?? [], tags[tag] ?? []]
        if tag == "html" { lists.append(tags[":root"] ?? []) }
        var unknown: [String] = []
        for c in Self.classNames(className) {
            if let entries = classes[c] { lists.append(entries) } else if !isMarker(c) { unknown.append(c) }
        }
        for c in Self.classNames(parentClassName) { if let entries = children[c] { lists.append(entries) } }
        for c in ancestorClasses { if let entries = descendants[c] { lists.append(entries) } }
        // Stable by (order, position): entries with equal order (light/dark variants of one rule) keep table order.
        let entries = sheetIndex.isEmpty ? lists.joined().enumerated()
            .sorted { $0.element.order != $1.element.order ? $0.element.order < $1.element.order : $0.element.tie != $1.element.tie ? $0.element.tie < $1.element.tie : $0.offset < $1.offset }
            .map(\.element) : scopedEntries(lists)
        let set = NNRuleSet(entries: entries,
                            dependency: entries.reduce(into: []) { $0.formUnion($1.dependency) },
                            unknownClasses: unknown,
                            generates: entries.reduce(into: []) {
                                if $1.condition.pseudo == .firstLetter || $1.condition.pseudo == .firstLine || $1.condition.pseudo == .detailsContent || (!$1.condition.pseudo.isEmpty && $1.decls.contains(where: { $0.prop == .content })) {
                                    $0.formUnion($1.condition.pseudo)
                                }
                            },
                            hasStarting: entries.contains { $0.condition.starting },
                            positionAncestors: entries.flatMap { $0.dependency.contains(.relatives) ? $0.selector?.positionAncestors ?? [] : [] })
        sheets.cache[key] = set
        return set
    }

    /// A table with route-scoped sheets: the entries of the sheets in the document (global ones, and the route-scoped
    /// ones shown payloads linked), in cascade order with the sheets' insertion order inside each cascade group.
    private func scopedEntries(_ lists: [[NNStyleEntry]]) -> [NNStyleEntry] {
        lists.joined().compactMap { e -> (NNStyleEntry, Int32)? in
            e.sheet < 0 ? (e, 0) : sheets.rank[e.sheet].map { (e, $0) }
        }.enumerated().sorted { a, b in
            let (x, rx) = a.element, (y, ry) = b.element
            if x.group != y.group {
                let ranks = self.sheets.groupRanks
                if !ranks.isEmpty {
                    let a = ranks[Int(x.group)], b = ranks[Int(y.group)]
                    if a != b { return a < b }
                }
                return x.group < y.group
            }
            if rx != ry { return rx < ry }
            return x.order != y.order ? x.order < y.order : x.tie != y.tie ? x.tie < y.tie : a.offset < b.offset
        }.map(\.element.0)
    }

    /// Recompute only when a sheet enters this document. Replay the compiler's
    /// layer tree in first-declaration order (flatten.ts), children before parent.
    /// Keep the original groups for specificity and reverse the layers for !important.
    private func groupRanks(_ rank: [Int32: Int32]) -> [Int] {
        guard !layerDeclarations.isEmpty, let names = cascade?["layers"] as? [String],
              let runs = cascade?["runs"] as? [Double], runs.count == 5 * groups.count else { return [] }
        var children: [Int: [Int]] = [:], seen = Set<Int>()
        for sheet in [-1] + rank.keys.sorted(by: { rank[$0]! < rank[$1]! }) {
            for (id, parent) in layerDeclarations[sheet] ?? [] where id >= 0 && id < names.count && seen.insert(id).inserted {
                children[parent, default: []].append(id)
            }
        }
        var order: [Int] = []
        func visit(_ parent: Int) {
            for child in children[parent] ?? [] { visit(child); order.append(child) }
        }
        visit(-1)
        let count = names.count
        order += names.indices.filter { !seen.contains($0) }
        guard order.count == count, !order.elementsEqual(names.indices) else { return [] }
        var ranks: [Int: Int] = [:]
        for (i, id) in order.enumerated() {
            ranks[1 + id] = 1 + i
            ranks[2 + 2 * count - id] = 2 + 2 * count - i
        }
        return groups.indices.map { i in
            let r = Int(runs[5 * i + 1])
            return ranks[r] ?? r
        }
    }

    /// A shown payload's `<link rel=stylesheet>` hrefs (NNRouteResources.css): their route-scoped sheets apply from now
    /// on, and after them a next/dynamic import's sheet when its `scripts` (NNRouteResources.scripts) name all of a
    /// page's chunks that load it (`sheetChunks`: a browser links it when the import loads). `wholeTree`: a whole route's payload (not a segment's); when its root layout's sheets differ from the loaded
    /// ones (another root layout: Next loads the page in full) a new set (`sheets`) starts from it: the trees showing
    /// the old one keep it (the page below, for going back). Whether the set changed: its rule sets are dropped then,
    /// and the caller restyles the documents that show it (NNDocument.loadSheets).
    @discardableResult
    public func loadSheets(_ hrefs: [String], scripts: [String] = [], wholeTree: Bool) -> Bool {
        guard !sheetIndex.isEmpty else { return false }
        var linked = hrefs.compactMap { sheetIndex[Self.sheetKey($0)] } // in the payload's (cascade) order
        if !sheetChunks.isEmpty {
            let named = Set(scripts.map(Self.sheetKey))
            linked += sheetChunks.filter { $0.chunks.allSatisfy(named.contains) }.map(\.sheet)
        }
        let loaded = loadedSheets
        let restart = wholeTree && !rootSheets.isEmpty && Set(linked).intersection(rootSheets) != loaded.intersection(rootSheets)
        var next = restart ? [:] : sheets.rank
        for s in linked where next[s] == nil { next[s] = Int32(next.count + 1) }
        sheets.owner = self
        guard next != sheets.rank else { return false }
        if restart { sheets = NNSheetSet(); sheets.owner = self }
        sheets.rank = next
        sheets.groupRanks = groupRanks(next)
        sheets.cache.removeAll()
        sheets.stamp = NNSheetSet.nextStamp()
        return true
    }

    /// A stylesheet href as styles.json's `sheets` name it: its path below `/_next/` (no origin, prefix or query).
    static func sheetKey(_ href: String) -> String {
        let path = href.firstIndex(where: { $0 == "?" || $0 == "#" }).map { String(href[..<$0]) } ?? href
        guard let at = path.range(of: "/_next/") else { return path }
        return String(path[at.upperBound...])
    }

    /// The `descendantClasses` an element's children have among their ancestors: its parent's (`inherited`) and its own
    /// classes', sorted (a cache key). Empty, without a look at the classes, for tables without descendant entries.
    func ancestorClasses(inherited: [String], classes: [String]) -> [String] {
        guard !descendantClasses.isEmpty else { return [] }
        let own = classes.filter { descendantClasses.contains($0) && !inherited.contains($0) }
        return own.isEmpty ? inherited : Array(Set(inherited + own)).sorted()
    }

    /// The class names of a `class` attribute: separated by ASCII whitespace, as in HTML (a no-break space is part of a
    /// name). Splits the UTF-8 bytes: Character.isWhitespace looks up Unicode properties for every character.
    static func classNames(_ className: String) -> [String] {
        var names: [String] = []
        var utf8 = className.utf8[...]
        while let start = utf8.firstIndex(where: { !Self.isASCIIWhitespace($0) }) {
            let end = utf8[start...].firstIndex(where: Self.isASCIIWhitespace) ?? utf8.endIndex
            names.append(String(decoding: className.utf8[start..<end], as: UTF8.self))
            utf8 = utf8[end...]
        }
        return names
    }

    private static func isASCIIWhitespace(_ b: UInt8) -> Bool { b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0C || b == 0x0D }

    /// The entries filed under one key, in table order (the dev inspector lists them per selector):
    /// `.tag` ("*", "div", ":root"), `.class`, or `.children` (`.x > *` rules of the class).
    enum Key { case tag(String), `class`(String), children(String), descendants(String) }

    func entries(_ key: Key) -> [NNStyleEntry] {
        switch key {
        case .tag(let name): return tags[name] ?? []
        case .class(let name): return classes[name] ?? []
        case .children(let name): return children[name] ?? []
        case .descendants(let name): return descendants[name] ?? []
        }
    }

    private static func decodeEntries(_ json: FlightValue?, groups: [Int], starting: inout Bool) -> [String: [NNStyleEntry]] {
        guard let lists = json?.tableListsOfLists else { return [:] }
        var conditions: [String: NNCondition] = [:]
        defer { if conditions.values.contains(where: \.starting) { starting = true } }
        return lists.mapValues { list in
            list.compactMap { raw -> NNStyleEntry? in
                guard (3...5).contains(raw.count), let order = raw[0].tableInt, let cond = raw[1].stringValue,
                      let props = raw[2].tableObject else { return nil }
                let condition = conditions[cond] ?? NNCondition(cond)
                conditions[cond] = condition
                let (decls, vars, native) = decodeDecls(props)
                let selector = raw.count >= 4 ? raw[3].tableObject.map(NNSelector.init(json:)) : nil
                var dependency = condition.dependency.union(selector?.dependency ?? [])
                if decls.contains(where: { NNEnvLength.usesContainerUnits($0.value) }) { dependency.insert(.container) }
                return NNStyleEntry(order: order, condition: condition, decls: decls, vars: vars, native: native, selector: selector,
                                    dependency: dependency, sheet: raw.count == 5 ? Int32(raw[4].tableInt ?? -1) : -1,
                                    group: groups.isEmpty ? 0 : Int32(Self.group(of: order, in: groups)))
            }
        }
    }

    /// The index of the last run in `groups` (their first orders, ascending) starting at or before `order`.
    static func group(of order: Int, in groups: [Int]) -> Int {
        var lo = 0, hi = groups.count
        while lo < hi { let mid = (lo + hi) / 2; if groups[mid] <= order { lo = mid + 1 } else { hi = mid } }
        return max(0, lo - 1)
    }

    /// Unknown keys are dropped; custom properties (`--x`) are kept as vars for composed values, `--native-*` apart.
    static func decodeDecls(_ props: FlightObject) -> (decls: [NNDecl], vars: [(name: String, value: String)],
                                                         native: [(name: String, value: String)]) {
        var decls: [NNDecl] = []
        // JSON object order is not preserved; within one entry a shorthand must not override a longhand of the same
        // rule, so expand shorthands first (then by name: the same order in every launch, as on Android).
        let keys = props.keys.sorted {
            let a = NNProp.byName[$0]?.count ?? 0, b = NNProp.byName[$1]?.count ?? 0
            return a != b ? a > b : $0 < $1
        }
        for key in keys {
            guard let targets = NNProp.byName[key], let raw = props[key],
                  let value = NNStyleValue.decode(raw, for: targets[0]) else { continue }
            let start = decls.count
            defer { if NNProp.flipKeys.contains(key) { for i in start..<decls.count { decls[i].flips = true } } }
            // a shorthand left to the runtime (`background: var(--button-bg)`): every longhand it sets holds it, expanded
            // after substitution (NNStyleResolver, NNCSSText.shorthand)
            if case .template(let text) = value, NNCSSText.shorthandTargets[key] != nil {
                for p in targets { decls.append(NNDecl(prop: p, value: .template(NNCSSText.shorthandTemplate(key, text)))) }
                continue
            }
            // a runtime template of a box shorthand (`margin: var(--inset) auto`): each side gets its own value
            if case .template(let text) = value, let most = NNProp.boxShorthands[key] {
                let parts = Self.topLevelValues(text)
                if parts.count > 1, parts.count <= most {
                    for (i, p) in targets.enumerated() {
                        let pick = most == 2 ? min(i, parts.count - 1) : [[0, 0, 0, 0], [0, 1, 0, 1], [0, 1, 2, 1], [0, 1, 2, 3]][parts.count - 1][i]
                        decls.append(NNDecl(prop: p, value: .template(parts[pick])))
                    }
                    continue
                }
            }
            for p in targets { decls.append(NNDecl(prop: p, value: value)) }
        }
        let custom = props.compactMap { k, v in k.hasPrefix("--") ? v.stringValue.map { (name: k, value: $0) } : nil }
        return (decls, custom.filter { !NNNativeStyle.isNative($0.name) }, custom.filter { NNNativeStyle.isNative($0.name) })
    }

    private static func allVarNames(_ root: FlightObject) -> [String] {
        var out: [String] = []
        for key in ["tags", "classes", "children", "descendants"] {
            for list in (root[key]?.tableListsOfLists ?? [:]).values {
                for e in list where e.count >= 3 { out += (e[2].tableObject ?? [:]).keys.filter { $0.hasPrefix("--") } }
            }
        }
        return out
    }

    /// Values separated by whitespace outside parentheses (`var(--a, 1px) auto` → two).
    static func topLevelValues(_ text: String) -> [String] {
        var parts: [String] = [], cur = "", depth = 0
        for ch in text {
            if ch == "(" { depth += 1 } else if ch == ")" { depth -= 1 }
            if ch == " " && depth == 0 { if !cur.isEmpty { parts.append(cur) }; cur = "" } else { cur.append(ch) }
        }
        if !cur.isEmpty { parts.append(cur) }
        return parts
    }

    /// `U+0-FF,U+131` per file → (first, last) pairs; nil when a file has no range (Kotlin: NNBundle.unicodeRanges).
    private static func unicodeRanges(_ ranges: [String?]) -> [UInt32]? {
        var out: [UInt32] = []
        for r in ranges {
            guard let r else { return nil }
            for part in r.split(separator: ",") {
                var p = part.trimmingCharacters(in: .whitespaces)
                if p.hasPrefix("U+") || p.hasPrefix("u+") { p.removeFirst(2) }
                let ends = p.split(separator: "-", maxSplits: 1)
                guard let lo = ends.first.flatMap({ UInt32($0, radix: 16) }) else { continue }
                out += [lo, ends.count == 2 ? UInt32(ends[1], radix: 16) ?? lo : lo]
            }
        }
        return out
    }

    private static func decodeFonts(_ json: FlightValue?) -> [String: [NNFontFace]] {
        guard let dict = json?.tableObjects else { return [:] }
        return dict.compactMapValues { family in
            let faces = (family["faces"]?.tableObjectList ?? []).compactMap { face -> NNFontFace? in
                let w = face["weight"]?.tableDoubles ?? [400, 400], s = face["stretch"]?.tableDoubles
                let list = face["files"]?.tableObjectList ?? []
                let files = list.compactMap { $0["url"]?.stringValue }
                guard !files.isEmpty, let lo = w.first, let hi = w.last else { return nil }
                return NNFontFace(weight: lo...max(lo, hi), italic: face["style"]?.stringValue == "italic", files: files,
                                  ranges: Self.unicodeRanges(list.map { $0["range"]?.stringValue }),
                                  sizeAdjust: face["sizeAdjust"]?.tableDouble ?? 1,
                                  stretch: s.flatMap { s in s.first.map { $0...max($0, s.last!) } } ?? 100...100,
                                  autoWeight: face["weight"] == nil, autoStretch: s == nil, variations: face["variations"]?.stringValue,
                                  ascentOverride: face["ascentOverride"]?.tableDouble, descentOverride: face["descentOverride"]?.tableDouble,
                                  lineGapOverride: face["lineGapOverride"]?.tableDouble, features: face["features"]?.stringValue)
            }
            return faces.isEmpty ? nil : faces
        }
    }
}

/// Typed reads of the parsed table (plain JSON), as the casts of JSONSerialization's values read it: a boolean is the
/// number 0 or 1 (NSNumber), an Int only an integral number, and a typed list or object only when every item is one
/// (all or nothing, as `as? [String]` is).
extension FlightValue {
    var tableObject: FlightObject? { if case .object(let o) = self { return o }; return nil }
    var tableArray: [FlightValue]? { if case .array(let a) = self { return a }; return nil }
    var tableDouble: Double? {
        switch self {
        case .number(let n): return n
        case .bool(let b): return b ? 1 : 0
        default: return nil
        }
    }
    var tableInt: Int? { tableDouble.flatMap { Int(exactly: $0) } }
    /// An object of lists of lists (`[String: [[Any]]]`), nil unless every member is one.
    var tableListsOfLists: [String: [[FlightValue]]]? {
        guard let o = tableObject else { return nil }
        var out: [String: [[FlightValue]]] = [:]
        out.reserveCapacity(o.count)
        for (k, v) in o {
            guard let l = v.tableArray else { return nil }
            let lists = l.compactMap(\.tableArray)
            guard lists.count == l.count else { return nil }
            out[k] = lists
        }
        return out
    }
    /// `[String: [String: Any]]`
    var tableObjects: [String: FlightObject]? {
        guard let o = tableObject else { return nil }
        let objects = o.dictionary(compactMapping: \.tableObject)
        return objects.count == o.count ? objects : nil
    }
    /// `[[String: Any]]`
    var tableObjectList: [FlightObject]? {
        guard let a = tableArray else { return nil }
        let objects = a.compactMap(\.tableObject)
        return objects.count == a.count ? objects : nil
    }
    /// `[String: String]`
    var tableStringMap: [String: String]? {
        guard let o = tableObject else { return nil }
        let strings = o.dictionary(compactMapping: \.stringValue)
        return strings.count == o.count ? strings : nil
    }
    /// `[[String]]`
    var tableStringLists: [[String]]? {
        guard let a = tableArray else { return nil }
        let lists = a.compactMap(\.tableStrings)
        return lists.count == a.count ? lists : nil
    }
    var tableStrings: [String]? {
        guard let a = tableArray else { return nil }
        let s = a.compactMap(\.stringValue)
        return s.count == a.count ? s : nil
    }
    var tableDoubles: [Double]? {
        guard let a = tableArray else { return nil }
        let d = a.compactMap(\.tableDouble)
        return d.count == a.count ? d : nil
    }
}

/// Index selector tests by data attribute or class token. Intersect with each element's
/// sheet-scoped rules at mutation time. Nonlocal tests keep the general invalidator.
struct NNAttributeIndex {
    var broad = Set<String>()
    var own: [String: Set<ObjectIdentifier>] = [:]
    var below: [String: Set<ObjectIdentifier>] = [:]

    // From a changed test back to its selector's subject. Ordinary relations lead
    // forward, :has() reverses direction, and a filtered rank reads all peers.
    enum Step { case children, descendants, next, following, parent, ancestors, previous, preceding, peers }
    typealias Routes = [[Step]: Set<ObjectIdentifier>]
    var related: [String: Routes] = [:]
    var stateRoutes: [NNElementState: Routes] = [:]

    mutating func add(_ entry: NNStyleEntry) {
        guard let selector = entry.selector else { return }
        let id = ObjectIdentifier(entry)
        func visit(_ c: NNSelector.Compound, _ path: [Step], local: Bool, nested: Bool) {
            func record(_ key: String) {
                if !path.isEmpty && (!local || nested || key == "className") {
                    related[key, default: [:]][path, default: []].insert(id)
                }
                if !local { broad.insert(key) }
                else if !path.isEmpty { below[key, default: []].insert(id) }
                else { own[key, default: []].insert(id) }
            }
            for a in c.attributes {
                record(a.name == "class" ? "className" : a.name)
            }
            for name in c.classes { record("." + name) }
            let states = c.states.union(c.notStates)
            if !states.isEmpty && !path.isEmpty {
                // Simple state relations already have a class/tag-filtered reach.
                if nested { stateRoutes[states, default: [:]][path, default: []].insert(id) }
                for key in NNSelector.stateProps { related[key, default: [:]][path, default: []].insert(id) }
            }
            for (comb, r) in c.relations {
                let step: Step = comb == "+" ? .next : comb == "~" ? .following : comb == ">" ? .children : .descendants
                visit(r, [step] + path, local: local && (comb == " " || comb == ">"), nested: nested)
            }
            for n in c.negations { visit(n, path, local: local, nested: true) }
            for (comb, _, r) in c.has {
                let step: Step = comb == "+" ? .previous : comb == "~" ? .preceding : comb == ">" ? .parent : .ancestors
                visit(r, [step] + path, local: false, nested: true)
            }
            for o in c.nthOf { for x in o.of { visit(x, [.peers] + path, local: false, nested: true) } }
        }
        visit(selector.subject, [], local: true, nested: false)
    }
}

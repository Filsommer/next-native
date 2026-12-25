// Port of ios/Runtime/Style/NNStyleTable.swift (lockstep:).
// Decoder for the style table v1 (styles.json), pre-indexed for fast lookups:
// every entry's condition is parsed once and its props are decoded into (NNProp, value) declarations with
// shorthands expanded in place, which keeps the cascade order of styles.md §4 ("expand at apply time").

package dev.nextnative.style

import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNSwift

/** `flips`: a logical declaration (`margin-inline-start`, `border-start-end-radius`): `prop` is its left-to-right side, which
 *  an rtl box mirrors (NNProp.mirrored) in the cascade (NNStyleResolver.specified), so logical and physical declarations
 *  still override each other in cascade order. */
/** `important`: a style attribute's `!important` declaration (NNInlineStyle.decls): above every author declaration, the
 *  `!important` ones too (CSS Cascade 5 §6.1; NNStyleResolver.specified). */
data class NNDecl(val prop: NNProp, val value: NNStyleValue, val flips: Boolean = false, val important: Boolean = false)

/** A custom property an entry sets (`--tw-ring-color: …`, `--native-material: glass`). */
data class NNVar(val name: String, val value: String)

internal class NNStyleEntry(
    val order: Long,
    val condition: NNCondition,
    decls: List<NNDecl>,
    /** Element-local custom properties the entry sets (`--tw-ring-color`…): read by composed values. */
    vars: List<NNVar>,
    /** `--native-*` custom properties the entry sets (SPEC §10; NNNativeStyle.kt). */
    val native: List<NNVar>,
    /** Structural conditions beyond the class/tag the entry is filed under. */
    val selector: NNSelector?,
    /** What the entry's result depends on: its condition, its selector, and cq* units in its values (`container`). */
    val dependency: NNStyleDependency,
    /** A route-scoped sheet's entry: the sheet's index ([NNStyleTable.loadSheets]); -1 for the global sheets'. */
    val sheet: Int = -1,
    /** Tables with route-scoped sheets: the run of entries only source order separates (styles.json `groups`), inside
     *  which the sheets' insertion order decides. */
    val group: Int = 0,
    /** A run-time stylesheet's entry ([NNStyleTable.setRuntimeSheets]): its place beside the build's entry of the same
     *  order, negative before it, positive after it (runtime/web/sheets.js); 0 for the build's entries. */
    val tie: Int = 0,
    /** A run-time entry's `!important` (the build's are by order: importantEntries). */
    val runtimeImportant: Boolean = false,
) {
    /** The user agent's (orders below `uaEntries`); a run-time entry is the author's. */
    fun isUA(uaEntries: Long): Boolean = tie == 0 && order < uaEntries
    /** An author `!important` entry (orders from `importantEntries`, or a run-time one's own flag). */
    fun isImportant(importantEntries: Long): Boolean = if (tie == 0) order >= importantEntries else runtimeImportant

    /** Changed once built only by [NNStyleTable.scriptVar] (main thread), which every rule set listing it then sees. */
    var decls: List<NNDecl> = decls
        private set
    var vars: List<NNVar> = vars
        private set

    // Shared by all rule sets that include this entry, including ones held across scriptVar.
    var partVarReads: Set<String> = collectPartNames()
        private set

    fun replaceDeclarations(decls: List<NNDecl>, vars: List<NNVar>) {
        this.decls = decls
        this.vars = vars
        partVarReads = collectPartNames()
    }

    private fun collectPartNames(): Set<String> {
        if (condition.pseudo.isEmpty && !condition.atoms.any { it is NNCondAtom.State && it.state.contains(NNElementState.placeholder) }) return emptySet()
        val out = HashSet<String>()
        fun names(v: NNStyleValue) {
            when (v) {
                is NNStyleValue.Template -> out.addAll(NNStyleTable.varNames(v.text))
                is NNStyleValue.Lst -> v.items.forEach { names(it) }
                is NNStyleValue.Obj -> v.members.values.forEach { names(it) }
                else -> {}
            }
        }
        for (d in decls) names(d.value)
        for (v in vars) out.addAll(NNStyleTable.varNames(v.value))
        return if (out.isEmpty()) emptySet() else out
    }
}

/** The entries that can apply to one (tag, classes, parent classes) combination, sorted by cascade order. */
class NNRuleSet internal constructor(
    internal val entries: List<NNStyleEntry>,
    /** Which environment or tree changes can change the result. */
    val dependency: NNStyleDependency,
    /** Class names absent from the table (typos or classes Tailwind never generated). */
    val unknownClasses: List<String>,
    /** The pseudo-elements (`before`, `after`) some entry gives `content`: only then is a ::before/::after box resolved for
     *  the element (dom/NNGeneratedContent); `firstLetter` when some entry styles its ::first-letter; `marker` when some
     *  entry gives its ::marker `content` (dom/NNListMarker). Empty for almost every element (preflight's `::before` rules set no
     *  content), which keeps the common path free. */
    val generates: NNElementState = NNElementState.none,
    /** Some entry is an `@starting-style` one (the `starting` atom): only then is a starting style resolved for an
     *  element that had no before-change style (NNDocument.startingStyle). False for almost every element. */
    val hasStarting: Boolean = false,
    /** The compounds of ancestors whose sibling position some entry's selector reads (NNSelector.positionAncestors):
     *  empty for almost every element. */
    internal val positionAncestors: List<NNSelector.Compound> = emptyList(),
) {
    /** Universal focus-visible rules make even html depend on state. Only
     * entries testing a changed bit can affect the press. */
    internal fun readsState(changed: NNElementState): Boolean = entries.any { entry ->
        ((entry.selector?.states?.rawValue ?: 0) and changed.rawValue) != 0 ||
            entry.condition.atoms.any { atom ->
                when (atom) {
                    is NNCondAtom.State -> atom.state.rawValue and changed.rawValue != 0
                    is NNCondAtom.NotState -> atom.state.rawValue and changed.rawValue != 0
                    else -> false
                }
            }
    }

    /** Control parts and pseudo-elements can read inherited properties after the host cascade.
     *  NNDocument.keepsStyleOverVars also checks these reads. See NNRuleSet.partReads in NNStyleTable.swift. */
    internal fun readsPartVar(changed: Set<String>): Boolean = entries.any { e -> e.partVarReads.any { it in changed } }
}

data class NNFontFace(
    val weight: ClosedFloatingPointRange<Double>,
    val italic: Boolean,
    /** Bundle-relative font files; the first is the primary (latin) subset, the rest are unicode-range subsets. */
    val files: List<String>,
    /** `size-adjust` (CSS Fonts 5 §4.9): the face's glyphs and metrics at this multiple of the font size. */
    val sizeAdjust: Double = 1.0,
    /** `font-stretch` (CSS Fonts 4 §4.4): the face's widths in percent (100: normal). */
    val stretch: ClosedFloatingPointRange<Double> = 100.0..100.0,
    /** `font-weight` / `font-stretch` descriptors `auto` (absent: CSS Fonts 4 §4.5's initial value): the ranges of the
     *  face's `wght` / `wdth` axes once its file is read (NNFonts.resolved), normal for a face without the axis. */
    val autoWeight: Boolean = false,
    val autoStretch: Boolean = false,
    /** The `font-variation-settings` descriptor (`"wdth" 125, "wght" 600.7`): over the axes of font-weight and
     *  font-stretch, under the property's (CSS Fonts 4 §7.2). */
    val variations: String? = null,
    /** The metrics override descriptors (CSS Fonts 4 §4.10: `ascent-override`, `descent-override`, `line-gap-override`)
     *  as fractions of the used font size, null each where `normal` (the font's own): the face's CSS line metrics. */
    val ascentOverride: Double? = null,
    val descentOverride: Double? = null,
    val lineGapOverride: Double? = null,
    /** The `font-feature-settings` descriptor (CSS Fonts 4 §4.8) as the property's text (`"smcp" 1`): under the
     *  element's font-variant and font-feature-settings (§7.2). */
    val features: String? = null,
)

/** One @keyframes stop: offset 0…1 and its declarations (`animationTimingFunction` = easing to the next stop). A
 *  keyframe selector with a timeline range name (`entry 20%`) has the name in `range` and its fraction in `offset`:
 *  placed on a view timeline as the animation plays (NNTrack.Stops), ignored by any other (Chrome 158). */
data class NNKeyframe(val offset: Double, val decls: List<NNDecl>, val range: String? = null)

/** The route-scoped sheets of a tree, as a browser document has them ([NNStyleTable.loadSheets]): those the payloads it
 *  showed linked, by the order they were inserted: only their entries apply, as a browser keeps every stylesheet a
 *  navigation inserted, and within a cascade group ([NNStyleEntry.group]) a sheet inserted later wins
 *. A soft navigation adds to the shown tree's set; another root layout's tree (a
 *  full load in Next) gets a new one, and the screen below keeps its own for going back (NNDocument.styleSheets). */
class NNSheetSet {
    internal var groupRanks = IntArray(0)
    internal var rank: Map<Int, Int> = emptyMap()
    internal val cache = HashMap<String, NNRuleSet>()
    /** The table's run-time sheets generation the cache is of ([NNStyleTable.setRuntimeSheets]). */
    internal var generation = 0
    /** The table whose sheets [rank] names ([NNStyleTable.loadSheets]), iOS's twin. A screen's document relinks its own
     *  set on a table swap (NNDocument.setStyles); iOS also rebuilds a history entry's set of another table by it. */
    var owner: NNStyleTable? = null
        internal set
    /** The set a new table built from this one's links while a document showed it (NNDocument.setStyles): a parked
     *  segment recorded with this set shows that one, with the sheets the document inserted since (iOS's twin). */
    var successor: NNSheetSet? = null
        internal set
    /** Unique to the set as its sheets are now (a new one when loadSheets adds to it): an element's rules matched
     *  against the set name it (NNElement.rulesStamp), so a tree parked under it keeps them for going back (iOS's twin). */
    var stamp = nextStamp()
        internal set

    internal companion object {
        private var stamps = 0
        fun nextStamp(): Int { stamps++; return stamps }
    }
}

class NNStyleTable(json: ByteArray) {
    /** Per bundle, including the first server row probe. */
    internal var virtualList: String? = null
    sealed class DecodeError(message: String) : Exception(message) {
        class NotATable : DecodeError("not a style table")
        class UnsupportedVersion(val version: Long) : DecodeError("unsupported style table version $version")
    }

    /** The root element's font size, which rem lengths are of: the converter's (every rem folded to px but inline styles'
     *  and runtime keyframes'), or with [remRuntime] the root's computed font size, set by the document as it styles
     *  <html> (NNDocument.rootFontChanged). */
    var rem: Double
        internal set
    /** The rem the converter folded the table's lengths to ([rem] at load). */
    val foldedRem: Double
    /** The table keeps rem lengths (`Rem`, `Nrem` in text) for the runtime: <html>'s font size can change at run time
     *  (converter index.ts rootFontSize). */
    val remRuntime: Boolean
    /** The app opts into the OS text size (`<meta name="text-scale" content="scale">`): the initial font size follows
     *  Configuration.fontScale ([medium]), as in Chrome on Android. */
    val textScale: Boolean
    /** The initial font size (`medium`, the root's when nothing sets it, of rem in the root's own font-size): 16, or
     *  round(16 × fontScale) with [textScale] (NNDocument.textScale). */
    var medium: Double = 16.0
        internal set
    /** The user agent's normal entries: orders 0 until uaEntries (SVG presentation attributes go after them). */
    val uaEntries: Long
    /** The author's `!important` entries: orders importantEntries … (the user agent's important ones after them; MAX_VALUE: none). */
    val importantEntries: Long
    /** Whether any value holds the converter's `light-dark(…)` template (light-dark() or a system color that differs by
     *  color scheme): only then do finished templates resolve it (NNStyleResolver.compute). Most apps ship
     *  lightningcss's var() polyfill instead. */
    val lightDark: Boolean
    /** `@position-try` rules by name (CSS Anchor Positioning 1 §5.2): each one's declarations (dom/NNAnchors). */
    val positionTry: Map<String, Map<NNProp, NNStyleValue>>
    /** The metrics of the font a computed style selects, for the font-relative units (`ch`, `ex`, `cap`, `ic`, `lh`): set
     *  by the document from its fonts (NNFonts.units); null (the JVM tests) uses CSS's fallbacks (NNFontUnits). */
    var fontUnits: ((family: String, size: Double, weight: Double, italic: Boolean, adjust: String?) -> NNFontUnits)? = null
    /** The root element's style (set by the document as it styles <html>): the root font units (`rch`, `rex`, `rcap`,
     *  `ric`, `rlh`) are its font's, at [rem]; null: CSS's fallbacks. */
    var rootStyle: NNComputedStyle? = null
    /** Dark mode themed on <html> (`.dark { --vars }`, `:root[data-theme=dark] { --vars }`, Mantine's
     *  `[data-mantine-color-scheme='dark']`): the dark scheme is <html> having this class (attribute "class") or attribute
     *  value, as a theme shim sets it (NNDocument.setRootTheme), not the system appearance. */
    val darkRoot: Pair<String, String>?
    /** With darkRoot: the dark scheme is <html>'s theme or the system's appearance (a media block on :root with the theme
     *  block's tokens: Tailwind's `@custom-variant dark` over both; StyleTable.darkSystem). iOS: NNStyleTable.darkSystem. */
    val darkSystem: Boolean
    /** With darkSystem: a light theme on <html> (`:root.light`) that beats the media block: the system's dark is the
     *  scheme only without it (StyleTable.lightRoot). iOS: NNStyleTable.lightRoot. */
    val lightRoot: Pair<String, String>?
    val fonts: Map<String, List<NNFontFace>>
    /** The stylesheet's @keyframes, and those an inline style defines at run time ([defineKeyframes]). */
    var keyframes: Map<String, List<NNKeyframe>>
        private set
    private val definedKeyframes = HashSet<String>()
    /** The text that last defined each name ([defineKeyframes]). */
    private val keyframeSource = HashMap<String, String>()

    /** Keyframes defined at run time: an inline style's `$keyframes` (the Motion shim's repeating animations and its
     *  per-key transform timings: runtime/shims/motion.js), a JSON object of name → [[offset, {style object}]…], each
     *  stop's declarations parsed as an inline style's (`animationTimingFunction`: its easing to the next stop). Names
     *  are the shim's (content hashes) or a run-time sheet's; a text that already defines what stands is skipped. Swift twin:
     *  NNStyleTable.define(keyframes:). */
    fun defineKeyframes(text: String, missing: Boolean = false) {
        if (text in definedKeyframes) return
        val all = NNJSON.asObject(runCatching { NNJSON.parse(text) }.getOrNull()) ?: return
        definedKeyframes.add(text)
        val out = HashMap(keyframes)
        for ((name, list) in all) {
            if (missing && out[name] != null) continue // (a prepended run-time sheet's: setRuntimeSheets)
            val stops = NNJSON.asList(list) ?: continue
            // a text whose name this one redefines is no longer what stands: defined again, it applies again (a
            // run-time sheet going A -> B -> A)
            keyframeSource.put(name, text)?.let { if (it != text) definedKeyframes.remove(it) }
            out[name] = stops.mapNotNull { stop ->
                val f = NNJSON.asList(stop) ?: return@mapNotNull null
                if (f.size != 2) return@mapNotNull null
                val offset = NNJSON.asDouble(f[0]) ?: return@mapNotNull null
                val decls = NNJSON.asObject(f[1]) ?: return@mapNotNull null
                NNKeyframe(offset, NNInlineStyle.decls(LinkedHashMap(decls.toSortedMap()), fonts, rem))
            }.sortedBy { it.offset }
        }
        keyframes = out
    }
    /** @property initial values of element-local vars (template text). */
    internal val initialVars: Map<String, String>
    /** The custom properties `:root` declares (`--popover`, `--radius`…), light and dark (the dark set lists what
     *  differs): what `var()` in an inline `style` object, and the resolver's var() an ancestor does not set, resolve
     *  against. */
    private val rootVarsLight: LinkedHashMap<String, String>
    private val rootVarsDark: LinkedHashMap<String, String>
    /** The CSS text of the root vars the converter typed (a color as hex, a length as px), per scheme: what
     *  `getComputedStyle(<html>).getPropertyValue("--x")` answers in islands (customVar), as Chrome serializes them. */
    private val rootVarTextLight: Map<String, String>
    private val rootVarTextDark: Map<String, String>
    /** Root vars whose value reads other vars (`--default-font-family: var(--font-geist-sans)`, a next/font class's var):
     *  the root element resolves them against its own (NNStyleResolver), and every element inherits what it gets. */
    internal var rootTemplates: List<String>
        private set
    /** styles.json `scriptVars`: what entries and root vars become once something sets a global custom property at run
     *  time, as JSON text parsed when that first happens ([scriptVar]). */
    private val scriptVarsText: String?
    private val scriptVars: Map<String, Any?>? by lazy { scriptVarsText?.let { NNJSON.asObject(NNJSON.parse(it.toByteArray())) } }
    private val scriptNames: Set<String>
    /** Registered custom properties whose syntax is `<color>` or `<length>` alone (styles.json `syntax`): [customVar]
     *  serializes their computed value, and transitions interpolate them (NNLayoutAnimations: var transitions). */
    val syntax: Map<String, String>
    /** Element-local custom properties (`@property … inherits: false`): every other one an element sets inherits. */
    internal val localVars: Set<String>
    // A virtual row knows its index and count. Only selectors needing other siblings'
    // actual attributes or content require retaining their elements to resolve visibility.
    private val siblingVisibility = HashSet<NNStyleEntry>()
    private val visibilityAncestors = ArrayList<Pair<Int, NNSelector.Compound>>()
    internal val hasSiblingVisibility: Boolean get() = siblingVisibility.isNotEmpty() || visibilityAncestors.isNotEmpty()

    private fun NNSelector.Compound.needsSiblings(): Boolean =
        nthOf.isNotEmpty() || relations.any { it.first == "+" || it.first == "~" } ||
        has.any { it.first == "+" || it.first == "~" } || negations.any { it.needsSiblings() } ||
        pseudos.any { (p, _) -> when (p) {
            is NNSelector.Compound.Pseudo.Nth -> p.ofType
            is NNSelector.Compound.Pseudo.Only -> p.ofType
            else -> false
        } }

    internal fun needsSiblingElements(tag: String, classes: String, parentClasses: String): Boolean {
        if (siblingVisibility.isNotEmpty() && rules(tag, classes, parentClasses).entries.any { it in siblingVisibility }) return true
        if (visibilityAncestors.isEmpty()) return false
        val names = classNames(classes)
        return visibilityAncestors.any { (sheet, c) ->
            (sheet < 0 || sheet in sheets.rank) && (c.tag == null || c.tag == tag) && c.classes.all { it in names }
        }
    }

    /** Classes whose elements other elements' styles depend on (relation compounds: `group`, `peer`…). */
    var relationClasses: Set<String> = emptySet()
        private set
    /** Classes of related elements tested with :has() (`group-has-*`): structure changes below one restyle its subtree. */
    var relationHasClasses: Set<String> = emptySet()
        private set
    /** Relation compounds that may be <html>'s with a descendant :has() (NNSelector.rootHasCompounds): web islands'
     *  pages mirror what natively matches their arguments (NNWebIsland.rootHas). Empty for most apps. */
    internal var rootHasCompounds: List<NNSelector.Compound> = emptyList()
        private set
    /** Related compounds with a :has() and no class (NNSelector.relationHasOthers). Empty for most apps. */
    internal var relationHasOthers: List<NNSelector.Compound> = emptyList()
        private set
    /** The props their :has() conditions test (NNSelector.hasProps) and the classes: only a change of one of these below
     *  them restyles their subtrees (any className or `checked` change restyled the whole document, Racketshop's `<html>`). */
    internal var relationHasOthersProps: Set<String> = emptySet()
        private set
    internal var relationHasOthersClasses: Set<String> = emptySet()
        private set
    /** Attributes whose changes restyle the element's relatives when a relation without classes looks at them
     *  (`details[open] > summary`). */
    var relationAttributes: Set<String> = emptySet()
        private set
    /** Every attribute name tested by any selector in this table (O(1) guard for value-echo no-ops). */
    var usedAttributes: Set<String> = emptySet()
        private set
    internal var invalidation = NNAttributeIndex()
        private set
    /** A data attribute whose relations reach only into the element's own subtree. */
    internal var subtreeAttributes: Set<String> = emptySet()
        private set
    /** The props :has() compounds test (NNSelector.hasProps): changing one restyles the elements above that read it. */
    var hasProps: Set<String> = emptySet()
        private set
    /** The compounds an element of a web island may be tested against, as CSS (NNSelector.islandQueries): its page
     *  answers them (NNWebIslandView). Empty for most apps: no :has() and no sibling relation. */
    var islandQueries: List<String> = emptyList()
        private set
    /** The element states some entry tests (its condition or a compound of its selector): forms/NNFormStates keeps the
     *  value-driven form states only when one is. */
    var usedStates: NNElementState = NNElementState.none
        private set
    /** The relation compounds that test states (NNSelector.stateRelations): a state change on an element one can match
     *  restyles the elements it reaches (NNDocument.stateChanged). */
    internal var stateRelations: List<Pair<NNSelector.StateRelation, List<NNSelector.Reach>>> = emptyList()
        private set
    /** The states those compounds test: a change of no other one restyles any relative. */
    var relationStates: NNElementState = NNElementState.none
        private set
    /** An entry sets a counter property or reads counters in `content` (the document then evaluates CSS counters). */
    var usesCounters: Boolean = false
        private set
    internal val inherited: BooleanArray
    /** The inherited properties before NNProp.SVG_START (the cascade copies these from the parent: ~30 of 144), and the
     *  SVG properties that do not inherit (reset when the parent's SVG properties are taken as a whole). */
    internal val inheritedProps: Array<NNProp>
    internal val svgResets: Array<NNProp>
    private var tags: Map<String, List<NNStyleEntry>>
    private var classes: Map<String, List<NNStyleEntry>>
    /** Whether a rule selects `.name` (a utility the app's CSS has: NNSegmentSlide.declaredMotion). */
    fun hasClassRule(name: String) = classes.containsKey(name)
    internal fun isEmptyClass(name: String) = classes[name]?.isEmpty() == true
    private var children: Map<String, List<NNStyleEntry>>
    /** Entries for the descendants of an element with the class whose subject has no class or type (`.x *`, Tailwind
     *  4's `**:` variants), their selectors keeping the whole chain. */
    private var descendants: Map<String, List<NNStyleEntry>>
    /** The classes [descendants] files entries under: an element's ancestors having some of them select those entries. */
    var descendantClasses: Set<String>
        private set
    /** Some entry is an `@starting-style` one (NNRuleSet.hasStarting): only then does a subtree shown again after
     *  `display: none` restyle to find its starting styles (NNDocument.resolveStyles). */
    var hasStarting: Boolean
        private set
    /** The rule sets resolve against (cache included): the route-scoped sheets of the tree being styled (NNDocument
     *  sets its own), else of the one shown last. A table without route-scoped sheets has only this one. */
    var sheets = NNSheetSet()
    /** Route-scoped sheets (styles.json `sheets`, by their path below /_next/) and those only some root layouts load. */
    private val sheetIndex: Map<String, Int>
    private val rootSheets: Set<Int>
    /** next/dynamic imports' sheets (styles.json `sheetChunks`): a sheet and the chunks a shown payload's scripts must
     *  all name (the page that loads the import). */
    private val sheetChunks: List<Pair<Int, List<String>>>
    val loadedSheets: Set<Int> get() = sheets.rank.keys
    /** Whether [set] (of this table) holds a sheet only some root layouts load: going back to a page that linked no
     *  stylesheet starts its set again then (NNDocument.showSheets). iOS: NNStyleTable.holdsRootSheets. */
    fun holdsRootSheets(set: NNSheetSet): Boolean = set.owner === this && set.rank.keys.any { it in rootSheets }
    val hasScopedSheets: Boolean get() = sheetIndex.isNotEmpty()
    /** styles.json `groups` (tables with route-scoped sheets). */
    private val groups: List<Long>
    private val layerDeclarations = HashMap<Int, MutableList<Pair<Int, Int>>>()
    /** styles.json `cascade` (layers, runs, end): where run-time stylesheets' rules go (runtime/web/sheets.js asks for
     *  it: NNFormsBridge "styleCascade"); null in a table from before them. */
    var cascade: Map<String, Any?>?
        private set
    /** The run-time sheets' entries set last ([setRuntimeSheets]), and how many times they changed: a rule set cached
     *  before (NNSheetSet.cache, of any tree) is dropped when its generation is older. */
    private var runtimeSheetsJSON: String
    private var generation: Int

    init {
        val root = try { NNJSON.asObject(NNJSON.parse(json)) } catch (e: NNJSON.SyntaxError) { null } ?: throw DecodeError.NotATable()
        val version = NNJSON.asInt(root["v"]) ?: 0L
        if (version != 1L) throw DecodeError.UnsupportedVersion(version)
        rem = NNJSON.asDouble(root["rem"]) ?: 16.0
        foldedRem = rem
        remRuntime = root["remRuntime"] == true
        textScale = root["textScale"] == true
        uaEntries = NNJSON.asInt(root["ua"]) ?: 0L
        importantEntries = NNJSON.asInt(root["important"]) ?: Long.MAX_VALUE
        lightDark = root["lightDark"] == true
        darkRoot = NNJSON.asStringList(root["darkRoot"])?.let { if (it.size == 2) it[0] to it[1] else null }
        darkSystem = root["darkSystem"] == true
        lightRoot = NNJSON.asStringList(root["lightRoot"])?.let { if (it.size == 2) it[0] to it[1] else null }
        // the page's @counter-style rules
        NNCounterStyle.define((NNJSON.asObject(root["counterStyles"]) ?: emptyMap()).mapNotNull { (k, v) -> NNJSON.asObject(v)?.let { k to it } }.toMap())
        // the page's @position-try rules (dom/NNAnchors): each one's declarations by property
        positionTry = (NNJSON.asObject(root["positionTry"]) ?: emptyMap()).mapNotNull { (k, v) ->
            NNJSON.asObject(v)?.let { o -> k to decodeDecls(o).decls.associate { it.prop to it.value } }
        }.toMap()
        val inheritedNames = (NNJSON.asStringList(root["inherited"]) ?: emptyList()).toHashSet()
        inherited = BooleanArray(NNProp.count) { inheritedNames.contains(NNProp.allCases[it].name) }
        inheritedProps = NNProp.coreCases.filter { inheritedNames.contains(it.name) }.toTypedArray()
        svgResets = NNProp.svgCases.filter { !inheritedNames.contains(it.name) }.toTypedArray()
        val groups = (NNJSON.asDoubleList(root["groups"]) ?: emptyList()).map { it.toLong() }
        this.groups = groups
        NNJSON.asDoubleList(root["layerDeclarations"])?.let { d ->
            for (i in 0 until d.size - 2 step 3) {
                layerDeclarations.getOrPut(d[i].toInt()) { ArrayList() }.add(d[i + 1].toInt() to d[i + 2].toInt())
            }
        }
        cascade = NNJSON.asObject(root["cascade"])?.let { c ->
            val names = NNJSON.asStringList(c["rootVars"])
            val at = NNJSON.asDoubleList(c["rootAt"])
            mapOf("layers" to (NNJSON.asStringList(c["layers"]) ?: emptyList<String>()), "runs" to (NNJSON.asDoubleList(c["runs"]) ?: emptyList<Double>()),
                "end" to (NNJSON.asDouble(c["end"]) ?: 0.0)) +
                // the folded :root vars' declaration orders (runtime/web/sheets.js: a run-time :root rule before one loses it)
                (if (names != null && at != null) mapOf("rootVars" to names, "rootAt" to at) else emptyMap())
        }
        runtimeSheetsJSON = ""
        generation = 0
        tags = decodeEntries(root["tags"], groups)
        classes = decodeEntries(root["classes"], groups)
        children = decodeEntries(root["children"], groups)
        descendants = decodeEntries(root["descendants"], groups)
        descendantClasses = descendants.keys
        hasStarting = listOf(tags, classes, children, descendants).any { m -> m.values.any { l -> l.any { it.condition.starting } } }
        sheetIndex = HashMap<String, Int>().also { m -> (NNJSON.asStringList(root["sheets"]) ?: emptyList()).forEachIndexed { i, k -> m.putIfAbsent(k, i) } }
        rootSheets = (NNJSON.asDoubleList(root["rootSheets"]) ?: emptyList()).map { it.toInt() }.toHashSet()
        sheetChunks = (NNJSON.asList(root["sheetChunks"]) ?: emptyList()).mapNotNull { v ->
            val l = NNJSON.asStringList(v) ?: return@mapNotNull null
            val s = if (l.size > 1) sheetIndex[l[0]] else null
            s?.let { it to l.drop(1) }
        }
        fonts = decodeFonts(root["fonts"])
        initialVars = NNJSON.asStringMap(root["initial"]) ?: emptyMap()
        val vars = NNJSON.asMapOf(root["vars"]) { NNJSON.asObject(it) } ?: emptyMap()
        fun text(set: Map<String, Any?>?): Map<String, String> {
            val out = LinkedHashMap<String, String>()
            for ((k, v) in set ?: emptyMap()) {
                when (v) {
                    is String -> out[k] = v
                    is Boolean, is Number -> out[k] = numberText(v) // numbers: px lengths
                    // a wide-gamut color (`{"p3": [r, g, b, a]}`: shadcn v4's oklch `--chart-1`) as CSS text NNCSSText reads
                    is Map<*, *> -> NNJSON.asDoubleList(v["p3"])?.takeIf { it.size == 4 }?.let { p ->
                        out[k] = "color(display-p3 ${NNSwift.description(p[0])} ${NNSwift.description(p[1])} ${NNSwift.description(p[2])} / ${NNSwift.description(p[3])})"
                    }
                }
            }
            return out
        }
        val light = text(vars["light"])
        rootVarsLight = LinkedHashMap(light)
        rootVarsDark = LinkedHashMap(light).apply { putAll(text(vars["dark"])) }
        val texts = vars["text"]
        rootVarTextLight = NNJSON.asStringMap(texts?.get("light")) ?: emptyMap()
        rootVarTextDark = NNJSON.asStringMap(texts?.get("dark")) ?: emptyMap()
        rootTemplates = (rootVarsLight.keys + rootVarsDark.keys).toSortedSet()
            .filter { (rootVarsLight[it] ?: "").contains("var(") || (rootVarsDark[it] ?: "").contains("var(") }
        scriptVarsText = NNJSON.asObject(root["scriptVars"])?.get("data") as? String
        scriptNames = NNJSON.asStringList(NNJSON.asObject(root["scriptVars"])?.get("names"))?.toHashSet() ?: emptySet()
        syntax = NNJSON.asStringMap(root["syntax"]) ?: emptyMap()
        // tables from before the runtime custom properties: every var an entry sets is element-local (`--tw-*`)
        localVars = NNJSON.asStringList(root["local"])?.toHashSet() ?: allVarNames(root).toHashSet()
        keyframes = (NNJSON.asMapOf(root["keyframes"]) { NNJSON.asListList(it) } ?: emptyMap()).mapValues { (_, frames) ->
            frames.mapNotNull { f ->
                if (f.size != 2) return@mapNotNull null
                val props = NNJSON.asObject(f[1]) ?: return@mapNotNull null
                NNJSON.asDouble(f[0])?.let { return@mapNotNull NNKeyframe(it, decodeDecls(props).decls) }
                val named = NNJSON.asList(f[0])?.takeIf { it.size == 2 } ?: return@mapNotNull null // `["entry", 0.2]`
                NNKeyframe(NNJSON.asDouble(named[1]) ?: return@mapNotNull null, decodeDecls(props).decls, named[0] as? String ?: return@mapNotNull null)
            }
        }
        deriveSets()
    }

    /** What the entries' selectors and conditions tell the documents (relations, states, :has() props, counters): at
     *  launch, and again when run-time sheets change the entries ([setRuntimeSheets]). */
    private fun deriveSets() {
        invalidation = NNAttributeIndex()
        for (name in children.keys + descendants.keys) invalidation.broad.add(".$name")
        siblingVisibility.clear()
        visibilityAncestors.clear()
        val relation = HashSet<String>()
        val relationHas = HashSet<String>()
        val rootHas = ArrayList<NNSelector.Compound>()
        val hasOthers = ArrayList<NNSelector.Compound>()
        val attributes = HashSet<String>()
        val allAttributes = HashSet<String>()
        val nonlocal = HashSet<String>()
        // A sibling combinator can reach another subtree. Conservatively exclude
        // tests inside :has(), negations and nth-child filters as well.
        fun narrow(c: NNSelector.Compound, local: Boolean) {
            if (!local) for (a in c.attributes) nonlocal.add(a.name)
            for ((comb, r) in c.relations) narrow(r, local && (comb == " " || comb == ">"))
            for (n in c.negations) narrow(n, false)
            for (h in c.has) narrow(h.third, false)
            for (o in c.nthOf) for (x in o.of) narrow(x, false)
        }
        val hasNames = HashSet<String>()
        val queries = HashSet<String>()
        var used = 0
        val stateRels = HashMap<NNSelector.StateRelation, MutableSet<NNSelector.Reach>>() // by the entries' keys: their subjects' class or tag
        for ((key, list) in tags) for (e in list) e.selector?.stateRelations(null, key, stateRels)
        for ((key, list) in classes) for (e in list) e.selector?.stateRelations(key, null, stateRels)
        for (map in listOf(children, descendants)) for (list in map.values) for (e in list) e.selector?.stateRelations(null, null, stateRels)
        for (map in listOf(tags, classes, children, descendants)) for (list in map.values) for (e in list) {
            for (a in e.condition.atoms) used = used or when (a) { is NNCondAtom.State -> a.state.rawValue; is NNCondAtom.NotState -> a.state.rawValue; else -> 0 }
            invalidation.add(e)
            e.selector?.let {
                if (e.condition.pseudo.isEmpty && e.decls.any { d -> d.prop == NNProp.display || d.prop == NNProp.visibility }) {
                    if (it.subject.needsSiblings()) siblingVisibility.add(e)
                    for (c in it.positionAncestors) if (c.classes.isNotEmpty() && c.needsSiblings()) visibilityAncestors.add(e.sheet to c)
                }
                relation.addAll(it.relationClasses)
                relationHas.addAll(it.relationHasClasses)
                rootHas.addAll(it.rootHasCompounds)
                hasOthers.addAll(it.relationHasOthers)
                attributes.addAll(it.relationAttributes)
                it.usedAttributes(allAttributes)
                narrow(it.subject, true)
                hasNames.addAll(it.hasProps)
                it.islandQueries(queries)
                used = used or it.states.rawValue
            }
        }
        usedStates = NNElementState(used)
        stateRelations = stateRels.map { (r, reach) -> Pair(r, reach.toList()) }
        relationStates = NNElementState(stateRels.keys.fold(0) { s, r -> s or r.states.rawValue })
        hasProps = hasNames
        islandQueries = queries.sorted()
        relationClasses = relation
        relationHasClasses = relationHas
        rootHasCompounds = rootHas
        relationHasOthers = hasOthers
        relationHasOthersProps = hasOthers.flatMapTo(HashSet()) { NNSelector.hasProps(it) }
        relationHasOthersClasses = hasOthers.flatMapTo(HashSet()) { c -> c.has.flatMap { it.third.classes } }
        relationAttributes = attributes
        usedAttributes = allAttributes
        subtreeAttributes = attributes.filterTo(HashSet()) { it.startsWith("data-") && it !in nonlocal }
        usesCounters = listOf(tags, classes, children, descendants).any { m -> m.values.any { list -> list.any { e -> e.decls.any { d ->
            d.prop == NNProp.counterReset || d.prop == NNProp.counterIncrement || d.prop == NNProp.counterSet ||
                (d.prop == NNProp.content && NNCounters.reads(d.value))
        } } } }
    }

    /** Run-time stylesheets (`<style>` elements scripts insert, runtime/web/sheets.js files their rules): [json] holds all
     *  the document has, as entries filed as the build's (`{tags, classes, children, descendants}` of [order, cond,
     *  {"$inline": [[key, value]…]}, match | null, tie, important]); they replace those set before. Declarations are
     *  typed as an inline style's (NNInlineStyle: the converter's value rules); the custom properties they declare switch
     *  the build's entries reading them to templates (scriptVar). Whether the entries changed: the caller restyles the
     *  documents styling with this table. iOS twin: NNStyleTable.setRuntimeSheets. */
    fun setRuntimeSheets(json: String): Boolean {
        if (json == runtimeSheetsJSON) return false
        val root = NNJSON.asObject(runCatching { NNJSON.parse(json) }.getOrNull()) ?: return false
        runtimeSheetsJSON = json
        var starting = false
        fun merge(map: Map<String, List<NNStyleEntry>>, key: String): Map<String, List<NNStyleEntry>> {
            val out = HashMap<String, List<NNStyleEntry>>()
            for ((k, list) in map) { val own = list.filter { it.tie == 0 }; if (own.isNotEmpty()) out[k] = own }
            for ((k, raws) in NNJSON.asMapOf(root[key]) { NNJSON.asListList(it) } ?: emptyMap()) {
                val list = ArrayList(out[k] ?: emptyList())
                for (raw in raws) {
                    val e = runtimeEntry(raw) ?: continue
                    if (e.condition.starting) starting = true
                    // after the entries of a lower order or of its own order with a lower tie (the build's: 0)
                    val at = list.indexOfFirst { it.order > e.order || (it.order == e.order && it.tie > e.tie) }
                    list.add(if (at < 0) list.size else at, e)
                }
                if (list.isNotEmpty()) out[k] = list
            }
            return out
        }
        tags = merge(tags, "tags")
        classes = merge(classes, "classes")
        children = merge(children, "children")
        descendants = merge(descendants, "descendants")
        descendantClasses = descendants.keys
        if (starting) hasStarting = true
        deriveSets()
        // a custom property a run-time rule declares (`:root { --brand: … }`, `.scope { --brand: … }`): the build's
        // rules reading it had the build's value substituted; they take their templates, as for a script's setProperty
        val declared = java.util.TreeSet<String>()
        for (bucket in listOf(tags, classes, children, descendants)) for (list in bucket.values) for (e in list) if (e.tie != 0) for (v in e.vars) declared.add(v.name)
        for (name in declared) scriptVar(name)
        // their @keyframes (sheets.js): an appended sheet's over the build's of the same name, a prepended sheet's only
        // where the build has none (a removed sheet's stay defined)
        (root["keyframes"] as? String)?.let { defineKeyframes(it) }
        (root["keyframesBefore"] as? String)?.let { defineKeyframes(it, missing = true) }
        generation++
        sheets.cache.clear()
        return true
    }

    private fun runtimeEntry(raw: List<Any?>): NNStyleEntry? {
        if (raw.size != 6) return null
        val order = NNJSON.asInt(raw[0]) ?: return null
        val cond = raw[1] as? String ?: return null
        val pairs = NNJSON.asList(NNJSON.asObject(raw[2])?.get("\$inline")) ?: return null
        val tie = NNJSON.asInt(raw[4]) ?: return null
        val style = LinkedHashMap<String, Any?>()
        for (p in pairs) { val kv = NNJSON.asStringList(p); if (kv != null && kv.size == 2) style[kv[0]] = kv[1] }
        val condition = NNCondition(cond)
        val selector = NNJSON.asObject(raw[3])?.let { NNSelector(it) }
        val decls = NNInlineStyle.decls(style, fonts, rem)
        var dependency = condition.dependency.union(selector?.dependency ?: NNStyleDependency.none)
        if (decls.any { NNEnvLength.usesContainerUnits(it.value) }) dependency = dependency.union(NNStyleDependency.container)
        val vars = NNInlineStyle.vars(style).toSortedMap().map { (k, v) -> NNVar(k, v) }
        val native = NNInlineStyle.native(style).toSortedMap().map { (k, v) -> NNVar(k, v) }
        return NNStyleEntry(order, condition, decls, vars, native, selector, dependency, -1, if (groups.isEmpty()) 0 else group(order, groups),
            tie.toInt(), NNJSON.asInt(raw[5]) == 1L)
    }

    /** The `:root` custom property `name` in the light or dark scheme: what every element of the page inherits unless an
     *  ancestor sets it (NNStyleResolver's var() lookup falls back to it). */
    internal fun rootVar(name: String, dark: Boolean): String? = if (dark) rootVarsDark[name] else rootVarsLight[name]
    /** Every `:root` custom property's name (either scheme) and every registered one with an initial value: the golden
     *  dumps' customVar records. */
    val customVarNames: List<String> get() = (rootVarsDark.keys + initialVars.keys).toList()

    /** Custom property `name` as an element has it (CSSOM getPropertyValue, islands' getComputedStyle: NNFormsBridge):
     *  its own or inherited value (`inherited`), else the `:root` one in the scheme as its CSS text, else its @property
     *  initial value (the converter emits every registered property's, as the table's text: a `<color>` one reads
     *  `#rrggbbaa` where Chrome serializes `rgba(…)`); "" when it has none (or it is invalid at computed-value time).
     *  The element-local ones composed values read (`local`) are not kept per element: an element reads their initial
     *  value even where it sets one (Chrome: its own). iOS: NNStyleTable.swift customVar (lockstep). */
    fun customVar(name: String, inherited: Map<String, String>?, dark: Boolean): String {
        fun root(): String? {
            val v = rootVar(name, dark) ?: return null
            // a dark var that is the light one (`dark` lists only the differences) has the light declaration's text
            val text = if (dark) rootVarTextDark[name] ?: (if (v == rootVarsLight[name]) rootVarTextLight[name] else null) else rootVarTextLight[name]
            return text ?: v
        }
        val v = (if (name in localVars) null else inherited?.get(name)) ?: root() ?: initialVars[name]
        return if (v == null || v == INVALID_VAR) "" else registered(name, v.trim())
    }

    /** A registered custom property's value as Chrome serializes its computed value: a `<color>` in sRGB as `rgb(r, g, b)`
     *  / `rgba(r, g, b, a)` (lab(), oklch(), color() keep their text), a `<length>` in px; others as their text. */
    internal fun registered(name: String, text: String): String {
        when (syntax[name]) {
            "color" -> {
                val lower = text.lowercase()
                if (listOf("lab(", "lch(", "oklab(", "oklch(", "color(").any { lower.startsWith(it) }) return text
                val c = (NNCSSText.colorValue(NNProp.color, text, NNColor(0.0, 0.0, 0.0)) as? NNStyleValue.Color)?.value ?: return text
                if (c.displayP3) return text
                return rgbText(c)
            }
            "length" -> {
                val t = text.lowercase()
                val (unit, scale) = if (t.endsWith("rem")) "rem" to rem else if (t.endsWith("px")) "px" to 1.0 else "" to 0.0
                val n = if (scale > 0) t.dropLast(unit.length).toDoubleOrNull() else null
                return if (n == null) (if (t == "0") "0px" else text) else shortNumber(n * scale) + "px"
            }
            else -> return text
        }
    }

    // ---- custom properties set at run time ----

    /** The custom properties something set at run time (a script on <html>'s style, an element's inline style) that
     *  the table knows: an inline style's var() keeps them for the resolver ([substituteRootVars], [readsLiveVar]). */
    internal val liveVars = HashSet<String>()
    private var liveRoot: Pair<Map<String, String>, Map<String, String>>? = null
    private val switched = HashSet<Long>()
    private var entriesByOrder: HashMap<Long, ArrayList<NNStyleEntry>>? = null

    /** Something set custom property `name` at run time (`documentElement.style.setProperty("--primary", …)`, an
     *  element's `style={{ "--primary": … }}`): the first time, the entries reading it (and the root vars defined with
     *  it, which then compute on <html>: `--color-primary: var(--primary)`) take their templates (styles.json
     *  `scriptVars`), whose var()s the resolver substitutes per element. Whether anything changed: the documents styling
     *  with the table restyle then (NNDocument.scriptVarsSet). Main thread. iOS: NNStyleTable.swift scriptVar (lockstep). */
    fun scriptVar(name: String): Boolean {
        if (!name.startsWith("--") || name in liveVars || !(name in scriptNames || rootVarsDark.containsKey(name) || initialVars.containsKey(name))) return false
        val index = scriptIndex
        val byOrder = entriesByOrder ?: HashMap<Long, ArrayList<NNStyleEntry>>().also { m ->
            // the build's entries (a run-time one of the same order keeps its own declarations: tie != 0)
            for (bucket in listOf(tags, classes, children, descendants)) for (list in bucket.values) for (e in list) if (e.tie == 0) m.getOrPut(e.order) { ArrayList() }.add(e)
            entriesByOrder = m
        }
        // what reads a reached var, to a fixed point: the root vars defined with one (`--color-primary: var(--primary)`),
        // and the entries; a custom property a switched entry declares is reached too (`.a { --x: var(--primary) }`
        // switched: `.b { color: var(--x) }` reads it). Only what reads a reached var is visited (scriptIndex).
        val reached = hashSetOf(name)
        val queue = arrayListOf(name)
        while (queue.isNotEmpty()) {
            val n = queue.removeAt(queue.size - 1)
            for (k in index.root[n] ?: emptyList()) if (reached.add(k)) queue.add(k)
            for ((order, props) in index.entries[n] ?: emptyList()) {
                if (order in switched) continue
                val list = byOrder[order] ?: continue
                switched.add(order)
                val d = decodeDecls(props)
                val propsSet = d.decls.map { it.prop }.toHashSet(); val names = d.vars.map { it.name }.toHashSet()
                for (e in list) {
                    e.replaceDeclarations(e.decls.filter { it.prop !in propsSet } + d.decls, e.vars.filter { it.name !in names } + d.vars)
                }
                for (v in names.sorted()) if (reached.add(v)) queue.add(v)
            }
        }
        val light = index.light
        val dark = index.dark
        for (k in reached.sorted()) {
            if (light[k] == null && dark[k] == null) continue
            light[k]?.let { rootVarsLight[k] = it }
            (dark[k] ?: light[k])?.let { rootVarsDark[k] = it }
            if (k !in rootTemplates) rootTemplates = (rootTemplates + k).sorted()
        }
        liveVars.addAll(reached)
        liveRoot = null
        return true
    }

    /** styles.json `scriptVars` parsed and indexed once, the first time something switches: the entries (by cascade order)
     *  and the root vars each custom property's `var()`s are read by, and the root templates (light, dark). A switch then
     *  visits only what reads the vars it reaches (a 32-var theme preset on shadcn-v4's 3.7 MB table took 12.9 G
     *  instructions scanning every template per var:). */
    private class ScriptIndex(val entries: Map<String, List<Pair<Long, Map<String, Any?>>>>, val root: Map<String, List<String>>,
                              val light: Map<String, String>, val dark: Map<String, String>)
    private val scriptIndex: ScriptIndex by lazy {
        val root = NNJSON.asObject(scriptVars?.get("root"))
        val light = NNJSON.asStringMap(root?.get("light")) ?: emptyMap()
        val dark = NNJSON.asStringMap(root?.get("dark")) ?: emptyMap()
        val entries = HashMap<String, ArrayList<Pair<Long, Map<String, Any?>>>>()
        val byVar = HashMap<String, ArrayList<String>>()
        for ((key, raw) in NNJSON.asObject(scriptVars?.get("entries")) ?: emptyMap()) {
            val order = key.toLongOrNull() ?: continue
            val props = NNJSON.asObject(raw) ?: continue
            for (n in varNames(props)) entries.getOrPut(n) { ArrayList() }.add(order to props)
        }
        for ((k, t) in HashMap(dark).apply { putAll(light) }) for (n in varNames(t)) if (n != k) byVar.getOrPut(n) { ArrayList() }.add(k)
        ScriptIndex(entries, byVar, light, dark)
    }

    /** Whether `text` reads a custom property something set at run time (an inline style's var() then stays a reference). */
    fun readsLiveVar(text: String): Boolean =
        (liveVars.isNotEmpty() || entryVars.isNotEmpty()) && varNames(text).any { it in liveVars || it in entryVars }

    /** The root vars some entry sets on an element (`<html>`'s under a condition: Radix Themes' P3 palette under `ios`, a
     *  theme preset's `:root[data-theme=x]`; a theme class's): an inline style's var() keeps them for the resolver, which
     *  reads the element's inherited value (substituting :root's at style time missed the override). iOS: entryVars. */
    private val entryVars: Set<String> by lazy {
        val out = HashSet<String>()
        for (bucket in listOf(tags, classes, children, descendants)) for (list in bucket.values) for (e in list) for (v in e.vars) if (v.name in rootVarsDark) out.add(v.name)
        out
    }

    /** `text` with its `var(--x[, fallback])` references to `:root` custom properties replaced (light or dark values).
     *  Others take their fallback (or nothing), unless `keepUnknown`: then they stay as written, for the resolver, which
     *  substitutes the element's own and inherited custom properties (inline custom properties and composed values). */
    fun substituteRootVars(text: String, dark: Boolean, keepUnknown: Boolean = false): String {
        if (!text.contains("var(")) return text
        val live = liveRoot ?: (if (liveVars.isEmpty() && entryVars.isEmpty()) rootVarsLight to rootVarsDark
            else rootVarsLight.filterKeys { it !in liveVars && it !in entryVars } to rootVarsDark.filterKeys { it !in liveVars && it !in entryVars }).also { liveRoot = it }
        val vars = if (dark) live.second else live.first
        return if (keepUnknown) NNCSSText.substituteKnown(text, vars) else NNCSSText.substitute(text, vars, initialVars)
    }

    /** A runtime template's text finished for an element: its custom properties (`lookup`, then @property initial
     *  values) substituted and its `rem` lengths in px at this table's root font size, so NNCSSText parses (and memoizes)
     *  text that says everything (SPEC §15). null: a var() without fallback is missing (invalid at computed-value time). */
    fun finish(text: String, lookup: (String) -> String?): String? = finish(text, lookup, null)

    /** `rem`: instead of the root's font size (the root's own templates: the initial size). */
    fun finish(text: String, lookup: (String) -> String?, rem: Double?): String? {
        val t = NNCSSText.substitute(text, lookup, initialVars) ?: return null
        if (!remRuntime || rem != null || !t.contains("rem")) return NNCSSText.remUnits(t, rem ?: this.rem)
        // a table with runtime rem keeps rem in its templates: their px text at the current root size, made once per
        // text (NNStyleTable.swift's finish)
        if (remTextsAt != this.rem || remTexts.size > 4096) { remTexts.clear(); remTextsAt = this.rem }
        return remTexts.getOrPut(t) { NNCSSText.remUnits(t, this.rem) }
    }
    private val remTexts = HashMap<String, String>()
    private var remTextsAt = Double.NaN

    /** A table with route-scoped sheets: the entries of the sheets in the document (global ones, and the route-scoped
     *  ones shown payloads linked), in cascade order with the sheets' insertion order inside each cascade group. */
    private fun scopedEntries(lists: List<List<NNStyleEntry>>): List<NNStyleEntry> {
        class Ranked(val e: NNStyleEntry, val rank: Int, val index: Int)
        val ranked = ArrayList<Ranked>()
        for (e in lists.flatten()) {
            val rank = if (e.sheet < 0) 0 else sheets.rank[e.sheet] ?: continue
            ranked.add(Ranked(e, rank, ranked.size))
        }
        return ranked.sortedWith { a, b ->
            when {
                a.e.group != b.e.group -> {
                    val ranks = sheets.groupRanks
                    if (ranks.isNotEmpty() && ranks[a.e.group] != ranks[b.e.group]) ranks[a.e.group].compareTo(ranks[b.e.group])
                    else a.e.group.compareTo(b.e.group)
                }
                a.rank != b.rank -> a.rank.compareTo(b.rank)
                a.e.order != b.e.order -> a.e.order.compareTo(b.e.order)
                a.e.tie != b.e.tie -> a.e.tie.compareTo(b.e.tie)
                else -> a.index.compareTo(b.index)
            }
        }.map { it.e }
    }

    /** Replay the compiler's layer tree in document order, children before parent.
     *  Preserve specificity within each layer and reverse the layers for !important (iOS twin). */
    private fun groupRanks(rank: Map<Int, Int>): IntArray {
        if (layerDeclarations.isEmpty()) return IntArray(0)
        val count = (cascade?.get("layers") as? List<*>)?.size ?: return IntArray(0)
        val runs = cascade?.get("runs") as? List<*> ?: return IntArray(0)
        if (runs.size != 5 * groups.size) return IntArray(0)
        val children = HashMap<Int, MutableList<Int>>()
        val seen = HashSet<Int>()
        for (sheet in listOf(-1) + rank.keys.sortedBy { rank[it] }) {
            for ((id, parent) in layerDeclarations[sheet].orEmpty()) {
                if (id in 0 until count && seen.add(id)) children.getOrPut(parent) { ArrayList() }.add(id)
            }
        }
        val order = ArrayList<Int>()
        fun visit(parent: Int) {
            for (child in children[parent].orEmpty()) { visit(child); order.add(child) }
        }
        visit(-1)
        for (id in 0 until count) if (id !in seen) order.add(id)
        if (order.size != count || order.indices.all { order[it] == it }) return IntArray(0)
        val ranks = HashMap<Int, Int>()
        for ((i, id) in order.withIndex()) {
            ranks[1 + id] = 1 + i
            ranks[2 + 2 * count - id] = 2 + 2 * count - i
        }
        return IntArray(groups.size) { i ->
            val r = (runs[5 * i + 1] as Number).toInt()
            ranks[r] ?: r
        }
    }

    /** A shown payload's `<link rel=stylesheet>` hrefs (NNRouteResources.css): their route-scoped sheets apply from now
     *  on, and after them a next/dynamic import's sheet when its [scripts] (NNRouteResources.scripts) name all of a
     *  page's chunks that load it ([sheetChunks]: a browser links it when the import loads). [wholeTree]: a whole route's payload (not a segment's); when its root layout's sheets differ from the loaded
     *  ones (another root layout: Next loads the page in full) a new set ([sheets]) starts from it: the trees showing
     *  the old one keep it (the page below, for going back). Whether the set changed: its rule sets are dropped then,
     *  and the caller restyles the documents that show it (NNDocument.loadSheets). */
    fun loadSheets(hrefs: List<String>, wholeTree: Boolean, scripts: List<String> = emptyList()): Boolean {
        if (sheetIndex.isEmpty()) return false
        val linked = hrefs.mapNotNull { sheetIndex[sheetKey(it)] }.toMutableList() // in the payload's (cascade) order
        if (sheetChunks.isNotEmpty()) {
            val named = scripts.mapTo(HashSet()) { sheetKey(it) }
            for ((s, chunks) in sheetChunks) if (named.containsAll(chunks)) linked.add(s)
        }
        val restart = wholeTree && rootSheets.isNotEmpty() && linked.toSet().intersect(rootSheets) != loadedSheets.intersect(rootSheets)
        val next = LinkedHashMap<Int, Int>()
        if (!restart) next.putAll(sheets.rank)
        for (s in linked) if (s !in next) next[s] = next.size + 1
        sheets.owner = this
        if (next == sheets.rank) return false
        if (restart) sheets = NNSheetSet().also { it.owner = this }
        sheets.rank = next
        sheets.groupRanks = groupRanks(next)
        sheets.cache.clear()
        sheets.stamp = NNSheetSet.nextStamp()
        return true
    }

    /** A full load: no route-scoped sheet is loaded until a payload links it again (a launch at another route than the
     *  screen rendered speculatively, NNLaunch.open). */
    fun resetSheets() {
        if (sheets.rank.isEmpty()) return
        sheets = NNSheetSet()
    }

    /** A class no rule styles that is still no typo ([NNRuleSet.unknownClasses]): one the table knows as a parent's or an
     *  ancestor's (`.group:hover .x`), Tailwind's group / peer markers (`group/button`: no rule when no `group-hover/button:`
     *  class uses it) and the colour-scheme class a theme library puts on `<html>` (next-themes' `light`). iOS: lockstep. */
    fun isMarker(c: String): Boolean =
        children.containsKey(c) || descendants.containsKey(c) || c == "group" || c == "peer" || c.startsWith("group/") ||
            c.startsWith("peer/") || c == "light" || c == "dark"

    /** Entries for an element: `*`, its tag (and `:root` for `html`), its classes, the entries its parent's classes give
     *  their children, then those its ancestors' classes give their descendants (`ancestorClasses`: the classes of
     *  [descendantClasses] some ancestor has, [ancestorClasses]). Cached per combination. Not thread-safe: use from one
     *  thread (nn-core in the app). */
    fun rules(tag: String, className: String, parentClassName: String = "", ancestorClasses: List<String> = emptyList()): NNRuleSet {
        val key = if (ancestorClasses.isEmpty()) "$tag|$className|$parentClassName"
            else "$tag|$className|$parentClassName|" + ancestorClasses.joinToString(" ")
        if (sheets.generation != generation) { sheets.cache.clear(); sheets.generation = generation }
        sheets.cache[key]?.let { return it }
        val lists = ArrayList<List<NNStyleEntry>>()
        lists.add(tags["*"] ?: emptyList())
        lists.add(tags[tag] ?: emptyList())
        if (tag == "html") lists.add(tags[":root"] ?: emptyList())
        val unknown = ArrayList<String>()
        for (c in classNames(className)) {
            val entries = classes[c]
            if (entries != null) lists.add(entries) else if (!isMarker(c)) unknown.add(c)
        }
        for (c in classNames(parentClassName)) children[c]?.let { lists.add(it) }
        for (c in ancestorClasses) descendants[c]?.let { lists.add(it) }
        // Stable by (order, position): entries with equal order (light/dark variants of one rule) keep table order.
        val entries = if (sheetIndex.isEmpty()) lists.flatten().withIndex()
            .sortedWith { x, y -> if (x.value.order != y.value.order) x.value.order.compareTo(y.value.order) else if (x.value.tie != y.value.tie) x.value.tie.compareTo(y.value.tie) else x.index.compareTo(y.index) }
            .map { it.value } else scopedEntries(lists)
        var dependency = NNStyleDependency.none
        for (e in entries) dependency = dependency.union(e.dependency)
        var generates = NNElementState.none
        for (e in entries) {
            if (e.condition.pseudo == NNElementState.firstLetter || e.condition.pseudo == NNElementState.firstLine || e.condition.pseudo == NNElementState.detailsContent || (!e.condition.pseudo.isEmpty && e.decls.any { it.prop == NNProp.content })) {
                generates = generates.union(e.condition.pseudo)
            }
        }
        val set = NNRuleSet(entries, dependency, unknown, generates, entries.any { it.condition.starting },
            entries.flatMap { if (it.dependency.contains(NNStyleDependency.relatives)) it.selector?.positionAncestors ?: emptyList() else emptyList() })
        sheets.cache[key] = set
        return set
    }

    /** The [descendantClasses] an element's children have among their ancestors: its parent's (`inherited`) and its own
     *  classes', sorted (a cache key). Empty, without a look at the classes, for tables without descendant entries. */
    fun ancestorClasses(inherited: List<String>, classes: List<String>): List<String> {
        if (descendantClasses.isEmpty()) return emptyList()
        val own = classes.filter { descendantClasses.contains(it) && !inherited.contains(it) }
        return if (own.isEmpty()) inherited else (inherited + own).toSortedSet().toList()
    }

    /** The entries filed under one key, in table order (the dev inspector lists them per selector):
     *  [Key.Tag] ("*", "div", ":root"), [Key.Class], or [Key.Children] (`.x > *` rules of the class). */
    sealed class Key {
        data class Tag(val name: String) : Key()
        data class Class(val name: String) : Key()
        data class Children(val name: String) : Key()
        data class Descendants(val name: String) : Key()
    }

    internal fun entries(key: Key): List<NNStyleEntry> = when (key) {
        is Key.Tag -> tags[key.name] ?: emptyList()
        is Key.Class -> classes[key.name] ?: emptyList()
        is Key.Children -> children[key.name] ?: emptyList()
        is Key.Descendants -> descendants[key.name] ?: emptyList()
    }

    internal class Decls(val decls: List<NNDecl>, val vars: List<NNVar>, val native: List<NNVar>)

    companion object {
        /** What a root template that is invalid on the root element is: missing for every element (no fallback to its text). */
        internal const val INVALID_VAR = "\u0000invalid"

        /** The class names of a `class` attribute: separated by ASCII whitespace, as in HTML (a no-break space is part
         *  of a name). */
        fun classNames(className: String): List<String> = NNSwift.split(className) { isASCIIWhitespace(it) }

        private fun isASCIIWhitespace(c: Char): Boolean = c == ' ' || c == '\t' || c == '\n' || c == '\u000C' || c == '\r'

        /** NSNumber's description of a JSON number: integers without a fraction, others shortest. */
        private fun numberText(v: Any): String {
            val d = when (v) { is Boolean -> if (v) 1.0 else 0.0; is Number -> v.toDouble(); else -> 0.0 }
            if (v is Long || v is Int) return v.toString()
            return if (d == Math.rint(d) && Math.abs(d) < 1e15) d.toLong().toString() else NNSwift.description(d)
        }

        private fun allVarNames(root: Map<String, Any?>): List<String> {
            val out = ArrayList<String>()
            for (key in listOf("tags", "classes", "children", "descendants")) {
                val dict = NNJSON.asMapOf(root[key]) { NNJSON.asListList(it) } ?: continue
                for (list in dict.values) for (e in list) {
                    if (e.size < 3) continue
                    out += (NNJSON.asObject(e[2]) ?: emptyMap()).keys.filter { it.startsWith("--") }
                }
            }
            return out
        }

        /** Values separated by whitespace outside parentheses (`var(--a, 1px) auto` → two). */
        internal fun topLevelValues(text: String): List<String> {
            val parts = ArrayList<String>()
            val cur = StringBuilder()
            var depth = 0
            for (ch in text) {
                if (ch == '(') depth += 1 else if (ch == ')') depth -= 1
                if (ch == ' ' && depth == 0) {
                    if (cur.isNotEmpty()) parts.add(cur.toString())
                    cur.setLength(0)
                } else {
                    cur.append(ch)
                }
            }
            if (cur.isNotEmpty()) parts.add(cur.toString())
            return parts
        }

        private val sidePicks = listOf(listOf(0, 0, 0, 0), listOf(0, 1, 0, 1), listOf(0, 1, 2, 1), listOf(0, 1, 2, 3))

        /** A stylesheet href as styles.json's `sheets` name it: its path below `/_next/` (no origin, prefix or query). */
        fun sheetKey(href: String): String {
            val cut = href.indexOfFirst { it == '?' || it == '#' }
            val path = if (cut >= 0) href.substring(0, cut) else href
            val at = path.indexOf("/_next/")
            return if (at >= 0) path.substring(at + "/_next/".length) else path
        }

        /** The run-time sheets the app's islands set last, for a table loaded later in the same run (dev: a CSS edit swaps
         *  the table; the scripts that inserted them do not run again). iOS: NNStyleTable.lastRuntimeSheets. */
        @Volatile var lastRuntimeSheets: String? = null

        /** The index of the last run in `groups` (their first orders, ascending) starting at or before `order`. */
        fun group(order: Long, groups: List<Long>): Int {
            var lo = 0; var hi = groups.size
            while (lo < hi) { val mid = (lo + hi) / 2; if (groups[mid] <= order) lo = mid + 1 else hi = mid }
            return maxOf(0, lo - 1)
        }

        private fun decodeEntries(any: Any?, groups: List<Long>): Map<String, List<NNStyleEntry>> {
            val dict = NNJSON.asMapOf(any) { NNJSON.asListList(it) } ?: return emptyMap()
            val conditions = HashMap<String, NNCondition>()
            return dict.mapValues { (_, list) ->
                list.mapNotNull { raw ->
                    if (raw.size !in 3..5) return@mapNotNull null
                    val order = NNJSON.asInt(raw[0]) ?: return@mapNotNull null
                    val cond = raw[1] as? String ?: return@mapNotNull null
                    val props = NNJSON.asObject(raw[2]) ?: return@mapNotNull null
                    val condition = conditions.getOrPut(cond) { NNCondition(cond) }
                    val d = decodeDecls(props)
                    val selector = if (raw.size >= 4) NNJSON.asObject(raw[3])?.let { NNSelector(it) } else null
                    var dependency = condition.dependency.union(selector?.dependency ?: NNStyleDependency.none)
                    if (d.decls.any { NNEnvLength.usesContainerUnits(it.value) }) dependency = dependency.union(NNStyleDependency.container)
                    NNStyleEntry(order, condition, d.decls, d.vars, d.native, selector, dependency,
                        if (raw.size == 5) NNJSON.asInt(raw[4])?.toInt() ?: -1 else -1,
                        if (groups.isEmpty()) 0 else group(order, groups))
                }
            }
        }

        /** The custom properties `var()`s in `text` name. */
        internal fun varNames(text: String): Set<String> {
            val out = HashSet<String>()
            var i = text.indexOf("var(")
            while (i >= 0) {
                var j = i + 4
                while (j < text.length && text[j] == ' ') j++
                val start = j
                while (j < text.length && text[j] != ',' && text[j] != ')' && text[j] != ' ') j++
                val name = text.substring(start, j)
                if (name.startsWith("--")) out.add(name)
                i = text.indexOf("var(", i + 4)
            }
            return out
        }
        private fun varNames(props: Map<String, Any?>): Set<String> {
            val out = HashSet<String>()
            for (v in props.values) {
                val s = v as? String ?: NNJSON.asObject(v)?.get("\$css") as? String ?: continue
                out.addAll(varNames(s))
            }
            return out
        }
        /** A number as CSS writes it: no trailing zeros (`0.5`, `16`). */
        /** An sRGB colour as Chrome serializes a computed one: `rgb(r, g, b)` / `rgba(r, g, b, a)` (a registered
         *  `<color>`, getComputedStyle's colours: NNFormsBridge.computedStyle; iOS NNStyleTable.rgbText). */
        internal fun rgbText(c: NNColor): String {
            fun ch(x: Double) = Math.round(x * 255).toString() // as Swift's rounded(): half away from zero (x >= 0)
            if (c.a >= 1) return "rgb(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)})"
            // alpha as Chrome writes it: 2 decimals when they give the same 8-bit value, else 3
            val byte = Math.round(c.a * 255).toDouble(); val two = Math.round(c.a * 100) / 100.0
            return "rgba(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)}, ${shortNumber(if (Math.round(two * 255).toDouble() == byte) two else Math.round(c.a * 1000) / 1000.0)})"
        }
        internal fun shortNumber(n: Double): String =
            if (n == Math.rint(n) && Math.abs(n) < 1e15) n.toLong().toString() else String.format(java.util.Locale.ROOT, "%.6f", n).trimEnd('0').trimEnd('.')

        /** Unknown keys are dropped; custom properties (`--x`) are kept as vars for composed values, `--native-*` apart. */
        internal fun decodeDecls(props: Map<String, Any?>): Decls {
            val decls = ArrayList<NNDecl>()
            // Within one entry a shorthand must not override a longhand of the same rule, so expand shorthands first.
            val keys = props.keys.sortedWith(compareByDescending<String> { NNProp.byName[it]?.size ?: 0 }.thenBy { it }) // then by name, as on iOS
            for (key in keys) {
                val targets = NNProp.byName[key] ?: continue
                if (!props.containsKey(key)) continue
                val value = NNStyleValue.decode(props[key], targets[0]) ?: continue
                val start = decls.size
                decodeKey(key, targets, value, decls)
                if (key in NNProp.flipKeys) for (i in start until decls.size) decls[i] = decls[i].copy(flips = true)
            }
            val custom = props.mapNotNull { (k, v) -> if (k.startsWith("--") && v is String) NNVar(k, v) else null }
            return Decls(decls, custom.filter { !NNNativeStyle.isNative(it.name) }, custom.filter { NNNativeStyle.isNative(it.name) })
        }

        private fun decodeKey(key: String, targets: List<NNProp>, value: NNStyleValue, decls: ArrayList<NNDecl>) {
            // a shorthand left to the runtime (`background: var(--button-bg)`): every longhand it sets holds it, expanded
            // after substitution (NNStyleResolver, NNCSSText.shorthand)
            if (value is NNStyleValue.Template && NNCSSText.shorthandTargets.containsKey(key)) {
                for (p in targets) decls.add(NNDecl(p, NNStyleValue.Template(NNCSSText.shorthandTemplate(key, value.text))))
                return
            }
            // a runtime template of a box shorthand (`margin: var(--inset) auto`): each side gets its own value
            val most = NNProp.boxShorthands[key]
            if (value is NNStyleValue.Template && most != null) {
                val parts = topLevelValues(value.text)
                if (parts.size > 1 && parts.size <= most) {
                    for ((i, p) in targets.withIndex()) {
                        val pick = if (most == 2) minOf(i, parts.size - 1) else sidePicks[parts.size - 1][i]
                        decls.add(NNDecl(p, NNStyleValue.Template(parts[pick])))
                    }
                    return
                }
            }
            for (p in targets) decls.add(NNDecl(p, value))
        }

        private fun decodeFonts(any: Any?): Map<String, List<NNFontFace>> {
            val dict = NNJSON.asMapOf(any) { NNJSON.asObject(it) } ?: return emptyMap()
            val out = LinkedHashMap<String, List<NNFontFace>>()
            for ((name, family) in dict) {
                val faces = (NNJSON.asObjectList(family["faces"]) ?: emptyList()).mapNotNull { face ->
                    val w = NNJSON.asDoubleList(face["weight"]) ?: listOf(400.0, 400.0)
                    val files = (NNJSON.asObjectList(face["files"]) ?: emptyList()).mapNotNull { it["url"] as? String }
                    val lo = w.firstOrNull()
                    val hi = w.lastOrNull()
                    if (files.isEmpty() || lo == null || hi == null) null
                    else NNFontFace(lo..maxOf(lo, hi), face["style"] as? String == "italic", files, (face["sizeAdjust"] as? Number)?.toDouble() ?: 1.0,
                        NNJSON.asDoubleList(face["stretch"])?.takeIf { it.isNotEmpty() }?.let { it.first()..maxOf(it.first(), it.last()) } ?: 100.0..100.0,
                        autoWeight = face["weight"] == null, autoStretch = face["stretch"] == null, variations = face["variations"] as? String,
                        ascentOverride = (face["ascentOverride"] as? Number)?.toDouble(), descentOverride = (face["descentOverride"] as? Number)?.toDouble(),
                        lineGapOverride = (face["lineGapOverride"] as? Number)?.toDouble(), features = face["features"] as? String)
                }
                if (faces.isNotEmpty()) out[name] = faces
            }
            return out
        }
    }
}

/** Index selector tests by data attribute or class token. Intersect with each element's
 * sheet-scoped rules at mutation time. Nonlocal tests keep the general invalidator. */
internal class NNAttributeIndex {
    val broad = HashSet<String>()
    val own = HashMap<String, MutableSet<NNStyleEntry>>()
    val below = HashMap<String, MutableSet<NNStyleEntry>>()

    // From a changed test back to its selector's subject. Ordinary relations lead
    // forward, :has() reverses direction, and a filtered rank reads all peers.
    enum class Step { CHILDREN, DESCENDANTS, NEXT, FOLLOWING, PARENT, ANCESTORS, PREVIOUS, PRECEDING, PEERS }
    val related = HashMap<String, Routes>()
    val stateRoutes = HashMap<NNElementState, Routes>()

    fun add(entry: NNStyleEntry) {
        val selector = entry.selector ?: return
        fun visit(c: NNSelector.Compound, path: List<Step>, local: Boolean, nested: Boolean) {
            fun route(key: String) {
                related.getOrPut(key) { HashMap() }.getOrPut(path) { HashSet() }.add(entry)
            }
            fun record(key: String) {
                if (path.isNotEmpty() && (!local || nested || key == "className")) route(key)
                if (!local) broad.add(key)
                else (if (path.isNotEmpty()) below else own).getOrPut(key) { HashSet() }.add(entry)
            }
            for (a in c.attributes) record(if (a.name == "class") "className" else a.name)
            for (name in c.classes) record(".$name")
            val states = c.states.union(c.notStates)
            if (!states.isEmpty && path.isNotEmpty()) {
                // Simple state relations already have a class/tag-filtered reach.
                if (nested) stateRoutes.getOrPut(states) { HashMap() }.getOrPut(path) { HashSet() }.add(entry)
                for (key in NNSelector.STATE_PROPS) route(key)
            }
            for ((comb, r) in c.relations) {
                val step = when (comb) { "+" -> Step.NEXT; "~" -> Step.FOLLOWING; ">" -> Step.CHILDREN; else -> Step.DESCENDANTS }
                visit(r, listOf(step) + path, local && (comb == " " || comb == ">"), nested)
            }
            for (n in c.negations) visit(n, path, local, true)
            for ((comb, _, r) in c.has) {
                val step = when (comb) { "+" -> Step.PREVIOUS; "~" -> Step.PRECEDING; ">" -> Step.PARENT; else -> Step.ANCESTORS }
                visit(r, listOf(step) + path, false, true)
            }
            for (o in c.nthOf) for (x in o.of) visit(x, listOf(Step.PEERS) + path, false, true)
        }
        visit(selector.subject, emptyList(), true, false)
    }
}

internal typealias Routes = MutableMap<List<NNAttributeIndex.Step>, MutableSet<NNStyleEntry>>

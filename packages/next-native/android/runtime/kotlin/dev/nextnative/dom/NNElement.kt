// The native DOM node, the port of ios/Runtime/DOM/NNElement.swift and NNElement+Style.swift: an element (`div`, `a`,
// `img`, `nn-island`…) or a text node (`#text`). Mutations go through NNDocument so that ids, dirty flags and the box
// tree stay consistent. Owned by nn-core: main never touches elements.

package dev.nextnative.dom

import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainers
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNRuleSet
import dev.nextnative.style.NNSiblingPosition
import dev.nextnative.style.NNStyleNode

/** A client component rendered natively until its JS mounts (phase B): Flight reference + props. */
class NNIslandRef(val client: NNClientRef, val props: Map<String, NNValue>, val children: List<dev.nextnative.model.NNNode> = emptyList()) {
    /** How many of the placeholder's elements each React child of its server children built, and its key, when two or
     *  more built something (NNTreeRenderer; NNIslandScreen gives each a slot of its own). */
    var childGroups: List<Pair<Int, String>>? = null
}

class NNElement internal constructor(
    /** JS-owned ids are positive, native-owned (Flight-rendered) ids negative. */
    val id: Int,
    val tag: String,
    props: Map<String, NNValue>,
    text: String?,
) : NNStyleNode {
    internal var overlaySuppressed = false
    var props: Map<String, NNValue> = props
        internal set
    /** Content of a text node. */
    var text: String? = text
        internal set
    val children = ArrayList<NNElement>()
    var parent: NNElement? = null
        internal set

    /** A server-rendered element's props as the server last rendered them, kept once anything else changed them (the
     *  user opened a <details>, a script set a class): a re-render patches what the server changed only (NNTreePatch). */
    var renderedProps: Map<String, NNValue>? = null
        internal set
    /** The payload's React key (`<li key={id}>`), or a pending boundary's fallback mark (NNTreePatch.FALLBACK_KEY): a
     *  re-render's patch pairs children by it, as React reconciles keyed children; NNForms.carry does not cross it. */
    var key: String? = null
        internal set
    /** Set by the renderer for `nn-island` placeholders. */
    var island: NNIslandRef? = null
        internal set
    /** A server Suspense boundary kept around islands (`nn-suspense`: NNSuspense). */
    internal var suspense: NNSuspense? = null
    /** `a` produced by next/link: navigates inside the app. */
    var isClientLink = false
        internal set
    /** Hidden by op 8 (Suspense fallback / Activity); behaves like `display: none`. */
    var isHidden = false
        internal set
    var state: NNElementState = NNElementState.none
        internal set

    var style: NNComputedStyle? = null
        internal set
    internal var rules: NNRuleSet? = null
    /** The route-scoped sheet set [rules] was matched against (NNSheetSet.stamp): another one is matched again when the
     *  style pass reaches the element (NNDocument.loadSheets / showSheets; iOS's twin). */
    internal var rulesStamp = 0
    /** The style it inherited from (`parent` of its last restyle): a restyle its parent's change forces keeps its style
     *  when that parent's is this one again (a parked tree shown again under the <html> it was styled under). */
    internal var styledParent: NNComputedStyle? = null
    /** The inherited custom properties its last restyle read (NNVarChain.reads; null: not known, or all of them): a
     *  parent whose change is only other variables leaves its style as it is (NNDocument.keepsStyleOverVars). */
    internal var varReads: Set<String>? = null
    /** The environment its subtree was styled in when NNDocument.detachElement parked it (a route segment kept for going
     *  back): an environment change meanwhile skips it, and NNDocument.reattach restyles it only if the environment
     *  differs then. iOS: parkedEnv. */
    internal var parkedEnv: dev.nextnative.style.NNStyleEnv? = null
    /** Modals in show order, owned by the parked subtree so discarding it also drops their backdrops. */
    internal var parkedDialogs: MutableList<NNTopLayer.Entry>? = null
    /** The style table's `descendantClasses` among the element's ancestors when [rules] was looked up, and those its
     *  children have among theirs (its own added): set by the style pass (NNDocument.resolveStyles). */
    internal var ancestorClasses: List<String> = emptyList()
    internal var childAncestorClasses: List<String> = emptyList()
    internal var inlineDecls: List<NNDecl> = emptyList()
    /** An SVG element's presentation attributes (NNInlineStyle.presentation), below every rule. */
    internal var presentationDecls: List<NNDecl> = emptyList()
    /** `dir=auto` (or a <bdi> without `dir`): the element's direction comes from its text (text/NNBidi.autoDirection). */
    internal var autoDirection = false
    /** `--native-*` custom properties of the inline style. */
    internal var inlineNative: Map<String, String> = emptyMap()
    /** The other custom properties of the inline style (Base UI's vars), read by the element's runtime templates and
     *  inherited by its children (NNStyleResolver). */
    internal var inlineVars: Map<String, String> = emptyMap()
    /** The inline style uses `var()` of `:root` custom properties: it is parsed again when the color scheme changes. */
    internal var inlineUsesVars = false
    // Bubble through transparent wrappers and inline nodes too. A box can be absent or shared.
    internal var styleDirty = true
        set(value) {
            field = value
            if (value && !isText) parent?.requestStyleWalk()
        }
    internal var needsStyleWalk = false
    internal fun requestStyleWalk() {
        var node: NNElement? = this
        while (node != null && !node.needsStyleWalk) {
            node.needsStyleWalk = true
            node = node.parent
        }
    }
    /** Record even a missing attr(value). Keep this conservative across style changes, like hasStructuralChildren. */
    internal var declarationReadsValue = false
        private set
    internal fun declarationAttribute(name: String, forContent: Boolean = false): String? {
        if (name == "value") declarationReadsValue = true
        return if (forContent) styleAttribute(name) else props[name]?.string
    }
    /** CSS Transitions 2 §3.3: the element's starting style (its style with its `@starting-style` declarations), set by
     *  the style pass that first renders it (new, or shown again after `display: none`) for its box's next transaction:
     *  the before-change style its transitions run from (NNDocument.animate). Null otherwise. */
    internal var startingStyle: NNComputedStyle? = null
    /** When the element's first CSS animations start (System.nanoTime) instead of the frame that first shows them: an
     *  island's first commit over the launch's kept render continues that render's clock (js/NNLaunchSnapshot). -1: none;
     *  read once (NNDocument.animate). */
    internal var animationStart = -1L
    /** `display` transitioning to `none` (`transition-behavior: allow-discrete`, CSS Transitions 2 §2.5 and Display 4
     *  §2.7): the element keeps the value it had until the transition ends (System.nanoTime), so its exit shows. */
    internal var displayHold: dev.nextnative.style.NNStyleValue? = null
    internal var displayHoldUntil = 0L
    /** An `nn-web`'s page's answers to the style table's island queries (NNStyleNode.styleIslandQueries), once it answered. */
    internal var islandQueries: Map<String, Int>? = null
    /** The layout box when the element generates one. */
    internal var box: NNBox? = null
    /** Whether its layout parent lays out its children in its place (an inline wrapper of blocks that paints nothing:
     *  NNDocument.layoutChildren), and the document's `spliceGeneration` it was decided in. */
    internal var splicedGeneration = -1
    internal var spliced = false
    /** A split inline (an inline wrapper of blocks that paints a box of its own: NNDocument.splitPieces) and its parts. */
    internal var split: dev.nextnative.text.NNSplitInline? = null
    /** A form element's custom validity error message (`setCustomValidity()` in an island, forms.js): non-empty is
     *  HTML's customError (forms/NNForms.validationMessage). */
    internal var customValidity: String? = null
    /** Form elements: the control's live state (NNDocument.control). */
    var control: dev.nextnative.forms.NNControl? = null
        internal set
    /** `nn-web` (a web island, SPEC §12): its page's state on nn-core (web/NNWebIsland), created with the element. */
    var web: dev.nextnative.web.NNWebIsland? = null
    /** `nn-override` (SPEC §4.9): the app's native view replacing a client component (render/NNOverride). */
    var override: dev.nextnative.render.NNOverride? = null
    /** An island `<img>`'s current request: its load / error, `complete`, natural size (dom/NNImageEvents). */
    var imageRequest: NNImageRequest? = null
        internal set
    /** An `<img>` whose file failed to load (no response, data that is no picture): that source (NNDocument.imageFallback). */
    var failedImage: String? = null
    /** An `<img>` or `<video>` styled `aspect-ratio: auto <ratio>`: restyled when its natural ratio arrives (dom/NNAutoRatio). */
    var autoRatio = false
    /** `--native-look: platform` draws it as the platform's control (style/NNNativeLook; render/NNPlatformLook). */
    var platformLook: dev.nextnative.style.NNNativeLook.Control? = null
    /** An element styled `aspect-ratio: auto <ratio>`: the cascade's computed style, which its children inherit and its
     *  transitions compare, and how layout resolves it (`style` is the resolved one layout reads: dom/NNAutoRatio). */
    internal var autoRatioCascade: Pair<NNComputedStyle, NNAutoRatio.Layout>? = null
    /** The computed style children inherit and transitions compare (CSS Cascade 5 §4.4). */
    val cascadeStyle: NNComputedStyle? get() = autoRatioCascade?.first ?: style
    /** An SVG shape's `stroke-dashoffset` animation its svg's drawing plays itself (NNSVGDashTrack, set by NNLayoutAnimations). */
    @Volatile var svgDashTrack: NNSVGDashTrack? = null
    /** A `<video>`/`<audio>`'s player state (render/NNMedia): its box is an image box. */
    var media: dev.nextnative.render.NNMedia? = null
        internal set
    /** An `nn-web` whose page renders nothing in flow (a closed dialog): the component puts no element in the web page,
     *  so structural selectors do not see it (`space-y-*`'s :last-child) and it takes no box in its parent's layout. */
    @Volatile internal var isAbsentWebIsland = false
    /** Some style child matched rules that depend on its siblings: inserts and removes must restyle the children. */
    internal var hasStructuralChildren = false
    /** Some element below matched rules reading this element's position among its siblings (`li:last-child .x`:
     *  NNSelector.positionAncestors); `hasPositionChildren` on its style parent. Never cleared, as above. */
    internal var positionDependents = false
    internal var hasPositionChildren = false
    /** Query containers (container queries, NNDocument.updateQueryContainers): the content box (CSS px) their descendants
     *  were styled with, and whether any descendant's styles depend on it (set while styles resolve, never cleared). */
    internal var containerSize: FloatArray? = null
    internal var hasContainerDependents = false
    /** Declarations and custom properties native code sets after the inline style (an overlay Positioner's anchored
     *  placement: NNOverlays). */
    internal var nativeDecls: List<NNDecl> = emptyList()
    internal var nativeVars: Map<String, String> = emptyMap()
    /** A closing overlay part: its finite animations keep their last frame until it goes (NNOverlays, NNAnimations). */
    internal var holdsAnimationEnd = false
    /** Set when the element's children are a virtualized list (NNVirtualList). */
    var virtual: NNVirtualList? = null
        internal set
    /** Children count when the element was last checked for being a list (NNDocument.checkVirtual). */
    internal var listCheckedCount = 0
    /** The query containers this element's children see, kept only when there are any (virtual list rows read it). */
    internal var childContainers: NNContainers? = null
    /** Generated content (dom/NNGeneratedContent): the element's `::before` / `::after` boxes, laid out as its first and
     *  last child (as Blink does) but never part of `children` (scripts, the op stream and text content do not see them). */
    internal var pseudoBefore: NNElement? = null
    internal var pseudoAfter: NNElement? = null
    /** List items (dom/NNListMarker): the `::marker` style (resolved while the item shows a marker) and the ordinal
     *  (`<ol start reversed>`, `<li value>`; null: 1). */
    internal var markerStyle: NNComputedStyle? = null
    internal var listOrdinal: Int? = null
    /** The item's counters when its `::marker` `content` reads counters, a ::before/::after's own when its content does (NNDocument.updateCounters). */
    internal var markerCounters: List<dev.nextnative.style.NNCounter>? = null
    /** A `<details>` without a summary child: the UA's summary (NNDocument.syncDefaultSummary). */
    internal var defaultSummary: NNElement? = null
    /** A `<details>` whose rules style its `::details-content`: the box its body is laid out in (NNDocument.syncDetailsContent). */
    internal var detailsContent: NNElement? = null
    /** An inside image marker's anonymous `<img>` (NNDocument.addMarker). */
    internal var markerImage: NNElement? = null
    /** The quote depth before a ::before/::after's content, or of a `<q>`'s marks (NNDocument.updateQuotes; null: not counted). */
    internal var quoteDepth: Int? = null
    /** The `::first-letter` style of a block container whose rules style it (NNDocument.firstLetterStyle). */
    internal var firstLetterStyle: NNComputedStyle? = null
    /** Its `::first-letter` style resolved against another parent: the element whose text holds the letter (a `<span>`
     *  starting the block, a ::before), as Blink resolves it (NNInlineContent.firstLetterRestyle). */
    internal var firstLetterRestyle: ((NNComputedStyle) -> NNComputedStyle)? = null
    /** A floated ::first-letter (NNDocument.placeFloatedLetter): on the block that styles it, the element whose flow holds
     *  the float; on that element, the float (`::first-letter`, the letter as its text) and the text node it comes before;
     *  on the text node, how many UTF-16 units of its text the float took. */
    internal var floatedLetterHost: java.lang.ref.WeakReference<NNElement>? = null
    internal var floatedLetter: Pair<NNElement, NNElement>? = null
    internal var letterSkip = 0
    /** The `::first-line` style of a block container whose rules style it (NNDocument.firstLineStyle). */
    internal var firstLineStyle: NNComputedStyle? = null

    val isText: Boolean get() = tag == TEXT_TAG
    /** A `::before` / `::after` box of its parent (the originating element). */
    val isPseudo: Boolean get() = tag == "::before" || tag == "::after" || tag == "::backdrop" || tag == "::first-letter"
    /** The children boxes are made of: `children` between the generated ::before and ::after. */
    internal val flowChildren: List<NNElement>
        get() {
            val b = pseudoBefore
            val a = pseudoAfter
            val d = defaultSummary
            val f = floatedLetter
            val dc = detailsContent
            if (tag == DETAILS_CONTENT_TAG) { // the body of its details (dom/NNDetails)
                val details = parent ?: return children
                val s = detailsSummary(details)
                return details.children.filter { !holdsSummary(it, s) }
            }
            if (b == null && a == null && d == null && f == null && dc == null) return children
            val out = ArrayList<NNElement>(children.size + 4)
            if (d != null) out.add(d) // a details' default summary first
            if (b != null) out.add(b)
            if (dc != null) { // the summary, then the body in its ::details-content box (dom/NNDetails)
                val s = detailsSummary(this)
                for (c in children) if (holdsSummary(c, s)) out.add(c)
                out.add(dc)
            } else for (c in children) { if (f != null && c === f.second) out.add(f.first); out.add(c) } // a floated ::first-letter before its text
            if (a != null) out.add(a)
            return out
        }
    val className: String
        get() {
            val own = props["className"]?.string ?: ""
            val extra = if (tag == "html") rootClasses else if (tag == "body") bodyClasses else emptyList()
            if (extra.isEmpty()) return own
            return (listOf(own) + extra).filter { it.isNotEmpty() }.joinToString(" ")
        }
    val href: String? get() = props["href"]?.string

    /** Nearest ancestor (or self) matching `predicate`. */
    fun closest(predicate: (NNElement) -> Boolean): NNElement? {
        var e: NNElement? = this
        while (e != null) { if (predicate(e)) return e; e = e.parent }
        return null
    }

    /** Text content of the subtree (automation and accessibility). */
    val textContent: String get() = if (isText) text ?: "" else children.joinToString("") { it.textContent }

    // MARK: NNStyleNode (selectors see a tree without the native wrappers of client components)

    override val styleTag: String get() = tag

    override fun hasClass(name: String): Boolean = classList.contains(name)

    /** The class attribute's tokens (split on ASCII white space, NNStyleTable.classNames), split once per class string
     *  (iOS: `classList`): selectors, styles and the :has() readers of every insert ask for them (a table's rows: every
     *  cell's ancestors, at each insert). */
    val classList: List<String>
        get() {
            val c = className
            if (c == classListOf) return classListCache
            val out = dev.nextnative.style.NNStyleTable.classNames(c)
            classListOf = c
            classListCache = out
            return out
        }
    private var classListOf: String? = null
    private var classListCache: List<String> = emptyList()

    /** Attribute values native sets for selectors: a top-layer element's `:modal` / `:popover-open` (dom/NNTopLayer). */
    internal var attributeOverrides: HashMap<String, String>? = null // allocated by the first (most elements have none)
    internal fun overrideAttribute(name: String, value: String) { (attributeOverrides ?: HashMap<String, String>().also { attributeOverrides = it })[name] = value }

    override fun styleAttribute(name: String): String? {
        attributeOverrides?.get(name)?.let { return it }
        if (tag == "html") rootAttributes[name]?.let { return it }
        if (bodyAttributes.isNotEmpty() && tag == "body") bodyAttributes[name]?.let { return it }
        // data-* and aria-* keep booleans as strings, other boolean attributes are present or absent
        val stringsBooleans = name.startsWith("data-") || name.startsWith("aria-")
        return when (val v = props[name] ?: if (stringsBooleans) null else reactProps[name]?.let { props[it] }) {
            is NNValue.Str -> v.value
            is NNValue.Number -> {
                val n = v.value
                if (n == Math.rint(n) && Math.abs(n) < 1e15) n.toLong().toString() else n.toString()
            }
            is NNValue.Bool -> if (stringsBooleans) v.value.toString() else if (v.value) "" else null
            // React writes a style attribute when the style object has a value (`div[style]`); its text is not kept
            is NNValue.Obj -> if (name == "style" && v.members.values.any { it != NNValue.Null && it != NNValue.Undefined }) "" else null
            else -> null
        }
    }

    override val styleState: NNElementState
        get() {
            var s = state
            // a control inside a <fieldset disabled> is disabled too (HTML "actually disabled": NNForms.isDisabled)
            val disabled = props["disabled"]?.bool == true || (FIELDSET_TAGS.contains(tag) && dev.nextnative.forms.NNForms.isDisabled(this))
            if (disabled) s = s.union(NNElementState.disabled)
            if (props["checked"]?.bool == true) s = s.union(NNElementState.checked)
            // the form states the props decide (Selectors 4 §14; the value-driven ones are in `state`: forms/NNFormStates)
            when (tag) {
                "input", "textarea" -> {
                    if (!disabled) s = s.union(NNElementState.enabled)
                    if (!isReadWrite(disabled)) s = s.union(NNElementState.readOnly)
                }
                "button", "select", "option", "optgroup", "fieldset" -> {
                    if (!disabled) s = s.union(NNElementState.enabled)
                    s = s.union(NNElementState.readOnly)
                }
                "progress" -> {
                    if (props["value"] == null) s = s.union(NNElementState.indeterminate)
                    s = s.union(NNElementState.readOnly)
                }
                else -> s = s.union(NNElementState.readOnly) // only editable text fields are `:read-write` (contenteditable is not edited natively)
            }
            return s
        }

    /** `:read-write`: a textarea, or an input whose type takes `readonly` (HTML §4.10.5.3: text-like, number, date and
     *  time types), neither read-only nor disabled (by itself or a disabled fieldset around it: `disabled`). */
    private fun isReadWrite(disabled: Boolean): Boolean {
        if (disabled || props["readOnly"]?.bool == true) return false
        return tag != "input" || !NOT_TEXT_TYPES.contains((props["type"]?.string ?: "").lowercase())
    }

    override val styleParent: NNStyleNode? get() = styleParentElement

    /** A web island's page's answers (NNWebIslandView `queries`): :has() and sibling relations see into its content. */
    override val styleIslandQueries: Map<String, Int>? get() = islandQueries

    /** `:dir()` agrees with the box's direction: dir=auto and <bdi> by their text (NNBidi.autoDirection; none: the parent's). */
    override val styleDirection: String? get() =
        if (autoDirection) dev.nextnative.text.NNBidi.autoDirection(this)
        else when (styleAttribute("dir")?.lowercase()) { "rtl" -> "rtl"; "ltr" -> "ltr"; else -> null }

    internal val styleParentElement: NNElement?
        get() {
            var p = parent
            while (p != null && WRAPPER_TAGS.contains(p.tag)) p = p.parent
            return p
        }

    override val styleChildren: List<NNStyleNode> get() = styleChildElements

    /** `:empty`: no child elements and no text (native wrappers count by their own children). */
    override val styleIsEmpty: Boolean
        get() = children.none { c -> if (c.isText) !c.text.isNullOrEmpty() else if (WRAPPER_TAGS.contains(c.tag)) !c.styleIsEmpty else !c.isAbsentWebIsland }

    /** A virtual list's row counts among all rows of the list, built or not. */
    override val styleSiblingPosition: NNSiblingPosition? get() = listParent?.virtual?.position(this)

    /** An nn-island or nn-slot around several rows (a client component's `.map` or fragment, server children passed to
     *  one): a list sees through it, as the web has no such element. One around a single element (a client component
     *  per row) is itself a row. */
    internal val isMultiRowWrapper: Boolean get() = WRAPPER_TAGS.contains(tag) && children.count { !it.isText } != 1

    /** A wrapper row's element (a server child in its nn-slot holder and slot, a client component's root): what the
     *  row is, when rows are compared. */
    internal val rowElement: NNElement
        get() {
            var e = this
            while (WRAPPER_TAGS.contains(e.tag)) e = e.children.singleOrNull { !it.isText } ?: break
            return e
        }

    /** The rows a list container lays out: its children, multi-row wrappers replaced by theirs. */
    internal val listRows: List<NNElement>
        get() = if (children.none { it.isMultiRowWrapper }) children else ArrayList<NNElement>().also { collectRows(it) }

    private fun collectRows(out: MutableList<NNElement>) {
        for (c in children) if (c.isMultiRowWrapper) c.collectRows(out) else out.add(c)
    }

    /** The element whose list this one would be a row of: its parent, through multi-row wrappers. */
    internal val listParent: NNElement?
        get() {
            var p = parent
            while (p != null && p.isMultiRowWrapper) p = p.parent
            return p
        }

    internal val styleChildElements: List<NNElement>
        get() {
            val out = ArrayList<NNElement>()
            for (c in children) {
                if (c.isText || c.isAbsentWebIsland) continue
                if (WRAPPER_TAGS.contains(c.tag)) out.addAll(c.styleChildElements) else out.add(c)
            }
            return out
        }

    override fun toString(): String = if (isText) "#text(${text?.take(20)})" else "<$tag class=\"$className\">"

    companion object {
        const val TEXT_TAG = "#text"
        internal val WRAPPER_TAGS = setOf("nn-island", "nn-slot", "nn-override", "nn-segment", "nn-vt", "nn-singleton", "nn-suspense")
        /** The input types `readonly` does not apply to (an unknown type is a text field). */
        /** The elements a disabled fieldset disables (HTML §4.10.18.2). */
        internal val FIELDSET_TAGS = setOf("input", "textarea", "select", "button", "fieldset")
        internal val NOT_TEXT_TYPES = setOf("checkbox", "radio", "file", "hidden", "range", "color", "submit", "reset", "button", "image")

        /** The React props of the HTML attributes whose names differ (`[class~=x]`, `label[for]`, `[tabindex]`). */
        internal val reactProps: Map<String, String> = mapOf(
            "class" to "className", "for" to "htmlFor", "tabindex" to "tabIndex", "readonly" to "readOnly", "maxlength" to "maxLength",
            "minlength" to "minLength", "colspan" to "colSpan", "rowspan" to "rowSpan", "contenteditable" to "contentEditable",
            "autocomplete" to "autoComplete", "autofocus" to "autoFocus", "autoplay" to "autoPlay", "crossorigin" to "crossOrigin",
            "datetime" to "dateTime", "enctype" to "encType", "enterkeyhint" to "enterKeyHint", "formaction" to "formAction",
            "formnovalidate" to "formNoValidate", "hreflang" to "hrefLang", "inputmode" to "inputMode", "novalidate" to "noValidate",
            "playsinline" to "playsInline", "spellcheck" to "spellCheck", "srcset" to "srcSet", "accesskey" to "accessKey",
            "allowfullscreen" to "allowFullScreen", "accept-charset" to "acceptCharset", "http-equiv" to "httpEquiv",
            "popovertarget" to "popoverTarget", "referrerpolicy" to "referrerPolicy", "fetchpriority" to "fetchPriority",
            "itemprop" to "itemProp", "itemscope" to "itemScope", "itemtype" to "itemType",
        )

        /** What a theme shim puts on <html> (next-themes `attribute="class"`: the theme's class, `dark` or `light`; another
         *  attribute: its value), app-wide (NNDocument.setRootTheme): every <html> element carries it. */
        internal var rootClasses: List<String> = emptyList()
        /** The classes islands add to <body> (`document.body.classList`: shadcn's active theme `theme-blue`), app-wide too. */
        internal var bodyClasses: List<String> = emptyList()
        internal var rootAttributes: Map<String, String> = emptyMap()
        /** Custom properties islands set on <html>'s / <body>'s style (`documentElement.style.setProperty("--primary", …)`:
         *  theme presets, colour pickers), app-wide too: the element's inline custom properties (NNDocument.setRootTheme). */
        internal var rootVars: Map<String, String> = emptyMap()
        internal var bodyVars: Map<String, String> = emptyMap()
        /** The declarations a script set on <html>'s style other than custom properties: its `color-scheme`
         *  (`documentElement.style.colorScheme`, next-themes' `enableColorScheme`; NNDocument.setRootTheme "style"), after
         *  the element's own inline style, as the style attribute it rewrites. */
        internal var rootDecls: List<NNDecl> = emptyList()
        /** The attributes islands set on <body> (`document.body.setAttribute`: react-remove-scroll's `data-scroll-locked`). */
        internal var bodyAttributes: Map<String, String> = emptyMap()

        /** Whether <html> has the theme (NNStyleTable.darkRoot): the class, or the attribute with that value. */
        internal fun rootHas(theme: Pair<String, String>): Boolean =
            if (theme.first == "class") rootClasses.contains(theme.second) else rootAttributes[theme.first] == theme.second
    }
}

private val replacements = mapOf(
    "--native-presentation" to "data-native-overlay",
    "--native-virtual-list" to "data-native-virtual-list or config virtualList",
    "--native-refresh" to "<PullToRefresh>",
    "--native-haptic" to "data-native-haptic",
    "--native-tabbar" to "TabBar.Root look",
    "--native-tabbar-minimize" to "TabBar.Root minimize",
    "--native-picker-style" to "data-native-picker-style",
    "--native-segment-transition" to "data-native-back-swipe to choose the gesture separately",
)
private val warned = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

internal fun NNElement.warnLegacyOptions(s: dev.nextnative.style.NNComputedStyle) {
    val log = dev.nextnative.app.NNDevHooks.log ?: return
    fun warn(old: String, replacement: String) {
        if (warned.add(old)) log("warn", "next-native: legacy $old behavior ends next minor. Use $replacement.")
    }
    if ("data-nn-push" in props) warn("data-nn-push", "data-native-push")
    if (props["data-nn-primitive"]?.string == "tab-bar") {
        for (c in classList) if (c.startsWith("native-tabbar") && !c.startsWith("native-tabbar-transition"))
            warn(c, if (c.startsWith("native-tabbar-minimize")) "TabBar.Root minimize" else "TabBar.Root look")
    }
    val menu = (tag == "nn-overlay" || props["\$nnPart"]?.string == "popup") &&
        closest { it.tag == "nn-overlay" }?.props?.get("kind")?.string in listOf("menu", "context-menu", "select")
    if (menu && ((s.native["data-native-control"] ?: s.native["--native-look"]) == "platform" || "native-menu" in classList ||
            (props["data-native-overlay"]?.string ?: s.native["--native-presentation"]) in listOf("menu", "system")) && warned.add("system-menu"))
        log("warn", "next-native: Styled menus and selects ignore this setting, so use Native Select (<select>) for the phone's menu.")
    for (key in s.native.keys) {
        if (menu && key == "--native-presentation") continue
        if (key == "--native-refresh" && "data-nn-refresh" in props) continue
        if (key == "--native-segment-transition" && closest { "data-native-back-swipe" in it.props } != null) continue
        replacements[key]?.let { warn(key, it) }
    }
    if ("--native-look" in s.native && "data-native-control" !in s.native &&
        (tag == "select" || tag == "input" && props["type"]?.string in listOf("date", "datetime-local", "time")))
        warn("--native-look", "data-native-control for widgets")
}

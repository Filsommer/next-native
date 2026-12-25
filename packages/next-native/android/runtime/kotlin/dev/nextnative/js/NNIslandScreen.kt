// The islands of one screen, the port of ios/Runtime/JS/NNIslandScreen.swift: the op stream
// applied to the screen's document, island props with server-children slots (§6.2), and the bookkeeping that lets a
// re-render (a Server Action's revalidated tree, an RSC refetch, hot reload) update islands in place and a JS reload
// put the server children back.
//
// Server children of an island move into a native holder (`nn-slot`, negative id) passed to JS as
// `{"$nnSlot": holderId, "islands": [...nested islands]}` (two or more React children that render something: a holder
// each, an array of slots keyed as the server keyed them); when JS creates `<nn-slot slot={holderId}>`, the holder
// moves inside it. Holders survive JS removing their slot (they are parked), so a later slot or a reload can show them.
// nn-core only.

package dev.nextnative.js

import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.FlightDebugSlots
import dev.nextnative.forms.NNServerReference
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNSlotProps
import dev.nextnative.model.NNValue

class NNIslandScreen(
    /** The screen root's id in JS (`__nnMountIsland(…, screenId)`, `__nn.commit(ops, rootId)`). */
    val id: Int,
    val screen: NNScreen,
    /** False until the launch screen's first frame is on screen: its islands mount after it. */
    var frameShown: Boolean,
) {
    /** A top-level island mounted in JS. */
    class Mounted(
        val handle: Int,
        /** The placeholder id JS renders into; after a re-render it is an alias of the new placeholder. */
        val rootId: Int,
        /** Its component (`componentRef`): what adopts it. */
        val component: String,
        var placeholder: NNElement,
        /** JS-rendered children kept alive between `park()` and `adopt(into:)`. */
        var parkedChildren: List<NNElement> = emptyList(),
        /** What it rendered when parked: its JS children and its server children's holders (wherever JS put them: a
         *  portal into `#modal-root`), and those of the islands nested there, recursively. The islands nested there
         *  are the only ones its adopter's may take over. */
        var parkedRoots: List<NNElement> = emptyList(),
        /** Its own server children's holders when parked: route segments parked from them follow it to its adopter's. */
        var ownHolders: List<NNElement> = emptyList(),
    )

    class Mark(val slots: Int, val containers: Int)

    val document: NNDocument get() = screen.document
    /** Top-level placeholders waiting to mount. */
    var pending: List<NNElement> = emptyList()
    /** Islands whose first render waits under a kept server boundary (their JS ids, islands.js `islandHeld`): those
     *  boundaries show their fallback (dom/NNSuspense). nn-core. */
    val suspended = HashSet<Int>()
    /** Fallbacks a patched re-render took out while islands under their boundary wait (NNIslands.stashFallbacks). nn-core. */
    val stashedFallbacks = ArrayList<Pair<HashSet<Int>, NNElement>>()
    /** Applied ops (the bench compares them with the node:vm reference). */
    var opCount = 0L
        private set

    /** Top-level placeholders of the current render. */
    private var placeholders: List<NNElement> = emptyList()
    private val mounted = ArrayList<Mounted>()
    private val parked = ArrayList<Mounted>()
    /** Every placeholder JS renders into (top-level and nested) and the holders of their server children. */
    private val containers = ArrayList<NNElement>()
    private val slots = ArrayList<Pair<NNElement, NNElement>>() // placeholder, holder
    /** First placeholder id → current placeholder (JS keeps rendering into the id it mounted with). */
    private val aliases = HashMap<Int, NNElement>()
    /** Islands nested in server children (portals in JS, keyed and contained by the id they first mounted with): a
     *  re-render gives them new placeholders, which take over that id and the JS content, so React updates them in place
     *  and their state (an open sheet) survives. */
    private class Nested(val jsId: Int, val component: String, var element: NNElement)
    private val nested = ArrayList<Nested>()
    private val nestedTaken = HashSet<Int>()
    /** Set while the props of a top-level island that will be adopted are built: only then do its nested islands keep
     *  their React state (a fresh parent mounts fresh portals). */
    var reusesNested = false
        set(value) { field = value; if (!value) adoptedRoots = null }
    /** While `reusesNested`: the parked content of the island the one described adopts (`Mounted.parkedRoots`). Its
     *  nested islands take over only the ones nested there: another island of the same module still mounted (a page a
     *  navigation keeps for going back, an earlier opening of the same modal) keeps its own (flight-dev-leftovers: taking
     *  one moved its stale content in beside the island's own, and that island's portal rendered there too). */
    private var adoptedRoots: List<NNElement>? = null
    /** During a mount (`beginMount`): the parked islands' content, whose overrides (their server children's, those passed
     *  to them as props, their nested islands') hand their views to the new ones of the same component (NNOverride.reuse;
     *  iOS: the screen's NNOverridePool, drained after the mount). All of them: an island adopts the parked one of its
     *  module, which need not be the one that had its overrides. */
    private var overridePool: List<NNElement>? = null
    /** What each JS `nn-slot` lent the one element its holder shows (asChild over server children: model/NNSlotProps):
     *  the props, the child, and the child's own values of the keys they changed (given back when the slot lets go). */
    private class Loan(val props: Map<String, NNValue>, val child: NNElement?, val saved: Map<String, NNValue?>)
    private val loans = java.util.IdentityHashMap<NNElement, Loan>()
    /** Detached element that keeps parked holders and JS children alive. */
    private val parking: NNElement by lazy { document.createElement("nn-slot") }
    /** Holders whose JS `nn-slot` was removed (`rescueSlots`): one shown again is a remount (`fill`). */
    private val rescued = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<NNElement, Boolean>())

    val mark: Mark get() = Mark(slots.size, containers.size)
    /** Whether JS has mounted the island of this top-level placeholder (a route sheet waits for it: dom/NNSheets). */
    fun isMounted(placeholder: NNElement): Boolean = mounted.any { it.placeholder === placeholder }

    /** Set while an island's server children are described: the keys around the islands nested there, of the islands between
     *  them and the top-level one (empty directly in the top-level one's children), before their own `componentRef`. */
    private var enclosingKeys: String? = null

    /** The first parked island of `placeholder`'s component, or -1 (the ref is built once, not per parked island: a reordered list). */
    private fun parkedIndex(placeholder: NNElement): Int {
        if (parked.isEmpty()) return -1
        val component = componentRef(placeholder)
        return parked.indexOfFirst { it.component == component }
    }

    /** Whether `adopt(into:)` will find a parked island for `placeholder`. */
    fun willAdopt(placeholder: NNElement): Boolean = parkedIndex(placeholder) >= 0

    // MARK: renders

    /** A new tree was mounted: `islands` are its top-level placeholders. */
    fun beginRender(islands: List<NNElement>) {
        placeholders = islands
        pending = islands
        // (a parked route segment's islands stay described: NNNavigator.pushSegment keeps them mounted for going back)
        containers.retainAll { inParkedSegment(it) }
        slots.retainAll { inParkedSegment(it.first) }
        nestedTaken.clear()
        nested.removeAll { document.element(it.element.id) !== it.element }
        nestedProps.keys.retainAll { el -> document.element(el.id) === el }
        rehomePortals()
        giveBackFreed()
    }

    /** Loans of slots no longer in the document are given back. */
    private fun giveBackFreed() {
        val it = loans.entries.iterator()
        while (it.hasNext()) { val (slot, loan) = it.next(); if (document.element(slot.id) !== slot) { giveBack(loan); it.remove() } }
    }

    /** A patched render added top-level placeholders to the current tree: they mount like the render's own. */
    fun addPlaceholders(islands: List<NNElement>) {
        // Data-only patches queue existing placeholders again, including while a mount is held.
        val known = placeholders.toHashSet()
        val queued = pending.toHashSet()
        placeholders = placeholders + islands.filterNot { it in known }
        pending = pending + islands.filterNot { it in queued }
    }

    /** A patched render replaces this one placeholder (its props changed): the island's JS content is parked for the new
     *  placeholder to adopt (`park()` for one island); one not mounted yet just leaves the pending list. */
    fun parkOne(placeholder: NNElement) {
        pending = pending.filter { it !== placeholder }
        placeholders = placeholders.filter { it !== placeholder }
        val i = mounted.indexOfFirst { it.placeholder === placeholder }
        if (i < 0) return
        val m = mounted.removeAt(i)
        m.parkedChildren = placeholder.children.filter { it.id > 0 }
        for (c in m.parkedChildren) document.append(c, parking)
        parked.add(m)
        containers.remove(placeholder)
        // its server children's holders: where JS put them, maybe outside its placeholder (a portal into `#modal-root`)
        m.ownHolders = slots.filter { it.first === placeholder }.map { it.second }
        val roots = withNestedHolders(m.parkedChildren + m.ownHolders)
        m.parkedRoots = roots
        slots.removeAll { it.first === placeholder }
        // the islands nested in its server children (an open sheet in one, a modal's) may be taken again by the new
        // placeholder's (`nestedId`), as beginRender frees them all for a full render; those of the islands that stay
        // remain taken
        val inside = nested.filter { n -> roots.any { root -> n.element.closest { it === root } != null } }
        for (n in inside) nestedTaken.remove(n.jsId)
    }

    /** `roots` and, recursively, the holders of the server children of the islands nested within them, wherever JS
     *  put them (a nested Dialog's content portalled to the body, with a stateful island in it). */
    private fun withNestedHolders(roots: List<NNElement>): List<NNElement> {
        val out = ArrayList(roots)
        val rest = ArrayList(slots)
        while (true) {
            val i = rest.indexOfFirst { s -> out.any { r -> s.first.closest { it === r } != null } }
            if (i < 0) return out
            out.add(rest.removeAt(i).second)
        }
    }

    /** Before the tree is replaced: keeps the JS-rendered children of each island alive for `adopt(into:)`, and the
     *  portal content in its page elements for `rehomePortals`. */
    fun park() {
        pending = emptyList()
        val kept = mounted.filter { inParkedSegment(it.placeholder) } // (a parked route segment's: they stay mounted)
        for (m in mounted) {
            if (inParkedSegment(m.placeholder)) continue
            m.parkedChildren = m.placeholder.children.filter { it.id > 0 }
            m.ownHolders = slots.filter { it.first === m.placeholder }.map { it.second }
            m.parkedRoots = withNestedHolders(m.parkedChildren + m.ownHolders)
            for (c in m.parkedChildren) document.append(c, parking)
            parked.add(m)
        }
        mounted.clear()
        mounted.addAll(kept)
        parkPortals()
    }

    /** Out of sight (NNIslands.parkScreen): the depth its islands' effects are parked from. */
    var parkedDepth: Int? = null

    // MARK: route segments (NNNavigator.pushSegment, SPEC §10.4: one document per stack)

    /** Route segments a navigation took out of the document and keeps for going back (NNScreen.parkedSegments): their
     *  islands stay mounted in JS, on the route they had (`__nnFreezeRoute`), and no re-render of the tree parks,
     *  adopts or re-describes them. iOS: NNIslandScreen.parking / unparking. */
    private val parkedSegments = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<NNElement, Boolean>())

    fun inParkedSegment(el: NNElement): Boolean = parkedSegments.isNotEmpty() && el.closest { parkedSegments.contains(it) } != null

    /** `root` leaves the document for going back: its islands not mounted yet never mount meanwhile. */
    fun parkSegment(root: NNElement) {
        parkedSegments.add(root)
        pending = pending.filter { p -> p.closest { it === root } == null }
        root.parent?.closest { el -> slots.any { it.second === el } }?.let { holder ->
            parkedInHolders.removeAll { it.second === root }
            parkedInHolders.add(holder to root)
        }
    }

    /** The island to describe again for a segment that left (or came back to) `holderChild`'s place in island server
     *  children, or null outside them. */
    fun ownerOfParked(root: NNElement): NNElement? =
        parkedInHolders.firstOrNull { it.second === root }?.first?.let { h -> slots.lastOrNull { it.second === h }?.first }?.let(::owningIsland)

    /** `root` is in the document again: its top-level islands JS never mounted mount now (returned). */
    fun unparkSegment(root: NNElement): List<NNElement> {
        parkedSegments.remove(root)
        parkedInHolders.removeAll { it.second === root }
        return islands(root).filter { isTopLevel(it) && mounted.none { m -> m.placeholder === it } }
    }

    /** `root` is freed (a segment a navigation replaced or left by going back): the handles of its mounted top-level
     *  islands, which JS unmounts; its bookkeeping goes. iOS: unmount(under:). */
    fun unmountSegment(root: NNElement): List<Int> {
        parkedSegments.remove(root)
        parkedInHolders.removeAll { it.second === root }
        val inside = { el: NNElement -> el.closest { it === root } != null }
        val handles = mounted.filter { inside(it.placeholder) }.map { it.handle }
        mounted.removeAll { inside(it.placeholder) }
        pending = pending.filter { !inside(it) }
        placeholders = placeholders.filter { !inside(it) }
        containers.removeAll { inside(it) }
        slots.removeAll { inside(it.first) }
        return handles
    }

    /** `__nnFreezeRoute`'s keys of the outermost islands under `root`: a top-level island's handle, a nested one's
     *  `"n<id>"` (iOS frozenKeys). */
    fun frozenKeys(root: NNElement): List<Any> = islands(root).mapNotNull { el ->
        mounted.firstOrNull { it.placeholder === el }?.handle ?: nested.firstOrNull { it.element === el }?.let { "n${it.jsId}" }
            ?: (nestedProps[el]?.get("at") as? Double)?.let { "n${it.toInt()}" }
    }

    /** Before a re-render (a full one: `park`; a patch: NNScreen.renderPatch): the JS content of the page elements portals
     *  render into (`#modal-root`, op 10) waits in the parking element, so a patch compares their server children only and a
     *  full render does not free it. */
    fun parkPortals() {
        // (`target`: `:body` / `:root` too, the document's own <body> / <html>: `createPortal(banner, document.body)` from a
        // layout's island, Vela EAP's cookie banner, was not parked, and a patch or re-render dropped it for good: React
        // never puts portal content back. vela-eap-rerun)
        for (htmlId in targets.values.toSet()) {
            val el = target(htmlId) ?: continue
            if (inParkedSegment(el)) continue // (a parked route segment's portal content stays with it)
            val content = el.children.filter { it.id > 0 }
            for (c in content) document.append(c, parking)
            if (content.isNotEmpty()) portalsParked.add(htmlId to content)
        }
    }

    /** Parked portal content goes into the element with its id in the new tree: React keeps rendering into it, as on the
     *  web, where a refresh re-renders the layout's `#modal-root` in place. Content whose element the new tree has not
     *  stays parked (a page without it: on the web it is gone with its container). iOS: NNIslandScreen.rehomePortals. */
    fun rehomePortals() {
        // a client root layout's <html> / <body> attributes onto the new tree's root / body (a re-render or a patch built
        // them from the server's props only)
        for ((name, props) in singletonProps) {
            val el = target(name) ?: continue
            val changed = props.filter { (k, v) -> el.props[k] != v }
            if (changed.isNotEmpty()) document.setProps(el, changed)
        }
        if (portalsParked.isEmpty()) return
        portalsParked.removeAll { (htmlId, content) ->
            val el = target(htmlId) ?: return@removeAll false
            for (c in content) document.append(c, el)
            true
        }
    }

    /** The parked island of the same component (in document order) now renders into `placeholder`. */
    fun adopt(placeholder: NNElement): Mounted? {
        val i = parkedIndex(placeholder)
        if (i < 0) return null
        val m = parked.removeAt(i)
        for (c in m.parkedChildren) document.append(c, placeholder)
        m.parkedChildren = emptyList()
        m.placeholder = placeholder
        aliases[m.rootId] = placeholder
        mounted.add(m)
        return m
    }

    /** The islands inside `el` as JS keys them (a top-level one's handle, a nested one's `"n<id>"`: a client provider's
     *  server children): a server-rendered link's (NNIslands.linkNavigation). */
    fun keysInside(el: NNElement): List<Any> = mounted.filter { m -> m.placeholder.closest { it === el } != null }.map { it.handle } +
        nested.filter { n -> n.element.closest { it === el } != null }.map { "n${it.jsId}" }

    /** The JS root id of the island with this handle (a JSON number). */
    fun rootId(handle: Any?): Int? = (handle as? Number)?.toInt()?.let { h -> mounted.firstOrNull { it.handle == h }?.rootId }

    /** The handles of the top-level islands mounted (NNIslands.renewBfcache). */
    fun handles(): List<Int> = mounted.map { it.handle }

    fun record(handle: Int, placeholder: NNElement) {
        mounted.add(Mounted(handle, placeholder.id, componentRef(placeholder), placeholder))
    }

    fun takeParked(): List<Mounted> {
        val out = ArrayList(parked)
        parked.clear()
        return out
    }

    /** JS is going away (reload): server children back into their placeholders, every JS view freed. */
    fun reset() {
        restore(Mark(0, 0))
        for (c in ArrayList(parking.children)) if (c.id > 0) document.remove(c)
        // portal content in page elements (`#modal-root`, `:body` / `:root`) too: the new JS renders it again, and a copy
        // left behind was a dead duplicate (Vela EAP's cookie banner twice after an islands reload, its backdrop
        // blocking taps; vela-eap-rerun fix). iOS: NNIslandScreen.reset (lockstep)
        for (name in targets.values.toSet()) target(name)?.children?.filter { it.id > 0 }?.forEach(document::remove)
        mounted.clear()
        parked.clear()
        rescued.clear()
        nestedProps.clear()
        aliases.clear()
        targets.clear()
        portalsParked.clear()
        nested.clear()
        pending = placeholders
    }

    /** Undoes the slots and JS content created since `mark` (a failed mount, a reload). */
    fun restore(mark: Mark) {
        val newSlots = ArrayList(slots.subList(mark.slots, slots.size))
        val newContainers = ArrayList(containers.subList(mark.containers, containers.size))
        for ((_, holder) in newSlots) document.append(holder, parking)
        for (c in newContainers) for (x in ArrayList(c.children)) if (x.id > 0) document.remove(x)
        giveBackFreed()
        for ((placeholder, holder) in newSlots.reversed()) { // (a placeholder's later holders first: each goes before what is back already)
            val first = placeholder.children.firstOrNull()
            for (x in ArrayList(holder.children)) document.insert(x, placeholder, first)
            document.remove(holder)
        }
        while (slots.size > mark.slots) slots.removeAt(slots.size - 1)
        while (containers.size > mark.containers) containers.removeAt(containers.size - 1)
    }

    /** Before `islands` are described and mounted: their server children's overrides take the parked ones' views. */
    fun beginMount(islands: List<NNElement>) {
        overridePool = parked.flatMap { it.parkedChildren + it.parkedRoots }.takeIf { it.isNotEmpty() }
        overridePool?.let { dev.nextnative.render.NNOverride.reuse(it, islands) }
    }

    fun endMount() { overridePool = null }

    // MARK: island props

    /** Flight props as JSON values with markers; the server children move into a slot holder. */
    fun islandProps(el: NNElement): Map<String, Any?> {
        var adopting: List<NNElement>? = null
        if (reusesNested && adoptedRoots == null) { // the top-level island: what the parked island it adopts rendered
            val adopted = parked.getOrNull(parkedIndex(el))
            adoptedRoots = adopted?.parkedRoots ?: emptyList()
            adopting = adopted?.ownHolders
        }
        containers.add(el)
        val outer = enclose(el)
        val props = LinkedHashMap<String, Any?>()
        for ((k, v) in FlightDebugSlots.forJS(el.island?.props ?: emptyMap())) props[k] = json(v)
        if (el.children.isNotEmpty()) {
            val all = ArrayList(el.children)
            val groups = el.island?.childGroups?.takeIf { g -> g.sumOf { it.first } == all.size }?.filter { it.first > 0 }
            val split = !groups.isNullOrEmpty()
            val holders = ArrayList<NNElement>()
            var at = 0
            for ((count, key) in if (split) groups!! else listOf(all.size to "")) {
                val holder = document.createElement("nn-slot")
                for (c in all.subList(at, at + count)) document.append(c, holder)
                at += count
                if (split) holder.key = key
                slots.add(el to holder)
                holders.add(holder)
            }
            // the route segments a navigation parked from the adopted island's server children stay described in the
            // new holder (a patch that re-mounts a client layout dropped the page parked under it: its islands
            // unmounted, its form state lost on back)
            adopting?.let { old -> parkedInHolders.replaceAll { p -> if (old.any { it === p.first }) holders[0] to p.second else p } }
            props["children"] = children(holders, el)
        }
        enclosingKeys = outer
        return props
    }

    /** `el`'s server children's holders (islandProps), in order. */
    private fun holders(el: NNElement): List<NNElement> = slots.filter { it.first === el }.map { it.second }

    /** The `children` prop of server children in `holders`: one slot, or a list of slots keyed as the server keyed the
     *  React children they hold (islandProps). A lone child keyed by its place stays one slot, keyed: React keeps its
     *  fiber when a second child starts to render (reorder-followups-skeptic). One text alone is the string, as React
     *  gives it on the web (UI SDK's list items take their label from it: ui-sdk-real-core); its holder stays, unshown,
     *  for a reload to put back. iOS children(_:of:). */
    private fun children(holders: List<NNElement>, el: NNElement): Any =
        if (holders.size == 1 && holders[0].key == null && holders[0].children.singleOrNull()?.isText == true) holders[0].children[0].text ?: ""
        else if (holders.size == 1) slot(holders[0], el).let { s -> holders[0].key?.let { s + ("key" to it) } ?: s }
        else holders.map { h -> slot(h, el) + ("key" to (h.key ?: "")) }

    /** What is described until `enclosingKeys` is set back (to the value returned) is nested in `el`'s server children or props. */
    private fun enclose(el: NNElement): String? {
        val outer = enclosingKeys
        enclosingKeys = if (outer == null) "" else outer + keysAround(el)
        return outer
    }

    /** `el`'s server children (`slot`); a server error in them is thrown inside the island's tree (islands.js
     *  `SlotError`), where catchError / an app's error boundary around them catches it, as on the web (iOS slot(_:of:)). */
    private fun slot(holder: NNElement, el: NNElement): Map<String, Any?> {
        val children = slot(holder)
        // (not an error.tsx's island: its props carry the error it shows)
        if ((el.island?.props?.get("error") as? NNValue.Obj)?.members?.containsKey("\$nnError") == true) return children
        val error = serverError(holder) ?: return children
        return children + ("error" to json(error))
    }

    /** The first server error NNTreeRenderer rendered under `el` (`$nnError`), not inside a nested island (its own). */
    private fun serverError(el: NNElement): NNValue? {
        for (child in el.children) if (child.island == null) (child.props["\$nnError"] ?: serverError(child))?.let { return it }
        return null
    }

    private fun containsForm(el: NNElement): Boolean =
        el.children.any { it.island == null && (it.tag == "form" || containsForm(it)) }

    private fun slot(holder: NNElement): Map<String, Any?> {
        // (a route segment parked from this holder stays described: its islands keep running, iOS slot(_:))
        val parkedHere = parkedInHolders.filter { it.first === holder }.flatMap { islands(it.second) }
        val list = (islands(holder) + parkedHere).map { el ->
            nestedProps[el]?.let { described -> // described before (refreshedProps): the same id and props, its own server children again
                val inner = holders(el)
                @Suppress("UNCHECKED_CAST") val props = described["props"] as? Map<String, Any?>
                if (inner.isEmpty() || props == null) return@map described
                val outer = enclose(el)
                val children = children(inner, el)
                enclosingKeys = outer
                return@map (described + ("props" to (props + ("children" to children)))).also { nestedProps[el] = it }
            }
            val props = islandProps(el) // moves the server children out of `el` first
            mapOf("at" to nestedId(el).toDouble(), "module" to moduleRef(el), "export" to (el.island?.client?.exportName ?: "default"), "props" to props)
                .also { nestedProps[el] = it }
        }
        val slot = mapOf("\$nnSlot" to holder.id.toDouble(), "islands" to list)
        return if (containsForm(holder)) slot + ("form" to true) else slot
    }

    /** What `slot` described for each nested island element (by identity: a re-render's elements are new). */
    private val nestedProps = java.util.IdentityHashMap<NNElement, Map<String, Any?>>()
    /** Route segments parked from inside an island's server children (holder, segment): still described there. */
    private val parkedInHolders = ArrayList<Pair<NNElement, NNElement>>()

    /** The top-level mounted island whose server children (or a nested island's) contain `el` (iOS owningIsland). */
    fun owningIsland(el: NNElement): NNElement? {
        var island = el.closest { it.tag == "nn-island" }
        while (island != null) {
            val cur = island
            if (mounted.any { it.placeholder === cur || aliases[it.rootId] === cur }) return cur
            island = cur.parent?.closest { it.tag == "nn-island" }
        }
        return null
    }

    /** A queued update can gain or lose children before it runs. */
    fun mountedIds(): Set<Int> = mounted.mapTo(HashSet()) { it.placeholder.id }

    /** A mounted top-level island's props again, its server children taken from the holder they live in now (a route
     *  segment swapped there): nested islands described before keep their id and props (and React state), new ones are
     *  described afresh (iOS refreshedProps). A data-only update needs no server children. */
    fun refreshedProps(el: NNElement, dataUpdate: Boolean = false): Pair<Int, Map<String, Any?>>? {
        val m = mounted.firstOrNull { it.placeholder === el || aliases[it.rootId] === el } ?: return null
        val holders = holders(m.placeholder)
        if (!dataUpdate && holders.isEmpty()) return null
        val outer = enclose(el)
        val props = LinkedHashMap<String, Any?>()
        for ((k, v) in FlightDebugSlots.forJS(el.island?.props ?: emptyMap())) props[k] = json(v)
        if (holders.isNotEmpty()) props["children"] = children(holders, el)
        enclosingKeys = outer
        return m.handle to props
    }

    /** The id JS knows a nested placeholder by: the id of the earlier render's placeholder of the same component (in order,
     *  still in the document), whose JS content moves into `el`; else `el`'s own. */
    private fun nestedId(el: NNElement): Int {
        val component = (enclosingKeys ?: "") + componentRef(el)
        if (reusesNested) {
            val roots = adoptedRoots
            val i = nested.indexOfFirst {
                !nestedTaken.contains(it.jsId) && it.component == component && it.element !== el && document.element(it.element.id) === it.element &&
                    (roots == null || roots.any { r -> it.element.closest { e -> e === r } != null }) &&
                    // never from a parked page (it keeps its own: a patch of the page pushed over it took the parked
                    // page's island of the same module, which came back empty; iOS nestedId)
                    parkedInHolders.none { p -> it.element.closest { e -> e === p.second } != null }
            }
            if (i >= 0) {
                val previous = nested[i]
                for (c in ArrayList(previous.element.children)) if (c.id > 0) document.append(c, el)
                aliases[previous.jsId] = el
                previous.element = el
                nestedTaken.add(previous.jsId)
                return previous.jsId
            }
        }
        nested.removeAll { it.jsId == el.id }
        nested.add(Nested(el.id, component, el))
        nestedTaken.add(el.id)
        return el.id
    }

    private fun json(value: NNValue): Any? = when (value) {
        is NNValue.Null -> null
        is NNValue.Undefined -> "\$undefined"
        is NNValue.Bool -> value.value
        is NNValue.Number -> value.value
        is NNValue.Str -> value.value
        is NNValue.Arr -> value.items.map { json(it) }
        is NNValue.Obj -> value.members.mapValues { json(it.value) }
        is NNValue.Nodes -> json(value.nodes)
        is NNValue.Tagged -> when (value.type) {
            "JSON" -> NNRawJSON(value.value) // long plain lists: their text as is
            "Date" -> mapOf("\$nnDate" to value.value)
            "Cycle" -> mapOf("\$nnCycle" to value.value) // the object marked `$nnId: key` around it (FlightTreeBuilder)
            "ServerAction", "BoundServerAction" -> NNServerReference.from(value)?.islandProp ?: "\$undefined"
            "ClientReference" -> clientRef(value.value) ?: "\$undefined" // a client module's export as a value (motion's `domAnimation`)
            else -> "\$undefined" // BigInt, Infinity/NaN, Symbol, Map/Set: not supported yet (as on iOS)
        }
    }

    /** A client module's export passed as a value (`id#export`) → `{"$nnRef": {module, export}}` (islands.js, the web
     *  islands page: props.js). */
    private fun clientRef(ref: String): Any? {
        val hash = ref.lastIndexOf('#')
        return if (hash < 0) null else mapOf("\$nnRef" to mapOf("module" to ref.substring(0, hash), "export" to ref.substring(hash + 1)))
    }

    /** React elements in a prop other than `children`: one client element → `$nnEl` {module, export, props}, one host
     *  element of host elements and text → `$nnEl` {tag, props} (Base UI's `render={<a href="/" />}`: the part clones it
     *  with its className and children, as on the web; a slot drew an empty `<a>` beside the part's children), anything
     *  else is rendered natively into a holder → `$nnSlot`. iOS: NNIslandScreen.swift (lockstep). */
    private fun json(nodes: List<NNNode>): Any? {
        val only = nodes.singleOrNull()
        if (only is NNNode.Client && only.ref.builtin == null && only.children.isEmpty() &&
            only.ref.modulePath?.let { dev.nextnative.modules.NNOverrides.generated[it] } == null) { // an override: its view, below
            val el = LinkedHashMap<String, Any?>()
            el["module"] = only.ref.modulePath ?: only.ref.id
            el["export"] = only.ref.exportName
            el["props"] = FlightDebugSlots.forJS(only.props).mapValues { json(it.value) }
            if (only.key != null) el["key"] = only.key
            return mapOf("\$nnEl" to el)
        }
        if (only is NNNode.Element && hostOnly(only)) return hostElement(only)
        val rendered = NNTreeRenderer(document).render(nodes)
        val holder = document.createElement("nn-slot")
        rendered.root?.let { html ->
            html.children.firstOrNull { it.tag == "body" }?.let { body -> for (c in ArrayList(body.children)) document.append(c, holder) }
            document.remove(html)
        }
        overridePool?.let { dev.nextnative.render.NNOverride.reuse(it, listOf(holder)) } // an override as a prop keeps its view
        return slot(holder)
    }

    /** Host elements and text only (no client component, no inner HTML, nothing streamed). */
    private fun hostOnly(node: NNNode): Boolean = when (node) {
        is NNNode.Text -> true
        is NNNode.Element -> node.props["dangerouslySetInnerHTML"] == null && node.children.all { hostOnly(it) }
        else -> false
    }

    /** A [hostOnly] node as islands.js revives it: text as a string, an element as `{"$nnEl": {tag, props, key?}}`. */
    private fun hostElement(node: NNNode): Any? = when (node) {
        is NNNode.Text -> node.value
        is NNNode.Element -> {
            val p = LinkedHashMap<String, Any?>(FlightDebugSlots.forJS(node.props).mapValues { json(it.value) })
            if (node.children.isNotEmpty()) p["children"] = node.children.singleOrNull()?.let { hostElement(it) } ?: node.children.map { hostElement(it) }
            val el = LinkedHashMap<String, Any?>()
            el["tag"] = node.tag
            el["props"] = p
            if (node.key != null) el["key"] = node.key
            mapOf("\$nnEl" to el)
        }
        else -> "\$undefined"
    }

    // MARK: server children in a web island

    /** A slot holder's server-rendered tree as the React elements of a web island (web-proxy.js `serverTree`): host
     *  elements `{"$nnEl": {tag, props}}` with their children, text as strings, islands `{"$nnEl": {module, export,
     *  props}}` whose children are their own server children; `nn-slot`/`nn-segment` hold no box and add none.
     *  iOS: NNIslandScreen.swift serverTree (lockstep). */
    fun serverTree(holderId: Int): List<Any?> = document.element(holderId)?.children?.flatMap { webNodes(it) } ?: emptyList()

    private fun webNodes(el: NNElement): List<Any?> {
        if (el.isText) return listOf(el.text ?: "")
        if (el.id > 0) return emptyList() // what JS rendered (a nested island's own content), not server children
        val props = LinkedHashMap<String, Any?>()
        val node = LinkedHashMap<String, Any?>()
        val island = el.island
        val children: List<NNElement> = when {
            island != null -> {
                for ((k, v) in FlightDebugSlots.forJS(island.props)) webJSON(v)?.let { props[k] = it }
                node["module"] = moduleRef(el)
                node["export"] = island.client.exportName
                holders(el).ifEmpty { null }?.flatMap { it.children } ?: el.children
            }
            el.tag.startsWith("nn-") -> return el.children.flatMap { webNodes(it) }
            else -> {
                for ((k, v) in FlightDebugSlots.forJS(el.props)) webJSON(v)?.let { props[k] = it }
                node["tag"] = el.tag
                // the nodes native parsed from it are no children for React (#60): the prop keeps the server's bytes
                if (el.props["dangerouslySetInnerHTML"]?.obj?.get("__html")?.string == null) el.children else emptyList()
            }
        }
        val kids = (if (island == null) virtualRows(el) else null) ?: children.flatMap { webNodes(it) }
        if (kids.isNotEmpty()) props["children"] = kids
        node["props"] = props.toSortedMap() // the same text every render, in iOS's order
        return listOf(mapOf("\$nnEl" to node.toSortedMap()))
    }

    /** A virtualized list's rows (dom/NNVirtualList) for the web: every row the server sent, built into a scratch element
     *  and freed again; the container's own children are only the rows built near the screen (glimm-island-profile: a
     *  150-row page in a web island showed its first 30). null: not a virtual list of server rows. iOS: lockstep. */
    private fun virtualRows(el: NNElement): List<Any?>? {
        val nodes = el.virtual?.sourceNodes ?: return null
        val scratch = document.createElement(el.tag, emptyMap())
        try {
            for (node in nodes) document.buildRow(node, scratch, null)
            return scratch.children.flatMap { webNodes(it) }
        } finally { document.remove(scratch) }
    }

    /** A prop for the web: `undefined` left out (Kotlin null here; JSON null is [NULL]), elements as their tree. */
    private fun webJSON(value: NNValue): Any? = when (value) {
        is NNValue.Undefined -> null
        is NNValue.Null -> NNRawJSON("null")
        is NNValue.Bool -> value.value
        is NNValue.Number -> value.value
        is NNValue.Str -> value.value
        is NNValue.Arr -> value.items.map { webJSON(it) ?: NNRawJSON("null") }
        is NNValue.Obj -> LinkedHashMap<String, Any?>().also { o -> for ((k, v) in value.members) webJSON(v)?.let { o[k] = it } } // the server's order
        is NNValue.Nodes -> {
            val html = NNTreeRenderer(document).render(value.nodes).root
            if (html == null) null else try {
                (html.children.firstOrNull { it.tag == "body" }?.children ?: emptyList()).flatMap { webNodes(it) }
            } finally { document.remove(html) }
        }
        is NNValue.Tagged -> when (value.type) {
            "JSON" -> NNRawJSON(value.value)
            "Date" -> mapOf("\$nnDate" to value.value)
            "ClientReference" -> clientRef(value.value) // the web islands page has the module too (MUI's `theme={theme}`)
            else -> null
        }
    }

    // MARK: op stream

    // NNInput and NNIslands read touch listeners directly from props. Only append
    // to the current list. Removing listeners or changing an animation waiter
    // still goes through setProps and NNLayoutAnimations.eventsChanged.
    private fun applyWithoutLayout(el: NNElement, changes: Map<String, NNValue?>): Boolean {
        if (changes.size != 1 || el.isText) return false
        val (key, value) = changes.entries.first()
        if (value == null) return false
        if (key == "value") return document.applyControlledTextValueEcho(el, changes)
        if (key != "\$events") return false
        val names = value.array ?: return false
        val previous = el.props[key]
        val old = if (previous == null) emptyList() else previous.array ?: return false
        if (names.size <= old.size || names.subList(0, old.size) != old ||
            old.any { it.string == "onAnimationsEnd" }) return false
        for (i in old.size until names.size) {
            when (names[i].string) {
                "onTouchStart", "onTouchMove", "onTouchMoveActive", "onTouchEnd", "onTouchCancel" -> Unit
                else -> return false
            }
        }
        el.props = el.props + (key to value)
        return true
    }

    /** Applies one commit (`[OP, args…, OP, args…]`, JSON, read as a stream: NNOpReader); ids JS no longer knows
     *  natively are skipped; an undecodable rest is dropped. */
    fun apply(json: ByteArray) {
        applyCommit(json, allowSkip = false)
    }

    /** Timers and observers can send empty commits or repeat the current data attributes. */
    internal fun applyCommit(json: ByteArray, allowSkip: Boolean): Boolean {
        val r = NNOpReader(json)
        val before = opCount
        try {
            if (!r.open()) {
                NNIslands.log(3, "[uncaught] Malformed React commit for screen $id (${json.size} bytes). Check the JS and shell versions.")
                return true
            }
            var needsLayout = !allowSkip
            while (r.more()) {
                val op = r.int()
                if (op != 6) needsLayout = true
                when (op) {
                    1 -> {
                        val id = r.int()
                        val tag = r.string() ?: "div"
                        val el = document.createElement(tag, r.props(), id)
                        if (el.tag == "nn-slot") fill(el)
                        if (el.props.containsKey("dangerouslySetInnerHTML")) fillHTML(el, document)
                    }
                    2 -> {
                        val id = r.int()
                        document.createText(r.string() ?: "", id)
                    }
                    3 -> {
                        val parent = element(r.int()); val child = element(r.int())
                        if (parent != null && child != null) document.append(child, parent)
                    }
                    4 -> {
                        val parent = element(r.int()); val child = element(r.int()); val before = element(r.int())
                        if (parent != null && child != null) document.insert(child, parent, before)
                    }
                    5 -> {
                        r.int()
                        element(r.int())?.let { child -> rescueSlots(child); document.remove(child) }
                    }
                    6 -> {
                        val id = r.int()
                        val el = element(id)
                        val changes = r.changes()
                        if (allowSkip && el != null && id > 0 && el.id == id && !el.isText && el.tag != "nn-slot" &&
                            id !in targets && id !in aliases && changes.all { (key, value) -> key.startsWith("data-") && el.props[key] == value }) {
                            opCount++
                            continue
                        }
                        needsLayout = true
                        if (el != null && el.tag == "nn-slot") { // what it lends goes to its child (lend)
                            document.setProps(el, changes.filterKeys { !NNSlotProps.lendable(it) })
                            val lent = changes.filterKeys { NNSlotProps.lendable(it) }
                            if (changes.containsKey("slot")) fill(el, lent) else if (lent.isNotEmpty()) lend(el, lent)
                        } else if (el != null) {
                            if (allowSkip && opCount == before && id > 0 && el.id == id &&
                                id !in targets && id !in aliases && r.atEnd() &&
                                document.canSkipEmptyCommit() && applyWithoutLayout(el, changes)) {
                                opCount++
                                return false
                            }
                            document.setProps(el, changes)
                            if (changes.containsKey("dangerouslySetInnerHTML")) fillHTML(el, document)
                            targets[id]?.takeIf { it.startsWith(":") }?.let { name -> // a singleton's: kept for re-renders
                                singletonProps.getOrPut(name) { LinkedHashMap() }.putAll(changes)
                            }
                        }
                    }
                    7 -> {
                        val el = element(r.int())
                        val text = r.string() ?: ""
                        if (el != null) document.setText(el, text)
                    }
                    8 -> {
                        val el = element(r.int())
                        val hidden = r.int() == 1
                        if (el != null) document.setHidden(el, hidden)
                    }
                    9 -> { // a view transition (host-config.js startViewTransition): 1 before its mutations, 2 once they are done
                        val phase = r.int()
                        val types = (r.value() as? NNValue.Arr)?.items?.mapNotNull { (it as? NNValue.Str)?.value } ?: emptyList()
                        if (phase == 1) viewTransition = dev.nextnative.render.NNViewTransition.beginIsland(document, types)
                        else { viewTransition?.run(document, null); viewTransition = null }
                    }
                    10 -> { // a portal into a page element (react-dom createPortal; host-config.js TARGET): its JS id is that element
                        val id = r.int()
                        r.string()?.let { targets[id] = it }
                    }
                    else -> return true // undecodable: drop the rest
                }
                opCount++
            }
            return needsLayout || !r.atEnd() || !document.canSkipEmptyCommit()
        } catch (e: NNOpReader.Malformed) {
            NNIslands.log(3, "[uncaught] Malformed React commit for screen $id (${json.size} bytes). Check the JS and shell versions.")
        }
        return true
    }

    /** An alias wins: a nested placeholder that handed its id to the next render's is still in the document until JS
     *  replaces its slot. */
    /** An island's view transition between its two ops (9). */
    private var viewTransition: dev.nextnative.render.NNViewTransition? = null

    fun element(id: Int): NNElement? = aliases[id] ?: document.element(id) ?: targets[id]?.let(::target)

    /** A TARGET's element: `:root` / `:body` the document's own <html> / <body> (React DOM's singletons, host-config.js),
     *  else the page element with that id attribute. iOS: NNIslandScreen.swift target (lockstep). */
    private fun target(name: String): NNElement? = when (name) {
        ":root" -> document.root
        ":body" -> document.root?.children?.firstOrNull { it.tag == "body" }
        else -> document.element(name)
    }
    /** Portal containers' JS ids → the id attribute of the page element they stand for (op 10), looked up at each use. */
    private val targets = HashMap<Int, String>()
    /** What the singletons set on `:root` / `:body` (null: removed), put back after a re-render (`rehomePortals`). */
    private val singletonProps = HashMap<String, LinkedHashMap<String, NNValue?>>()
    /** JS content of page elements a re-render replaces (`parkPortals`), by the id attribute it goes back under. */
    private val portalsParked = ArrayList<Pair<String, List<NNElement>>>()

    /** An island element's `dangerouslySetInnerHTML` (JS commits it, js/NNIslandScreen): its children are the string's
     *  nodes, built again when the string changes; none once the prop is gone (React renders its children then). nn-core. */
    private fun fillHTML(el: NNElement, document: NNDocument) {
        for (c in ArrayList(el.children)) if (c.id < 0) document.remove(c) // what an earlier string built (native ids)
        val html = el.props["dangerouslySetInnerHTML"]?.obj?.get("__html")?.string ?: return
        fun append(nodes: List<dev.nextnative.model.NNNode>, parent: NNElement) {
            for (node in nodes) when (node) {
                is dev.nextnative.model.NNNode.Element -> { val e = document.createElement(node.tag, node.props); document.append(e, parent); append(node.children, e) }
                is dev.nextnative.model.NNNode.Text -> document.append(document.createText(node.value), parent)
                else -> {}
            }
        }
        append(dev.nextnative.model.NNHTMLFragment.parse(html), el)
    }

    /** A JS `nn-slot` shows the holder named by its `slot` prop (replacing the holder of an earlier render). The holder it
     *  showed is parked when it is this render's (another slot may show it again: NavigationMenu's Viewport switching
     *  between its items' Content, back to the first), freed when it is an earlier render's. */
    private fun fill(slot: NNElement, changes: Map<String, NNValue?> = emptyMap()) {
        for (old in ArrayList(slot.children)) if (old.id < 0) {
            if (slots.any { it.second === old }) document.append(old, parking) else document.remove(old)
        }
        slot.props["slot"]?.number?.let { id -> document.element(id.toInt())?.let { holder ->
            // React remounted the server children (a key above them changed: another instance of the slot), the
            // one from a removed slot or still in another one: nav/NNStreamSnapshots' `remounted`
            val from = holder.parent
            if (rescued.remove(holder) || from != null && from !== slot && from !== parking && from.tag == "nn-slot" && from.id > 0) screen.slotRemounts++
            document.append(holder, slot)
        } }
        lend(slot, changes)
    }

    /** asChild over server children (model/NNSlotProps): the props a component cloned onto the slot (JS keeps them on
     *  its `nn-slot`) go to the one element the slot's holder shows, and the slot keeps only its own (no class of its
     *  own to match, as the web has no such wrapper). With no single element there, the slot keeps them. */
    private fun lend(slot: NNElement, changes: Map<String, NNValue?> = emptyMap()) {
        val props = LinkedHashMap<String, NNValue>()
        for ((k, v) in slot.props) if (NNSlotProps.lendable(k)) props[k] = v
        loans.remove(slot)?.let { loan -> giveBack(loan); props.putAll(loan.props) }
        for ((k, v) in changes) if (v == null) props.remove(k) else props[k] = v
        // A slot that took this holder from another (a component moved its server children into an earlier parent: React
        // places the new nn-slot before it removes the old one): that loan is given back now; the old slot keeps its props.
        slot.children.firstOrNull { it.id < 0 }?.let { holder ->
            for (e in loans.entries) if (e.value.child?.parent === holder) { giveBack(e.value); e.setValue(Loan(e.value.props, null, emptyMap())) }
        }
        if (props.isEmpty() && slot.props.keys.none { NNSlotProps.lendable(it) }) return // a plain slot (no clone)
        val child = lentChild(slot)
        if (props.isEmpty() || child == null) {
            val back = HashMap<String, NNValue?>() // the slot keeps them (MAIN's behaviour): a wrapper without a box
            for (k in slot.props.keys) if (NNSlotProps.lendable(k) && !props.containsKey(k)) back[k] = null
            for ((k, v) in props) if (slot.props[k] != v) back[k] = v
            if (back.isNotEmpty()) document.setProps(slot, back)
            return
        }
        val lent = HashMap<String, NNValue?>()
        val saved = HashMap<String, NNValue?>()
        for ((k, v) in NNSlotProps.merge(props, child.props)) if (child.props[k] != v) { lent[k] = v; saved[k] = child.props[k] }
        val own = slot.props.keys.filter { NNSlotProps.lendable(it) }
        if (own.isNotEmpty()) document.setProps(slot, own.associateWith { null })
        if (lent.isNotEmpty()) document.setProps(child, lent)
        loans[slot] = Loan(props, child, saved)
    }

    /** The child takes its own values back (its slot shows another holder or is gone; the holder may be shown again). */
    private fun giveBack(loan: Loan) {
        val child = loan.child ?: return
        if (loan.saved.isNotEmpty()) document.setProps(child, loan.saved)
    }

    /** Before JS removes a subtree: its holders go to the parking element instead of being freed. */
    private fun rescueSlots(el: NNElement) {
        if (el.id <= 0) return
        if (el.tag == "nn-slot") {
            loans.remove(el)?.let { giveBack(it) }
            for (c in ArrayList(el.children)) if (c.id < 0) { document.append(c, parking); rescued.add(c) }
        }
        for (c in ArrayList(el.children)) rescueSlots(c)
    }

    companion object {
        /** From NNJSON output (JS props in the op stream), as iOS's `NNValue(foundation:)`. */
        fun value(v: Any?): NNValue = when (v) {
            null -> NNValue.Null
            is Boolean -> NNValue.Bool(v)
            is Double -> NNValue.Number(v)
            is String -> NNValue.Str(v)
            is List<*> -> NNValue.Arr(v.map { value(it) })
            is Map<*, *> -> NNValue.Obj(v.entries.associate { (k, x) -> k as String to value(x) })
            else -> NNValue.Null
        }

        /** The one element a JS `nn-slot`'s holder shows: what the slot lends its props to, and what a ref to the slot
         *  stands for (NNFormsBridge: its rect, focus, scrollIntoView…); null for other elements, text, several elements
         *  or an `nn-*`. Swift twin: NNIslandScreen.lentChild. */
        fun lentChild(slot: NNElement): NNElement? {
            if (slot.tag != "nn-slot") return null
            val shown = slot.children.firstOrNull { it.id < 0 }?.children?.filter { !it.isText || !(it.text ?: "").isBlank() }
            val child = shown?.singleOrNull() ?: return null
            return if (child.isText || child.tag.startsWith("nn-")) null else child
        }

        /** The slot `el` is the lent child of (document.activeElement after focus went back to a server trigger). */
        /** Only a server element (a negative id): an island's own element shown there (a client component the server
         *  children render, as shadcn's PopoverContent inside Popover's) is what JS knows (ui-sdk-real-core). */
        fun slotShowing(el: NNElement): NNElement? {
            if (el.id >= 0) return null
            val slot = el.parent?.parent ?: return null
            return if (slot.tag == "nn-slot" && lentChild(slot) === el) slot else null
        }

        /** Islands inside other islands' server children are mounted by their parent (portals). */
        fun isTopLevel(el: NNElement): Boolean = el.parent?.closest { it.tag == "nn-island" || it.tag == "nn-override" } == null

        /** The outermost `nn-island` elements under `root`. */
        fun islands(root: NNElement): List<NNElement> = root.children.flatMap { c ->
            when (c.tag) { "nn-island" -> listOf(c); "nn-override" -> emptyList(); else -> islands(c) }
        }

        /** The registry key JS resolves (`[project]/app/x.tsx`), or the raw Flight id. */
        fun moduleRef(el: NNElement): String = el.island?.let { it.client.modulePath ?: it.client.id } ?: ""

        /** What a re-render pairs islands by, in document order: module, export, and the keys on the island and the server
         *  elements around it (`keysAround`). By the module alone a `<Call>` inserted before a `<Counter>` of the same file took
         *  the Counter's island, and JS went on rendering the Counter with the Call's props; without the keys around it a
         *  client component in a keyed `<li>` took another row's state. Not all of
         *  React's rule: unkeyed positions and a keyed Fragment's key do not count (docs/LIMITS.md). iOS: componentRef (lockstep). */
        fun componentRef(el: NNElement): String = moduleRef(el) + "#" + (el.island?.client?.exportName ?: "default") + keysAround(el)

        /** The payload's React keys of `el` and the elements around it, innermost first, up to the root, or for an island nested
         *  in another's server children up to their holder (`nn-slot`). */
        private fun keysAround(el: NNElement): String {
            var keys = ""
            var at: NNElement? = el
            while (at != null && at.tag != "nn-slot") {
                at.key?.let { keys += "\u0000" + it }
                at = at.parent
            }
            return keys
        }
    }
}

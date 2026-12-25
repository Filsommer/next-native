// hmr-stale-sibling: a re-render pairs islands by component (module, export, the
// keys on and around it), not by module alone. Halo's /try/router: `<Call/><Counter/>` of one file became `<Call/><Call/><Counter/>`; the new Call took the
// Counter's island and JS went on rendering the Counter. Top-level islands and islands nested in a client component's
// children. iOS: ios/Tests/DOM/main.swift (hmr-stale-sibling).
// Usage: java … IslandPairingKt (yoga-fixtures/run.sh compiles it with the runtime).

import android.content.res.AssetManager
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNIslandRef
import dev.nextnative.dom.NNTreePatch
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val root = File(System.getProperty("java.io.tmpdir"), "nn-island-pairing-${java.util.UUID.randomUUID()}").also { it.mkdirs() }
    File(root, "styles.json").writeText("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {
        "html": [[1, "", {"display":"block"}]], "body": [[1, "", {"display":"block"}]], "div": [[1, "", {"display":"block"}]]
    }, "classes": {}}""")
    File(root, "manifest.json").writeText("""{"v":2,"mode":"release","deployment":"A","initialRoute":"/","styles":"styles.json"}""")
    val unsafe = Class.forName("sun.misc.Unsafe").let { c -> c.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null) as sun.misc.Unsafe }
    val bundle = NNBundle(unsafe.allocateInstance(AssetManager::class.java) as AssetManager, 3f, dir = root)
    val d = NNDocument(bundle.styles, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    val screen = unsafe.allocateInstance(NNScreen::class.java) as NNScreen
    for ((name, value) in listOf("bundle" to bundle, "route" to "/", "document" to d))
        NNScreen::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(screen, value)
    val body = d.createElement("body", emptyMap())
    d.setRoot(d.createElement("html", emptyMap()).also { d.append(body, it) })
    fun island(name: String): NNElement = d.createElement("nn-island", emptyMap()).also {
        d.setIsland(NNIslandRef(NNClientRef("call.tsx", "call.tsx", name, null), emptyMap()), it)
    }
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL IslandPairing: $what") } }

    // The layout between a Flight patch and the JS update must still see the list. A second poll
    // while JS is held updates the pending props, without adding a mount or creating a children slot.
    run {
        val session = NNIslandScreen(4, screen, true)
        val client = NNClientRef("rows.tsx", "rows.tsx", "Rows", null)
        fun tree(sample: Double, key: String = "a", extra: NNValue = NNValue.Null): NNElement {
            val parent = d.createElement("div")
            val el = d.createElement("nn-island")
            el.key = key
            d.setIsland(NNIslandRef(client, mapOf("sample" to NNValue.Number(sample), "extra" to extra)), el)
            d.append(el, parent)
            return parent
        }
        val parent = tree(0.0)
        d.append(parent, body)
        val target = parent.children.single()
        session.beginRender(listOf(target))
        session.pending = emptyList()
        session.islandProps(target)
        session.record(41, target)
        val props = mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(81.0))))
        val children = List(80) { d.createElement("div", props, id = 10000 + it).also { row -> d.append(row, target) } }
        d.flush()
        d.setVisibleRect(1200.0, 2074.0)
        val height = d.contentHeight
        check(parent.virtual != null && height >= 6400, "client rows form a virtual list of height $height")
        for (tick in 1..2) {
            val patch = NNTreePatch(d) { session.parkOne(it) }
            val fresh = tree(tick.toDouble())
            check(patch.patch(parent, fresh), "data refresh patches the mounted list")
            d.discard(fresh)
            d.flush()
            session.addPlaceholders(patch.addedIslands)
            check(d.contentHeight == height && parent.children.singleOrNull() === target &&
                target.children == children && session.pending == listOf(target),
                "refresh $tick keeps all 80 client rows attached and queues one update")
        }
        val update = session.refreshedProps(target, dataUpdate = true)
        check(target.id in session.mountedIds() && update?.first == 41 && update.second["sample"] == 2.0 && "children" !in update.second,
            "refresh sends new props to the same JS handle without turning rows into a slot")
        val changed = tree(3.0, "b")
        check(!NNTreePatch(d).patch(parent, changed), "changing the key still requires a remount")
        d.discard(changed)
        val withSlot = tree(4.0, extra = NNValue.Arr(listOf(NNValue.Nodes(emptyList()))))
        var parked = false
        check(NNTreePatch(d) { parked = true; session.parkOne(it) }.patch(parent, withSlot) && parked,
            "a React element in a prop still takes the slot handoff")
        d.discard(withSlot)
        d.remove(parent)
    }

    val s = NNIslandScreen(1, screen, true)
    val page = d.createElement("div", emptyMap()).also { d.append(it, body) }
    listOf("Call", "Counter").forEachIndexed { i, n -> island(n).also { d.append(it, page); s.record(i + 1, it) } }
    s.park()
    d.remove(page)
    val next = d.createElement("div", emptyMap()).also { d.append(it, body) }
    val news = listOf("Call", "Call", "Counter").map { n -> island(n).also { d.append(it, next) } }
    s.beginRender(news)
    val handles = news.map { if (s.willAdopt(it)) s.adopt(it)?.handle else null }
    check(handles == listOf(1, null, 2), "a Call inserted before a Counter of the same file: each adopts its own component's island ($handles)")

    // keyed rows: a row inserted first does not take the next row's island
    val rows = NNIslandScreen(3, screen, true)
    val list = d.createElement("div", emptyMap()).also { d.append(it, body) }
    listOf("1", "2").forEachIndexed { i, k -> island("Row").also { it.key = k; d.append(it, list); rows.record(i + 11, it) } }
    rows.park()
    d.remove(list)
    val list2 = d.createElement("div", emptyMap()).also { d.append(it, body) }
    val keyed = listOf("0", "1", "2").map { k -> island("Row").also { it.key = k; d.append(it, list2) } }
    rows.beginRender(keyed)
    val rowHandles = keyed.map { if (rows.willAdopt(it)) rows.adopt(it)?.handle else null }
    check(rowHandles == listOf(null, 11, 12), "a keyed row inserted first: the others adopt their own key's island ($rowHandles)")

    val n = NNIslandScreen(2, screen, true)
    fun wrap(names: List<String>): Pair<NNElement, List<NNElement>> {
        val top = island("Providers")
        val inner = names.map { island(it).also { el -> d.append(el, top) } }
        d.append(top, next)
        return top to inner
    }
    @Suppress("UNCHECKED_CAST")
    fun ats(top: NNElement): List<Int> = (((n.islandProps(top)["children"] as? Map<String, Any?>)?.get("islands") as? List<Map<String, Any?>>) ?: emptyList())
        .map { (it["at"] as Double).toInt() }
    val (oldTop, oldInner) = wrap(listOf("Call", "Counter"))
    val before = ats(oldTop)
    val view = d.createElement("div", emptyMap(), 9_700).also { d.append(it, oldTop) }
    oldInner[0].parent?.let { d.append(it, view) }
    n.record(3, oldTop)
    n.park()
    d.remove(oldTop)
    val (newTop, newInner) = wrap(listOf("Call", "Call", "Counter"))
    n.beginRender(listOf(newTop))
    n.reusesNested = n.willAdopt(newTop)
    val after = ats(newTop)
    n.reusesNested = false
    check(before.size == 2 && after == listOf(before[0], newInner[1].id, before[1]),
        "nested: a Call inserted before a Counter of the same file keeps each one's JS id ($before -> $after, the new one ${newInner[1].id})")

    // the keys around a client component count: `<li key={n}><Item/></li>`, the first row removed (React: each row keeps its own)
    fun rowsOf(names: List<String>, parent: NNElement): List<NNElement> = names.map { k ->
        val li = d.createElement("li", emptyMap()).also { it.key = k }
        island("Item").also { d.append(it, li); d.append(li, parent) }
    }
    val lis = NNIslandScreen(4, screen, true)
    val ul = d.createElement("ul", emptyMap()).also { d.append(it, body) }
    rowsOf(listOf("1", "2", "3"), ul).forEachIndexed { i, el -> lis.record(i + 21, el) }
    lis.park()
    d.remove(ul)
    val ul2 = d.createElement("ul", emptyMap()).also { d.append(it, body) }
    val kept = rowsOf(listOf("2", "3"), ul2)
    lis.beginRender(kept)
    val keptHandles = kept.map { if (lis.willAdopt(it)) lis.adopt(it)?.handle else null }
    check(keptHandles == listOf(22, 23), "the first of three keyed <li> rows removed: the others adopt their own row's island ($keptHandles)")

    // the same rows in a client wrapper's server children, and each row's island around another one (no key inside)
    val w = NNIslandScreen(5, screen, true)
    fun wrapped(names: List<String>): NNElement = island("Wrap").also { top ->
        d.append(top, next)
        for (el in rowsOf(names, top)) d.append(island("Like"), el)
    }
    @Suppress("UNCHECKED_CAST")
    fun inner(props: Any?): List<Map<String, Any?>> =
        ((props as? Map<String, Any?>)?.get("children") as? Map<String, Any?>)?.get("islands") as? List<Map<String, Any?>> ?: emptyList()
    fun rowIds(top: NNElement): List<List<Int>> =
        inner(w.islandProps(top)).map { row -> listOf((row["at"] as Double).toInt()) + inner(row["props"]).map { (it["at"] as Double).toInt() } }
    val top1 = wrapped(listOf("1", "2", "3"))
    val items = top1.children.map { it.children[0] }
    val ids1 = rowIds(top1)
    val content = d.createElement("div", emptyMap(), 9_710).also { d.append(it, top1) } // JS shows the wrapper's holder, and each item's in its own content
    items[0].parent?.parent?.let { d.append(it, content) }
    ids1.forEachIndexed { i, row ->
        val js = d.createElement("div", emptyMap(), 9_711 + i).also { d.append(it, items[i]) }
        d.element(row[1])?.parent?.let { d.append(it, js) }
    }
    w.record(31, top1)
    w.park()
    d.remove(top1)
    val top2 = wrapped(listOf("2", "3"))
    w.beginRender(listOf(top2))
    w.reusesNested = w.willAdopt(top2)
    val ids2 = rowIds(top2)
    w.reusesNested = false
    check(ids1.size == 3 && ids2 == ids1.drop(1),
        "keyed <li> rows in a client wrapper, the first removed: each row's islands keep their JS ids, the nested ones too ($ids1 -> $ids2)")

    // a list whose keys are all new: the ref is built once per scan, not once per parked island (quadratic string builds).
    // Bytes allocated against as many ref builds as parked islands were scanned.
    val many = NNIslandScreen(6, screen, true)
    val big = d.createElement("div", emptyMap()).also { d.append(it, body) }
    val count = 300
    fun keyedIslands(prefix: String) = (0 until count).map { i -> island("Row").also { it.key = "$prefix-$i"; d.append(it, big) } }
    keyedIslands("old").forEachIndexed { i, el -> many.record(i + 1, el) }
    many.park()
    val fresh = keyedIslands("new")
    val threads = java.lang.management.ManagementFactory.getThreadMXBean() as com.sun.management.ThreadMXBean
    val thread = Thread.currentThread().id
    fun allocated(work: () -> Unit): Long = threads.getThreadAllocatedBytes(thread).let { before -> work(); threads.getThreadAllocatedBytes(thread) - before }
    var found = 0
    var length = 0L
    val scans = allocated { for (el in fresh) if (many.willAdopt(el)) found++ }
    val builds = allocated { for (el in fresh) for (i in 0 until count) length += NNIslandScreen.componentRef(el).length }
    println("IslandPairing: $count new keys against $count parked islands: ${scans / 1024} KiB, a ref per parked island ${builds / 1024} KiB")
    check(found == 0 && length > 0 && scans < builds / 10, "pairing $count islands with new keys builds each ref once ($scans bytes; a ref per parked island $builds)")
    root.deleteRecursively()
    if (failures > 0) exitProcess(1)
    println("IslandPairing: a re-render pairs islands by module, export and the keys on and around them")
}

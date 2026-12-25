// a11y-platform-semantics fix on the host JVM: the twin of ios/Tests/DOM's
// aps-fix block, on hand-built NNAXNode trees (the JVM lays out no text, so no NNAccessibility.add). Chrome 157 / Chrome
// on Android: `role="gridcell"` / `"treegrid"` are roles (MAIN: generic, unknown); options and menu items in groups count
// with their set (MAIN: listbox > group (2) + 1 option = 1 x 1, the ungrouped option 1/1); a `<tfoot>` before `<tbody>`
// is the last row (MAIN: row 1); a grid without cells has no grid (MAIN: 3 x 0).
// Usage: java … ApsFixKt (yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.dom.NNAXNode
import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val d = NNDocument(NNStyleTable("""{"v": 1, "rem": 16, "tags": {}}""".toByteArray()), NNFonts(emptyMap(), null, "", 3f),
        NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    fun el(tag: String, role: String? = null, more: Map<String, NNValue> = emptyMap()) =
        d.createElement(tag, (if (role != null) mapOf("role" to NNValue.Str(role)) else emptyMap<String, NNValue>()) + more)
    // a node of the element's own role (NNAccessibility.role reads the props only), with its children
    fun node(e: NNElement, vararg kids: NNAXNode, name: String = "") = NNAXNode(NNAccessibility.role(e), e).also { it.name = name; it.children.addAll(kids) }
    fun line(n: NNAXNode) = n.name + (if (n.posInSet > 0) " ${n.posInSet}/${n.setSize}" else "") +
        (n.cell?.let { " ${it[0]},${it[2]}" + if (it[1] > 1 || it[3] > 1) " ${it[1]}x${it[3]}" else "" } ?: "")

    val roles = listOf(el("div", "gridcell"), el("div", "treegrid"), el("td", "gridcell")).joinToString(" ") { NNAccessibility.role(it) }
    check(roles == "gridcell treegrid gridcell") { "roles: $roles (Chrome: gridcell treegrid gridcell; MAIN generic generic cell)" }

    // /tables2 G1: a grid of divs, a gridcell spanning two columns
    fun c(role: String, s: String, more: Map<String, NNValue> = emptyMap()) = node(el("div", role, more), name = s)
    val admin = c("gridcell", "Admin"); val guest = c("gridcell", "Guest", mapOf("aria-colspan" to NNValue.Number(2.0)))
    val g1 = node(el("div", "grid"),
        node(el("div", "rowgroup"), node(el("div", "row"), c("columnheader", "Name"), c("columnheader", "Role"), c("columnheader", "Age"))),
        node(el("div", "rowgroup"), node(el("div", "row"), c("rowheader", "Eve"), admin, c("gridcell", "41")),
            node(el("div", "row"), c("rowheader", "Raj"), guest)))
    NNAccessibility.setPositions(g1)
    check(g1.grid?.toList() == listOf(3, 3) && line(admin) == "Admin 1,1" && line(guest) == "Guest 2,1 1x2") {
        "G1 grid ${g1.grid?.toList()}: ${line(admin)} | ${line(guest)} (Chrome: 3 x 3, Admin 1,1, Guest 2,1 spanning 2)"
    }
    // /tables T5: rows without cell nodes (inline cells are the row's text): no grid
    val t5 = node(el("div", "grid"), node(el("div", "row"), name = "Name Role"), node(el("div", "row"), name = "Eve Admin"))
    NNAccessibility.setPositions(t5)
    check(t5.grid == null) { "T5: grid ${t5.grid?.toList()} (no columns: no grid; MAIN 2 x 0)" }

    // /tables T2: thead, tfoot, tbody in that order: Total is the last row
    fun tr(s: String) = node(el("tr"), node(el("td"), name = s))
    val t2 = node(el("table"), node(el("thead"), tr("Item")), node(el("tfoot"), tr("Total")), node(el("tbody"), tr("Pen"), tr("Ink")))
    NNAccessibility.setPositions(t2)
    val t2rows = t2.children.flatMap { g -> g.children.map { line(it.children[0]) } }.joinToString(" | ")
    check(t2rows == "Item 0,0 | Total 3,0 | Pen 1,0 | Ink 2,0") { "T2: $t2rows (Chrome on Android: Total r3; MAIN Total 1,0)" }

    // /sets S9: listbox > group (Red, Orange) + Blue; cmdk: listbox > none > group > options; a menu's groups; a tree's group is the next level
    fun o(role: String, s: String) = node(el("div", role), name = s)
    val s9 = node(el("div", "listbox"), node(el("div", "group"), o("option", "Red"), o("option", "Orange")), o("option", "Blue"))
    NNAccessibility.setPositions(s9)
    val cmdk = node(el("div", "listbox"), node(el("div", "presentation"), node(el("div", "group"), o("option", "A"), o("option", "B")),
        node(el("div", "group"), o("option", "C"))))
    NNAccessibility.setPositions(cmdk)
    val menu = node(el("div", "menu"), node(el("div", "group"), o("menuitem", "Cut"), o("menuitem", "Copy")), o("menuitem", "Quit"))
    NNAccessibility.setPositions(menu)
    val leaf = o("treeitem", "a.ts")
    val tree = node(el("div", "tree"), o("treeitem", "Src"), node(el("div", "group"), leaf), o("treeitem", "Docs"))
    NNAccessibility.setPositions(tree)
    fun all(n: NNAXNode): List<NNAXNode> = n.children.flatMap { if (it.name.isEmpty()) all(it) else listOf(it) }
    val sets = listOf(s9, cmdk, menu, tree).joinToString(" || ") { s -> "${s.setSize}: " + all(s).joinToString(" | ") { line(it) } }
    check(sets == "3: Red 1/3 | Orange 2/3 | Blue 3/3 || 3: A 1/3 | B 2/3 | C 3/3 || 3: Cut 1/3 | Copy 2/3 | Quit 3/3 || 2: Src 1/2 | a.ts | Docs 2/2") {
        "sets: $sets (Chrome on Android: S9 3 x 1 r0..r2; MAIN 1: Red | Orange | Blue 1/1)"
    }
    for (f in failures) println("FAIL aps-fix: $f")
    println("aps-fix: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

// The launch snapshot (js/NNLaunchSnapshot, SPEC §4.4 "Launch snapshot"): the twin of ios/Tests/DOM's
// launch-numbers-first-frame block. What an island rendered is kept (shown elements, texts, props without the bridge's
// `$` props or a password's value), the next launch shows it in the same island's placeholder of the same deployment and
// route; an island whose render holds an `nn-*` element keeps none. The island's mount takes it out once, and the
// elements created meanwhile start their CSS animations on the kept render's clock. Usage: java … LaunchSnapshotKt
// (libnn on java.library.path; yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNIslandRef
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.js.NNLaunchSnapshot
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    NNElement.rootAttributes = emptyMap()
    var failures = 0
    var passed = 0
    fun check(ok: Boolean, what: String) { if (ok) passed++ else { failures++; println("FAIL $what") } }
    val table = NNStyleTable(("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]],""" +
        """ "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}""").toByteArray())
    fun doc() = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    val ref = NNClientRef("42", "[project]/app/home.tsx", "Home", null)
    fun el(d: NNDocument, tag: String, props: Map<String, NNValue> = emptyMap(), children: List<NNElement> = emptyList()) =
        d.createElement(tag, props).also { e -> for (c in children) d.append(c, e) }
    fun placeholder(d: NNDocument, children: List<NNElement> = emptyList()) =
        el(d, "nn-island", emptyMap(), children).also { d.setIsland(NNIslandRef(ref, emptyMap()), it) }
    fun plain(v: NNValue): String = when (v) {
        is NNValue.Str -> "\"${v.value}\""
        is NNValue.Number -> if (v.value % 1.0 == 0.0) v.value.toLong().toString() else v.value.toString()
        is NNValue.Obj -> v.members.entries.joinToString(",", "{", "}") { "\"${it.key}\":${plain(it.value)}" }
        else -> v.toString()
    }
    fun describe(e: NNElement): String =
        if (e.tag == NNElement.TEXT_TAG) "'${e.text}'" else "${e.tag}${plain(NNValue.Obj(e.props))}[${e.children.joinToString(",") { describe(it) }}]"

    val d1 = doc()
    val hidden = el(d1, "p", children = listOf(d1.createText("fallback")))
    d1.setHidden(hidden, true)
    val total = el(d1, "div", linkedMapOf("className" to NNValue.Str("big"), "style" to NNValue.Obj(mapOf("flexGrow" to NNValue.Number(3.0))),
        "\$events" to NNValue.Arr(listOf(NNValue.Str("onClick"))), "aria-label" to NNValue.Str("Total")),
        listOf(d1.createText("€12,345"), el(d1, "span", children = listOf(d1.createText(".67 \"\t")))))
    val field = el(d1, "input", linkedMapOf("type" to NNValue.Str("password"), "value" to NNValue.Str("secret"), "autoFocus" to NNValue.Bool(true)))
    val kept = placeholder(d1, listOf(total, hidden, field, el(d1, "nn-overlay", mapOf("open" to NNValue.Bool(true)), listOf(d1.createText("Insights")))))
    val unkept = placeholder(d1, listOf(el(d1, "nn-web")))
    val root1 = el(d1, "html", children = listOf(el(d1, "body", children = listOf(kept, unkept))))
    d1.setRoot(root1)
    val file = NNLaunchSnapshot.text(NNIslandScreen.islands(root1), "k1", "/")
    check(file.trimEnd('\n').split('\n').size == 5 && file.endsWith("\t-\n"), "launch snapshot: header + one line per island, the web island's kept none: $file")

    val d2 = doc()
    val q1 = placeholder(d2)
    val q2 = placeholder(d2)
    d2.setRoot(el(d2, "html", children = listOf(el(d2, "body", children = listOf(q1, q2)))))
    check(NNLaunchSnapshot.fill(listOf(q1, q2), d2, file, "k2", "/") == 0 && NNLaunchSnapshot.fill(listOf(q1, q2), d2, file, "k1", "/about") == 0
        && q1.children.isEmpty(), "launch snapshot: another deployment or route shows nothing")
    // matched by client reference and occurrence: the first Home placeholder takes the first kept Home's render
    val n = NNLaunchSnapshot.fill(listOf(q1, q2), d2, file, "k1", "/") // (no flush: the host JVM lays out no text)
    val shown = q1.children.joinToString(",") { describe(it) }
    check(n == 1 && q2.children.isEmpty() && shown == "div{\"className\":\"big\",\"style\":{\"flexGrow\":3},\"aria-label\":\"Total\"}['€12,345',span{}['.67 \"\t']],input{\"type\":\"password\"}[]",
        "launch snapshot: the kept render shown (no \$events, hidden element, overlay, password value or autoFocus): $n $shown")
    val clock = NNLaunchSnapshot.take(q1, d2)
    check(clock >= 0 && q1.children.isEmpty() && NNLaunchSnapshot.take(q1, d2) == -1L && NNLaunchSnapshot.take(q2, d2) == -1L,
        "launch snapshot: the island's mount takes it out, once: clock $clock, ${q1.children.size} left")
    d2.animationClock = clock
    val fresh = d2.createElement("div", mapOf("className" to NNValue.Str("big")))
    d2.animationClock = -1
    val later = d2.createElement("div", mapOf("className" to NNValue.Str("big")))
    check(fresh.animationStart == clock && later.animationStart == -1L,
        "launch snapshot: the mount's elements start their animations on the kept render's clock, later ones from their frame: ${fresh.animationStart} vs $clock, ${later.animationStart}")

    // launch-numbers-first-frame-fix: the kept render lays out as the island's mount does, also when the delegate runs a
    // flush inside the flush's layout (iOS's screen does). On iOS that inner flush dropped what the outer sync listed for
    // after the layout (calc(% + px) lengths, ratio minimums): Halo's kept chart was 0 tall and its calc() lens 0 wide.
    // Android's sync walks every box in every flush, so this passes on MAIN too: a guard. Halo's Portfolio card in
    // short: an aspect-ratio chart in block flow with a dot
    // at calc(100% - 5px), a range row with its lens (absolute, calc(25% - 2px) wide), the next box under them.
    // (iOS twin: the DOM suite's launch-numbers-first-frame-fix block)
    val blocks = NNStyleTable(("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],""" +
        """ "div": [[1, "", {"display": "block"}]], "nn-island": [[1, "", {"display": "block"}]]}}""").toByteArray())
    fun st(vararg p: Pair<String, Any>) = mapOf("style" to NNValue.Obj(p.associate { (k, v) -> k to if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble()) }))
    fun page(d: NNDocument): NNElement {
        val ph = placeholder(d)
        d.setRoot(el(d, "html", children = listOf(el(d, "body", st("padding" to 20), listOf(ph)))))
        return ph
    }
    fun card(d: NNDocument) = el(d, "div", children = listOf(
        el(d, "div", st("position" to "relative", "aspectRatio" to 3), listOf(
            el(d, "div", st("position" to "absolute", "width" to 10, "height" to 10, "left" to "calc(100% - 5px)", "top" to "50%")))),
        el(d, "div", st("position" to "relative", "height" to 40), listOf(
            el(d, "div", st("position" to "absolute", "top" to 4, "bottom" to 4, "left" to 4, "width" to "calc(25% - 2px)")))),
        el(d, "div", st("height" to 20))))
    fun frames(ph: NNElement): List<List<Float>> {
        val c = ph.children.first()
        return listOf(c.children[0], c.children[0].children[0], c.children[1].children[0], c.children[2]).map { it.box!!.layoutFrame.toList() }
    }
    val dm = NNDocument(blocks, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    val pm = page(dm)
    dm.flush()
    dm.append(card(dm), pm) // the island's commit: built, then appended once
    dm.flush()
    val mounted = frames(pm)
    val keptFile = NNLaunchSnapshot.text(listOf(pm), "k", "/")
    val dk = NNDocument(blocks, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 0.0, height = 0.0)).also { it.schedule = { } }
    val pk = page(dk)
    var reflushes = 1
    dk.delegate = object : dev.nextnative.dom.NNDocumentDelegate { override fun didLayout(document: NNDocument) { if (reflushes > 0) { reflushes--; document.flush() } } }
    val filled = NNLaunchSnapshot.fill(listOf(pk), dk, keptFile, "k", "/") // at the launch: before the screen has its width
    dk.env = dk.env.copy(width = 402.0, height = 874.0)
    dk.flush()
    val keptFrames = frames(pk)
    check(mounted[0][2] == 362f && kotlin.math.abs(mounted[0][3] - 362f / 3) < 0.5f, "launch snapshot layout: the mounted chart is 362 wide, 1/3 as tall: ${mounted[0]}")
    check(filled == 1 && reflushes == 0 && keptFrames == mounted,
        "launch snapshot layout: the kept render's chart, dot, lens and next box are the mounted ones ($filled filled, re-entered ${reflushes == 0}): kept $keptFrames vs mounted $mounted")
    println("launch-numbers-first-frame: $passed/${passed + failures} passed")
    exitProcess(if (failures == 0) 0 else 1)
}

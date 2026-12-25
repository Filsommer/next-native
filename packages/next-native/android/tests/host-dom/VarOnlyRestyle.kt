// edge-watchlist-latency (E-276) through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's "a
// var-only change" block. A script's `style.setProperty("--x", …)` on a box (Edge's watchlist sets four on its scroll box as
// it scrolls off an edge) computes again only the box and the elements that read a changed variable; the others keep their
// styles with the new variables under them. MAIN computed the whole subtree (1,254 elements per edge in Edge's watchlist).
// Usage: java … VarOnlyRestyleKt <ios/Tests/Style/fixtures> (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNForms
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNVarChain
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val fonts = NNFonts(emptyMap(), null, "", 3f)
    val d = NNDocument(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun style(v: Map<String, String>) = mapOf<String, NNValue>("style" to NNValue.Obj(v.mapValues { NNValue.Str(it.value) }))
    fun hex(v: NNStyleValue?) = v?.color?.let { c -> "#%02x%02x%02x".format(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)) } ?: "none"
    val box = d.createElement("div", style(mapOf("--edge" to "#ff0000", "--rest" to "4px")))
    val reader = d.createElement("div", style(mapOf("background" to "var(--edge)")))
    val row = d.createElement("div") // reads nothing
    val inner = d.createElement("div", style(mapOf("background" to "var(--edge)"))) // a reader under a non-reader
    val own = d.createElement("div", style(mapOf("--mine" to "#00ff00", "color" to "var(--mine)"))) // its own variable
    val ownKid = d.createElement("div", style(mapOf("background" to "var(--edge)", "borderTopColor" to "var(--mine)")))
    d.append(inner, row); d.append(ownKid, own)
    val plain = ArrayList<NNElement>()
    repeat(50) { val p = d.createElement("p"); plain.add(p); d.append(p, box) }
    for (e in listOf(reader, row, own)) d.append(e, box)
    val body = d.createElement("body"); val html = d.createElement("html")
    d.append(box, body); d.append(body, html)
    d.setRoot(html); flush()
    val failures = ArrayList<String>()
    val before = d.styleComputes
    val flattenedBefore = NNVarChain.flattened
    d.setProps(box, style(mapOf("--edge" to "#0000ff", "--rest" to "4px")))
    flush()
    val computes = d.styleComputes - before
    val flattened = NNVarChain.flattened - flattenedBefore
    val got = listOf(hex(reader.style?.get(NNProp.backgroundColor)), hex(inner.style?.get(NNProp.backgroundColor)), hex(ownKid.style?.get(NNProp.backgroundColor)),
        hex(ownKid.style?.get(NNProp.borderTopColor)), hex(own.style?.get(NNProp.color)), plain[7].style?.inheritedVars?.get("--edge") ?: "-",
        ownKid.style?.inheritedVars?.get("--mine") ?: "-")
    if (got != listOf("#0000ff", "#0000ff", "#0000ff", "#00ff00", "#00ff00", "#0000ff", "#00ff00")) failures.add("the readers' new values, the others' variables: $got")
    if (computes != 4) failures.add("$computes styles computed (the box and the three elements that read --edge; MAIN: 56, its whole subtree)")
    // only the chain maps the old and new parent styles do not share are compared, not whole maps (iOS: the DOM suite)
    if (flattened != 0) failures.add("$flattened whole variable maps built to compare styles (want 0; before: one or more per element)")
    // a change of a variable a kept element reads still computes it again (its reads are kept with its style)
    d.setProps(box, style(mapOf("--edge" to "#0000ff", "--rest" to "4px", "--mine" to "#ffffff")))
    d.setProps(own, style(mapOf("color" to "var(--mine)"))) // no own --mine now: the box's
    flush()
    if (hex(own.style?.get(NNProp.color)) != "#ffffff" || hex(ownKid.style?.get(NNProp.borderTopColor)) != "#ffffff")
        failures.add("an element's own variable dropped, the inherited one: ${hex(own.style?.get(NNProp.color))} ${hex(ownKid.style?.get(NNProp.borderTopColor))}")
    // A declaration equal to the old parent's value shares its storage. When the parent
    // changes, the declaration still wins and a sibling without it must inherit the change.
    d.setProps(own, style(mapOf("--mine" to "#ffffff", "color" to "var(--mine)")))
    d.setProps(inner, style(mapOf("color" to "var(--mine)")))
    flush()
    d.setProps(box, style(mapOf("--edge" to "#ff0000", "--rest" to "4px", "--mine" to "#00ff00")))
    flush()
    if (hex(ownKid.style?.get(NNProp.borderTopColor)) != "#ffffff" || hex(inner.style?.get(NNProp.color)) != "#00ff00")
        failures.add("a variable shared with the old parent lost its local override or leaked into its sibling")
    val parent = NNComputedStyle.initial
    val zoomed = parent.copy().also { it.zoomFactor = 2.0 }
    if (parent == zoomed || parent.matches(zoomed, ignoreInheritedVars = true))
        failures.add("parent equality ignored a change to the effective zoom")
    val changedVar = parent.copy().also { it.inheritedVars = mapOf("--edge" to "#ff0000") }
    if (parent == changedVar || !parent.matches(changedVar, ignoreInheritedVars = true))
        failures.add("only the comparison before the variable read checks can ignore inherited variables")
    varReadersAfterCascade(failures)
    // scriptVar replaces declarations and custom properties on entries shared with an already resolved rule set.
    val table = NNStyleTable("""
        {"v":1,"rem":16,"inherited":[],"tags":{},
         "classes":{"ph":[[10,"placeholder",{"color":{"${'$'}css":"var(--old)"},"--tone":"var(--previous)"}]]},
         "scriptVars":{"names":["--live"],"data":"{\"entries\":{\"10\":{\"color\":{\"${'$'}css\":\"var(--live)\"},\"--tone\":\"var(--part)\"}}}"}}
    """.toByteArray())
    val held = table.rules("input", "ph")
    if (!held.readsPartVar(setOf("--old")) || held.readsPartVar(setOf("--live")) || !table.scriptVar("--live") ||
        !held.readsPartVar(setOf("--live")) || !held.readsPartVar(setOf("--part")) || held.readsPartVar(setOf("--old", "--previous")))
        failures.add("a held ::placeholder rule set must see the part variables replaced by scriptVar")
    if (failures.isEmpty()) println("var-only-restyle: ok") else { failures.forEach { println("FAIL var-only-restyle: $it") }; exitProcess(1) }
}

// edge-watchlist-latency fix: what reads an inherited variable after the cascade is computed again when an ancestor changes
// only that variable: the keyframes of an animated element that declares none itself, its ::placeholder and a drawn
// control's part (::-webkit-slider-thumb), all from the box's style (the merge kept the elements' styles, never applied
// to their boxes: last keyframe 30 px at density 3, the box's style still --ph #ff0000). A part reading another variable
// (every element's `::before` here) keeps the rest kept. iOS: the DOM suite's "var readers after the cascade" (lockstep).
fun varReadersAfterCascade(failures: MutableList<String>) {
    val table = NNStyleTable("""
{"v": 1, "rem": 16, "inherited": ["color", "fontSize", "lineHeight"],
 "tags": {"*": [[0, "", {"boxSizing": "border-box"}], [0, "before", {"color": {"${'$'}css": "var(--deco)"}}]],
   "html": [[1, "", {"display": "block", "fontSize": 16}]], "body": [[1, "", {"display": "block"}]],
   "div": [[1, "", {"display": "block"}]], "p": [[1, "", {"display": "block"}]]},
 "classes": {
   "anim": [[10, "", {"width": 50, "height": 50, "animationName": ["kf"], "animationDuration": [10], "animationTimingFunction": ["linear"],
     "animationDelay": [0], "animationIterationCount": ["infinite"], "animationDirection": ["normal"], "animationFillMode": ["none"]}]],
   "ph": [[11, "placeholder", {"color": {"${'$'}css": "var(--ph)"}}]],
   "thumb": [[12, "control-thumb", {"backgroundColor": {"${'$'}css": "var(--ph)"}}]],
   "generated": [[13, "before", {"content": "\"\"", "display": "block", "width": 20, "height": 20, "animationName": ["kf"],
     "animationDuration": [10], "animationTimingFunction": ["linear"], "animationDelay": [0], "animationIterationCount": ["infinite"],
     "animationDirection": ["normal"], "animationFillMode": ["none"]}],
     [14, "after", {"content": "\"\"", "display": {"${'$'}css": "var(--visible, none)"}, "backgroundColor": {"${'$'}css": "var(--deco)"}}]],
   "cell": [[15, "", {"display": "table-cell"}]],
   "pop": [[16, "backdrop", {"display": "block", "width": 20, "height": 20, "animationName": ["kf"],
     "animationDuration": [10], "animationTimingFunction": ["linear"], "animationDelay": [0], "animationIterationCount": ["infinite"],
     "animationDirection": ["normal"], "animationFillMode": ["none"]}]]
 },
 "keyframes": {"kf": [[1, {"transform": {"${'$'}css": "translateX(var(--dist))"}}]]}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun style(v: Map<String, String>) = mapOf<String, NNValue>("style" to NNValue.Obj(v.mapValues { NNValue.Str(it.value) }))
    fun hex(v: NNStyleValue?) = v?.color?.let { c -> "#%02x%02x%02x".format(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)) } ?: "none"
    val box = d.createElement("div", style(mapOf("--dist" to "10px", "--ph" to "#ff0000", "--deco" to "#00ff00")))
    val anim = d.createElement("div", mapOf("className" to NNValue.Str("anim")))
    val ph = d.createElement("div", mapOf("className" to NNValue.Str("ph"))) // (a div: the JVM builds no field; its ::placeholder entries the same)
    val thumb = d.createElement("div", mapOf("className" to NNValue.Str("thumb")))
    val plain = d.createElement("p")
    // The host can keep its style. The ::before keyframe reads --dist only after the cascade.
    // The table cell matches the content rule but has no generated box.
    val generated = d.createElement("div", mapOf("className" to NNValue.Str("generated")))
    val cell = d.createElement("div", mapOf("className" to NNValue.Str("generated cell")))
    for (e in listOf(anim, ph, thumb, plain, generated, cell)) d.append(e, box)
    val body = d.createElement("body"); val html = d.createElement("html")
    d.append(box, body); d.append(body, html)
    d.setRoot(html); flush()
    fun lastTranslation(e: NNElement?): Float {
        val t = e?.box?.animations?.tracks?.firstOrNull() ?: return -1f
        val stride = t.samples.size / (t.count + 1)
        return t.samples[t.count * stride + 2]
    }
    val before = generated.pseudoBefore
    if (lastTranslation(before) != 30f || generated.pseudoAfter != null || cell.pseudoBefore != null)
        failures.add("initial ::before translation or unexpected generated box")
    val c0 = d.styleComputes
    d.setProps(box, style(mapOf("--dist" to "100px", "--ph" to "#0000ff", "--deco" to "#00ff00")))
    flush()
    val computes = d.styleComputes - c0
    val lastTx = lastTranslation(anim)
    val phStyle = ph.box?.style?.let { NNForms.placeholderStyle(ph, it, d) }
    val thumbStyle = thumb.box?.style?.let { s -> thumb.rules?.let { NNStyleResolver.compute(it, table = d.styles, env = d.env, state = thumb.styleState, node = thumb, parent = s, pseudo = NNElementState.controlThumb) } }
    val got = listOf("$lastTx", hex(phStyle?.get(NNProp.color)), hex(thumbStyle?.get(NNProp.backgroundColor)))
    if (got != listOf("300.0", "#0000ff", "#0000ff"))
        failures.add("var readers after the cascade: last keyframe translation (px), ::placeholder, slider thumb from the boxes' styles $got (want 300.0, #0000ff, #0000ff; the merge: 30.0, #ff0000, #ff0000)")
    if (computes != 4) failures.add("var readers after the cascade: $computes styles computed (want 4: the box, the animated element and the two part readers)")
    if (generated.pseudoBefore !== before || lastTranslation(before) != 300f || cell.pseudoBefore != null ||
        generated.style?.inheritedVars?.get("--dist") != "100px" || cell.style?.inheritedVars?.get("--dist") != "100px")
        failures.add("rebased generated hosts must keep the ::before and update its last translation to 300 px")
    // A changed variable read by ::after can create or remove it on a later update.
    val vars = mapOf("--dist" to "100px", "--ph" to "#0000ff", "--deco" to "#00ff00")
    d.setProps(box, style(vars + ("--visible" to "block")))
    flush()
    if (hex(generated.pseudoAfter?.box?.style?.get(NNProp.backgroundColor)) != "#00ff00" || cell.pseudoAfter != null)
        failures.add("variable-dependent ::after did not appear on the generated host alone")
    d.setProps(box, style(vars))
    flush()
    if (generated.pseudoAfter != null || generated.pseudoBefore !== before)
        failures.add("variable-dependent ::after removal must preserve ::before")
    // A top-layer element's ::backdrop inherits the same variables through a separate resolution step.
    d.setProps(generated, mapOf("className" to NNValue.Str("generated pop"), "popover" to NNValue.Str("manual")))
    d.topLayer.showPopover(generated)
    flush()
    val backdrop = d.topLayer.entry(generated)?.backdrop
    val initial = lastTranslation(backdrop)
    d.setProps(box, style(vars + ("--dist" to "20px")))
    flush()
    if (initial != 300f || lastTranslation(backdrop) != 60f)
        failures.add("::backdrop keyframe on a host with ::before: $initial to ${lastTranslation(backdrop)} (want 300 to 60)")
}

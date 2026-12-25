// The in-app inspector panel's text (SPEC §13.4; dev/NNInspectorText.kt, the twin of iOS's NNInspectorText): records
// (automation/NNInspect.inspect's JSON: tests/inspector-text/*.json, a synthetic one with every branch and the emulator's
// records of) rendered as runs. Each case's `<name>.txt` is the expected
// NNInspectorText.plain (links `[text](file:line:column)`, struck-through `~~…~~`); NN_UPDATE=1 rewrites them. Checks
// over every record: section order, one link per source location, struck runs = overridden declarations, inactive rules
// dimmed with their reason, `@layer` hidden, initial computed values left out.
import dev.nextnative.dev.NNInspectorSource
import dev.nextnative.dev.NNInspectorText
import dev.nextnative.dev.NNInspectorText.Font
import dev.nextnative.model.NNJSON
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, what: () -> String) { checks++; if (!ok) failures.add(what()) }

private fun rules(record: Map<String, Any?>): List<Map<String, Any?>> =
    (NNJSON.asObjectList(record["styles"]) ?: emptyList()) + (NNJSON.asObjectList(record["inherited"]) ?: emptyList()).flatMap { NNJSON.asObjectList(it["styles"]) ?: emptyList() }

/** `v` as automation/NNInspect builds it, before it is written as JSON: `line`, `column` and `nodeId` are Longs (box
 *  values stay Doubles). */
private fun native(v: Any?, key: String? = null): Any? = when (v) {
    is Map<*, *> -> v.entries.associate { it.key to native(it.value, it.key as? String) }
    is List<*> -> v.map { native(it) }
    is Double -> if (key in setOf("line", "column", "nodeId")) v.toLong() else v
    else -> v
}

@Suppress("UNCHECKED_CAST")
fun main(args: Array<String>) {
    val dir = File(args.getOrElse(0) { "inspector-text" })
    val update = System.getenv("NN_UPDATE") == "1"
    val cases = dir.listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }
    check(cases.isNotEmpty()) { "no records in $dir" }
    for (file in cases) {
        val name = file.nameWithoutExtension
        @Suppress("UNCHECKED_CAST") val record = NNJSON.parse(file.readBytes()) as Map<String, Any?>
        val runs = NNInspectorText.render(record)
        val text = NNInspectorText.plain(runs)
        // the panel renders the record as automation/NNInspect built it (whole numbers as Long, not parsed JSON's Double)
        check(NNInspectorText.plain(NNInspectorText.render(native(record) as Map<String, Any?>)) == text) { "$name: a record with Long numbers renders differently" }
        val expected = File(dir, "$name.txt")
        if (update) expected.writeText(text) else check(expected.exists() && expected.readText() == text) { "$name: the text differs from $name.txt (NN_UPDATE=1 rewrites it)" }

        // sections in iOS's order (Box model / Native only when the record has them)
        val headings = runs.filter { it.font == Font.HEADING }.map { it.text.trim() }
        val want = listOf("SOURCE", "ELEMENT", "STYLES") + (if (record["box"] != null) listOf("BOX MODEL") else emptyList()) +
            (if ((NNJSON.asObject(record["native"]) ?: emptyMap()).isNotEmpty()) listOf("NATIVE") else emptyList()) + listOf("COMPUTED")
        check(headings == want) { "$name: sections $headings, want $want" }

        // one link per source location: the JSX, each owner's defined (else its file) and rendered
        val source = NNJSON.asObject(record["source"]) ?: emptyMap()
        val locations = ArrayList<String>()
        NNInspectorSource.Location.from(source["element"])?.let { locations.add("${it.file}:${it.line}:${it.column}") }
        for (o in NNJSON.asObjectList(source["owners"]) ?: emptyList()) {
            val defined = NNInspectorSource.Location.from(o["defined"])
            if (defined != null) locations.add("${defined.file}:${defined.line}:${defined.column}") else (o["file"] as? String)?.let { locations.add("$it:1:1") }
            NNInspectorSource.Location.from(o["rendered"])?.let { locations.add("${it.file}:${it.line}:${it.column}") }
        }
        val links = runs.mapNotNull { r -> r.link?.let { "${it.file}:${it.line}:${it.column}" } }
        check(links == locations) { "$name: links $links, want $locations" }

        // struck through: exactly the overridden declarations (name and value runs)
        val overridden = rules(record).flatMap { r -> (NNJSON.asObjectList(r["declarations"]) ?: emptyList()).filter { it["overridden"] == true } }
        val struck = runs.filter { it.struck }.map { it.text.trim() }
        check(struck == overridden.flatMap { listOf("${it["name"]}:", "${it["value"]};") }) { "$name: struck $struck" }

        // inactive rules: the selector at 40 % and the reason; `@layer` never shown, other at-rules are
        val selectors = runs.filter { it.font == Font.CODE_BOLD && runs.indexOf(it).let { i -> i > 0 && runs[i - 1].text.endsWith("\n") } && it.text.startsWith("  ") && !it.text.startsWith("   ") }
        val owners = NNJSON.asObjectList(source["owners"])?.size ?: 0
        val selectorRuns = selectors.drop(owners) // the owners' names come first (Source)
        check(selectorRuns.size == rules(record).size) { "$name: ${selectorRuns.size} selector runs for ${rules(record).size} rules" }
        for ((r, run) in rules(record).zip(selectorRuns)) {
            val sel = "  " + (r["selector"] as? String ?: "")
            check(run.text == sel) { "$name: selector run ${run.text}, want $sel" }
            val matched = r["matched"] as? Boolean ?: true
            check(((run.color ushr 24) == 255) == matched) { "$name: $sel alpha ${run.color ushr 24} (matched $matched)" }
            if (!matched) (r["why"] as? String)?.let { why -> check(text.contains("    inactive: $why\n")) { "$name: no reason for $sel" } }
            for (at in NNJSON.asStringList(r["at"]) ?: emptyList()) check(text.contains("  $at\n") != at.startsWith("@layer")) { "$name: at-rule $at" }
            // iOS's alphas (UIColor.withAlphaComponent replaces the colour's alpha): at-rules 0.5, the rule's file 0.6, the
            // declarations 1 (overridden 0.5), each × 0.4 when the rule is inactive
            val a = if (matched) 1.0 else 0.4
            fun alphaOf(run: NNInspectorText.Run) = run.color ushr 24
            fun want(x: Double) = Math.round(x * 255).toInt()
            val i = runs.indexOf(run)
            val ats = (NNJSON.asStringList(r["at"]) ?: emptyList()).filter { !it.startsWith("@layer") }
            for ((k, at) in ats.withIndex()) runs[i - ats.size + k].let { check(it.text == "  $at\n" && alphaOf(it) == want(0.5 * a)) { "$name: at-rule $at alpha ${alphaOf(it)}, want ${want(0.5 * a)}" } }
            if (r["location"] != null) runs[i + 1].let { check(it.font == Font.SMALL && alphaOf(it) == want(0.6 * a)) { "$name: $sel file alpha ${alphaOf(it)}, want ${want(0.6 * a)}" } }
            val next = selectorRuns.getOrNull(selectorRuns.indexOf(run) + 1)
            val declRuns = runs.drop(i + 1).takeWhile { it !== next }.filter { it.font == Font.CODE && (it.text.startsWith("    ") || it.text.endsWith(";\n")) }
            for ((d, pair) in (NNJSON.asObjectList(r["declarations"]) ?: emptyList()).zip(declRuns.chunked(2))) {
                val da = if (d["overridden"] == true) a * 0.5 else a
                for (dr in pair) check(alphaOf(dr) == want(da)) { "$name: $sel ${d["name"]} alpha ${alphaOf(dr)}, want ${want(da)}" }
            }
        }

        // computed: [name, value] shown, [name, value, "initial"] not
        val computed = text.substringAfter("\nCOMPUTED\n")
        for (pair in NNJSON.asList(record["computed"]) ?: emptyList()) {
            val p = NNJSON.asStringList(pair) ?: continue
            check(computed.contains("  ${p[0]}: ${p[1]}\n") == (p.size == 2)) { "$name: computed ${p[0]} (${p.size})" }
        }
        println("$name: ${runs.size} runs, ${links.size} links, ${struck.size / 2} overridden, ${text.length} chars")
    }
    // the synthetic record's own cases: long attribute values cut at 80, the location's file name decoded, a library owner dimmed
    File(dir, "synthetic.json").takeIf { it.exists() }?.let {
        @Suppress("UNCHECKED_CAST") val text = NNInspectorText.plain(NNInspectorText.render(NNJSON.parse(it.readBytes()) as Map<String, Any?>))
        check(text.contains("<button class=\"inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 text-s…\" disabled onClick=\"ƒ\">")) { "synthetic: the opening tag" }
        check(text.contains("  .bg-primary  app_globals.css:3:1\n") && text.contains("    ~~color: blue;~~\n")) { "synthetic: the rule's file" }
        check(text.contains("  not in the style table: shadow-xs nn-unknown\n")) { "synthetic: unknown classes" }
        check(text.contains("  content  86.5 × 34.0 at (33.0, 101.0)\n") && text.contains("  padding  0 16 0 16.5\n")) { "synthetic: the box model" }
        check(text.contains("  clientComponent: export Button, module components/ui/button.tsx\n")) { "synthetic: native values" }
        check(text.contains("  LayoutRouter  server · library\n") && text.contains("  (debug info of the ancestor <div.card>)\n")) { "synthetic: owners" }
    }
    if (failures.isNotEmpty()) { failures.forEach { println("FAIL: $it") }; println("inspector text: ${failures.size} of $checks checks failed"); exitProcess(1) }
    println("inspector text: $checks checks passed over ${cases.size} records")
}

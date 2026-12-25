// Chrome's opacity snapshots and converted rules, shared with the Swift DOM suite.
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val rows = File(args.single()).readLines()
    val failures = mutableListOf<String>()
    for ((i, row) in rows.withIndex()) {
        val (css, target, action, expected, json) = row.split('\t')
        val d = NNDocument(NNStyleTable(json.toByteArray()), NNFonts(emptyMap(), null, "", 3f),
            NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = {}
        val names = "rabcdefgh".map { it.toString() }
        val nodes = names.associateWith { d.createElement("div", mapOf("className" to NNValue.Str(it))) }
        for ((key, parent) in names.drop(1).zip("rabbaerg".toList())) {
            d.append(nodes.getValue(key), nodes.getValue(parent.toString()))
        }
        // Match Chrome's ancestors too. A negated descendant selector can match r via body.
        val html = d.createElement("html", emptyMap())
        val body = d.createElement("body", emptyMap())
        d.append(nodes.getValue("r"), body)
        d.append(body, html)
        d.setRoot(html)
        val el = nodes.getValue(target)
        fun read(): String {
            d.flush()
            return names.filter { nodes[it]?.box?.style?.get(NNProp.opacity)?.number == 0.25 }.joinToString("").ifEmpty { "-" }
        }
        val snapshots = mutableListOf(read())
        for (value in listOf("hot", "cold", "")) {
            val on = value == "hot"
            fun child() = d.setProps(nodes.getValue("c"), mapOf("className" to NNValue.Str(if (on) "c read" else "c")))
            if (action == "reverse") child()
            val state = NNElementState.byName[action]
            when {
                state != null -> d.setState(state, on, el)
                action == "data-x" -> d.setProps(el, mapOf(action to value.takeIf { it.isNotEmpty() }?.let(NNValue::Str)))
                else -> d.setProps(el, mapOf("className" to NNValue.Str("$target $value".trimEnd())))
            }
            if (action == "split") d.flush()
            if (action == "split" || action == "batch") child()
            snapshots.add(read())
        }
        val actual = snapshots.joinToString("/")
        if (actual != expected) failures.add("selector ${i+1} $css $action got $actual expected $expected")
    }
    println("selector invalidation: ${rows.size - failures.size}/${rows.size}")
    check(failures.isEmpty()) { failures.joinToString("\n") }
}

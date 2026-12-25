// The in-app inspector panel's text (SPEC §13.4), the twin of ios/Runtime/Inspector/NNInspectorText.swift: an
// inspection record (automation/NNInspect.inspect) as styled runs, sources as links (dev/NNInspectorPanel opens them in
// the editor through the companion). Plain Kotlin (no android.*): the JVM suite renders records with it
// (tests/kotlin/InspectorTextTests.kt); the panel turns the runs into spans. Debug builds only.

package dev.nextnative.dev

import dev.nextnative.model.NNJSON
import java.util.Locale

object NNInspectorText {
    enum class Font { CODE, CODE_BOLD, SMALL, HEADING }

    /** `color`: ARGB. */
    class Run(val text: String, val font: Font, val color: Int, val link: NNInspectorSource.Location? = null, val struck: Boolean = false)

    private fun argb(a: Double, r: Int, g: Int, b: Int) = (Math.round(a * 255).toInt() shl 24) or (r shl 16) or (g shl 8) or b
    /** `c` with alpha `a` (replaced, not multiplied: UIColor.withAlphaComponent). */
    private fun alpha(c: Int, a: Double) = argb(a, (c shr 16) and 0xFF, (c shr 8) and 0xFF, c and 0xFF)
    private val white = argb(1.0, 255, 255, 255)
    private val dim = argb(0.5, 255, 255, 255)
    private val propertyColor = argb(1.0, 115, 199, 255)
    private val valueColor = argb(0.9, 255, 255, 255)
    private val selectorColor = argb(1.0, 255, 199, 128)
    private val linkColor = argb(1.0, 140, 191, 255)
    private val orange = argb(1.0, 255, 159, 10) // UIKit's systemOrange, dark
    private val yellow = argb(0.8, 255, 214, 10) // systemYellow, dark

    fun render(record: Map<String, Any?>): List<Run> {
        val out = ArrayList<Run>()
        fun add(text: String, font: Font, color: Int, struck: Boolean = false) { out.add(Run(text, font, color, struck = struck)) }
        fun section(title: String) = add("\n" + title.uppercase(Locale.ROOT) + "\n", Font.HEADING, dim)
        fun link(l: NNInspectorSource.Location, text: String? = null) = out.add(Run(text ?: "${l.file}:${l.line}:${l.column}", Font.CODE, linkColor, l))
        fun labelled(label: String, l: NNInspectorSource.Location, text: String? = null) { add(label, Font.SMALL, dim); link(l, text); add("\n", Font.SMALL, dim) }

        // Source: the JSX, then the owners from the nearest component out
        val source = NNJSON.asObject(record["source"]) ?: emptyMap()
        section("Source")
        NNInspectorSource.Location.from(source["element"])?.let { labelled("  JSX  ", it) }
        for (owner in NNJSON.asObjectList(source["owners"]) ?: emptyList()) {
            val library = owner["library"] == true
            add("  " + (owner["name"] as? String ?: "?"), Font.CODE_BOLD, if (library) dim else white)
            add("  " + (if (owner["env"] == "Client") "client" else "server") + (if (library) " · library" else "") + "\n", Font.SMALL, dim)
            val defined = NNInspectorSource.Location.from(owner["defined"])
            val file = owner["file"] as? String
            if (defined != null) labelled("     defined  ", defined)
            else if (file != null) labelled("     file  ", NNInspectorSource.Location(file, 1, 1), file)
            NNInspectorSource.Location.from(owner["rendered"])?.let { labelled("     rendered at  ", it) }
        }
        (source["from"] as? String)?.let { add("  (debug info of the ancestor $it)\n", Font.SMALL, dim) }
        for (note in NNJSON.asStringList(source["notes"]) ?: emptyList()) add("  $note\n", Font.SMALL, dim)

        // Element
        val element = NNJSON.asObject(record["element"]) ?: emptyMap()
        section("Element")
        add("  " + openingTag(element) + "\n", Font.CODE, valueColor)
        add("  ${element["renderedBy"] as? String ?: ""}\n", Font.SMALL, dim)
        NNJSON.asStringList(element["unknownClasses"])?.let { add("  not in the style table: " + it.joinToString(" ") + "\n", Font.SMALL, orange) }

        // Styles, highest precedence first
        section("Styles")
        for (rule in NNJSON.asObjectList(record["styles"]) ?: emptyList()) rule(rule, out)
        for (inherited in NNJSON.asObjectList(record["inherited"]) ?: emptyList()) {
            add("\n  Inherited from ${inherited["from"] as? String ?: ""}\n", Font.SMALL, dim)
            for (rule in NNJSON.asObjectList(inherited["styles"]) ?: emptyList()) rule(rule, out)
        }

        // Box model
        NNJSON.asObject(record["box"])?.let { box ->
            section("Box model")
            fun edges(key: String) = (NNJSON.asDoubleList(box[key]) ?: emptyList()).joinToString(" ") { number(it) }
            val c = NNJSON.asDoubleList(box["content"])?.takeIf { it.size == 4 } ?: listOf(0.0, 0.0, 0.0, 0.0)
            add("  margin   ${edges("margins")}\n  border   ${edges("borders")}\n  padding  ${edges("paddings")}\n", Font.CODE, valueColor)
            add(String.format(Locale.ROOT, "  content  %.1f × %.1f at (%.1f, %.1f)\n", c[2], c[3], c[0], c[1]), Font.CODE, valueColor)
        }

        // Native decisions
        NNJSON.asObject(record["native"])?.takeIf { it.isNotEmpty() }?.let { native ->
            section("Native")
            for ((k, v) in native.toSortedMap()) { add("  $k: ", Font.CODE, propertyColor); add(describe(v) + "\n", Font.CODE, valueColor) }
        }

        // Computed: what differs from the initial value (initial ones are [name, value, "initial"])
        section("Computed")
        for (pair in NNJSON.asList(record["computed"]) ?: emptyList()) {
            val p = NNJSON.asStringList(pair)?.takeIf { it.size == 2 } ?: continue
            add("  ${p[0]}: ", Font.CODE, propertyColor)
            add(p[1] + "\n", Font.CODE, valueColor)
        }
        return out
    }

    private fun rule(rule: Map<String, Any?>, out: MutableList<Run>) {
        val matched = rule["matched"] as? Boolean ?: true
        val a = if (matched) 1.0 else 0.4
        fun add(text: String, font: Font, color: Int, struck: Boolean = false) { out.add(Run(text, font, color, struck = struck)) }
        add("\n", Font.CODE, dim)
        for (at in NNJSON.asStringList(rule["at"]) ?: emptyList()) if (!at.startsWith("@layer")) add("  $at\n", Font.CODE, alpha(dim, 0.5 * a))
        add("  " + (rule["selector"] as? String ?: ""), Font.CODE_BOLD, alpha(selectorColor, a))
        (rule["location"] as? String)?.let { location ->
            val file = decode(location.substringAfterLast('/')).replace("[root-of-the-server]__", "")
            add("  $file", Font.SMALL, alpha(dim, 0.6 * a))
        }
        if (rule["origin"] == "user-agent") add("  user agent", Font.SMALL, dim)
        add("\n", Font.SMALL, dim)
        if (!matched) (rule["why"] as? String)?.let { add("    inactive: $it\n", Font.SMALL, yellow) }
        for (decl in NNJSON.asObjectList(rule["declarations"]) ?: emptyList()) {
            val overridden = decl["overridden"] == true
            val da = if (overridden) a * 0.5 else a
            add("    ${decl["name"] as? String ?: ""}: ", Font.CODE, alpha(propertyColor, da), overridden)
            add("${decl["value"] as? String ?: ""};\n", Font.CODE, alpha(valueColor, da), overridden)
        }
    }

    /** The element's opening tag as DevTools shows it (long values cut at 80 characters). */
    fun openingTag(element: Map<String, Any?>): String {
        val attrs = NNJSON.asStringList(element["attributes"]) ?: emptyList()
        val pairs = (0 until attrs.size - 1 step 2).map { i ->
            val v = attrs[i + 1]
            if (v.isEmpty()) attrs[i] else "${attrs[i]}=\"${if (v.length > 80) v.take(77) + "…" else v}\""
        }
        return "<" + (listOf(element["tag"] as? String ?: "?") + pairs).joinToString(" ") + ">"
    }

    /** The runs' text, links as `[text](file:line:column)` and struck-through runs as `~~text~~` (tests, agents). */
    fun plain(runs: List<Run>): String {
        val out = StringBuilder()
        var struck = StringBuilder()
        fun flush() {
            if (struck.isEmpty()) return
            val t = struck.toString()
            val body = t.trim()
            out.append(t.substring(0, t.length - t.trimStart().length)).append("~~").append(body).append("~~").append(t.substring(t.trimEnd().length))
            struck = StringBuilder()
        }
        for (r in runs) {
            if (r.struck) { struck.append(r.text); continue }
            flush()
            out.append(if (r.link != null) "[${r.text}](${r.link.file}:${r.link.line}:${r.link.column})" else r.text)
        }
        flush()
        return out.toString()
    }

    private fun number(n: Double) = if (n == Math.rint(n) && Math.abs(n) < 1e15) n.toLong().toString() else n.toString()

    private fun describe(v: Any?): String = when (v) {
        is String -> v
        is Double -> number(v)
        is Map<*, *> -> v.entries.map { it.key.toString() to it.value }.sortedBy { it.first }.joinToString(", ") { "${it.first} ${describe(it.second)}" }
        is List<*> -> v.joinToString(", ") { describe(it) }
        else -> v.toString()
    }

    /** `%xx` escapes (not `+`: file names keep it). */
    private fun decode(s: String): String = try { java.net.URLDecoder.decode(s.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { s }
}

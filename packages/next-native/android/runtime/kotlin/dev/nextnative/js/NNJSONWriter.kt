// JSON text for values crossing into JS (props, native module results; moved out of NNIslandScreen.kt so the module
// registry's JVM test compiles without the screen).

package dev.nextnative.js

/** JSON text embedded as is by NNJSONWriter (plain data a payload kept as text). */
class NNRawJSON(val text: String)

/** JSON text of NNJSON-style values (maps, lists, strings, numbers, booleans, null) for props crossing into JS. */
object NNJSONWriter {
    fun write(v: Any?): String = StringBuilder().also { write(it, v) }.toString()

    fun write(sb: StringBuilder, v: Any?) {
        when (v) {
            null -> sb.append("null")
            is NNRawJSON -> sb.append(v.text)
            is Boolean -> sb.append(if (v) "true" else "false")
            is Double -> number(sb, v)
            is Float -> number(sb, v.toDouble())
            is Number -> sb.append(v.toLong())
            is String -> string(sb, v)
            is Map<*, *> -> {
                sb.append('{')
                var first = true
                for ((k, x) in v) {
                    if (!first) sb.append(',')
                    first = false
                    string(sb, k.toString()); sb.append(':'); write(sb, x)
                }
                sb.append('}')
            }
            is List<*> -> {
                sb.append('[')
                for ((i, x) in v.withIndex()) { if (i > 0) sb.append(','); write(sb, x) }
                sb.append(']')
            }
            is Array<*> -> write(sb, v.toList())
            else -> string(sb, v.toString())
        }
    }

    private fun number(sb: StringBuilder, d: Double) {
        if (d.isNaN() || d.isInfinite()) sb.append("null")
        else if (d == Math.rint(d) && Math.abs(d) < 1e15) sb.append(d.toLong())
        else sb.append(dev.nextnative.model.NNSwift.description(d))
    }

    private fun string(sb: StringBuilder, s: String) {
        sb.append('"')
        for (c in s) {
            when {
                c == '"' -> sb.append("\\\"")
                c == '\\' -> sb.append("\\\\")
                c == '\n' -> sb.append("\\n")
                c == '\r' -> sb.append("\\r")
                c == '\t' -> sb.append("\\t")
                c < ' ' || c == ' ' || c == ' ' -> sb.append(String.format("\\u%04x", c.code))
                else -> sb.append(c)
            }
        }
        sb.append('"')
    }
}

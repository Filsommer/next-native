// Port of ios/Runtime/Flight/FlightJSON.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNNode
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue

/** JSON in the reference parser's output shape (`{"t":"el",…}`, tagged values as `{"$type","value"}`),
 *  serialized canonically: sorted keys, JavaScript number and string formatting, so equal trees give equal
 *  text. Encodes the JSON inside `Tagged("Map"|"Set"|…, json)` values; also handy for debug dumps, tests and the golden
 *  dumps that hold the Swift and Kotlin ports together. */
internal sealed class FlightJSON {
    object Null : FlightJSON()
    class Bool(val value: Boolean) : FlightJSON()
    class Number(val value: Double) : FlightJSON()
    class Str(val value: String) : FlightJSON()
    class Arr(val items: List<FlightJSON>) : FlightJSON()
    class Obj(val members: Map<String, FlightJSON>) : FlightJSON()

    val text: String get() {
        val out = StringBuilder()
        write(out)
        return out.toString()
    }

    fun write(out: StringBuilder) {
        when (this) {
            Null -> out.append("null")
            is Bool -> out.append(if (value) "true" else "false")
            is Number -> out.append(if (!value.isNaN() && !value.isInfinite()) numberString(value) else "null")
            is Str -> writeString(value, out)
            is Arr -> {
                out.append('[')
                for ((i, item) in items.withIndex()) {
                    if (i > 0) out.append(',')
                    item.write(out)
                }
                out.append(']')
            }
            is Obj -> {
                out.append('{')
                // JavaScript sorts strings by UTF-16 code units (Kotlin's String order).
                for ((i, key) in members.keys.sorted().withIndex()) {
                    if (i > 0) out.append(',')
                    writeString(key, out)
                    out.append(':')
                    members[key]!!.write(out)
                }
                out.append('}')
            }
        }
    }

    companion object {
        fun string(s: String) = Str(s)
        fun strings(a: List<String>) = Arr(a.map { Str(it) })

        /** `String(n)` as JavaScript prints it (ECMAScript Number::toString over the shortest round-trip digits). */
        fun numberString(n: Double): String {
            if (n.isNaN()) return "NaN"
            if (n.isInfinite()) return if (n < 0) "-Infinity" else "Infinity"
            if (n == 0.0) return "0"
            if (n == NNSwift.rounded(n) && Math.abs(n) < 1e15) return n.toLong().toString()
            val (d, point) = NNSwift.shortestDigits(n)
            val k = d.length
            val text = when {
                k <= point && point <= 21 -> d + "0".repeat(point - k)
                0 < point && point <= 21 -> d.substring(0, point) + "." + d.substring(point)
                -6 < point && point <= 0 -> "0." + "0".repeat(-point) + d
                else -> {
                    val e = point - 1
                    d.substring(0, 1) + (if (k > 1) "." + d.substring(1) else "") + (if (e < 0) "e-" else "e+") + Math.abs(e)
                }
            }
            return if (n < 0) "-$text" else text
        }

        private val hex = "0123456789abcdef"

        fun writeString(s: String, out: StringBuilder) {
            out.append('"')
            for (c in s) {
                when (c) {
                    '"' -> out.append("\\\"")
                    '\\' -> out.append("\\\\")
                    '\u0008' -> out.append("\\b")
                    '\u000C' -> out.append("\\f")
                    '\n' -> out.append("\\n")
                    '\r' -> out.append("\\r")
                    '\t' -> out.append("\\t")
                    else -> if (c.code < 0x20) {
                        out.append("\\u00").append(hex[c.code shr 4]).append(hex[c.code and 15])
                    } else {
                        out.append(c)
                    }
                }
            }
            out.append('"')
        }
    }
}

/** `Tagged(type, text)` of plain data kept as its JSON text (FlightTreeBuilder.JSON_LIST_MINIMUM; Swift NNValue.jsonType). */
internal const val JSON_TYPE = "JSON"

/** Port of FlightTreeBuilder.jsonListMinimum (Swift): from this many items a list of plain data in a user client
 *  component's props stays JSON text. */
internal const val JSON_LIST_MINIMUM = 256

/** Port of FlightJSON.plainText (Swift): `value` as JSON text if it is plain data (null, booleans, numbers, strings,
 *  arrays and objects of them), else null. */
internal fun plainText(value: FlightValue): String? {
    val out = StringBuilder()
    return if (writePlain(value, out)) out.toString() else null
}

private fun writePlain(v: FlightValue, out: StringBuilder): Boolean {
    when (v) {
        FlightValue.Null -> out.append("null")
        is FlightValue.Bool -> out.append(if (v.value) "true" else "false")
        is FlightValue.Number -> {
            if (v.value.isNaN() || v.value.isInfinite()) return false
            out.append(FlightJSON.numberString(v.value))
        }
        is FlightValue.Str -> FlightJSON.writeString(v.value, out)
        is FlightValue.Arr -> {
            out.append('[')
            for ((i, item) in v.items.withIndex()) {
                if (i > 0) out.append(',')
                if (!writePlain(item, out)) return false
            }
            out.append(']')
        }
        is FlightValue.Obj -> {
            out.append('{')
            var first = true
            for ((key, member) in v.members) {
                if (!first) out.append(',')
                first = false
                FlightJSON.writeString(key, out)
                out.append(':')
                if (!writePlain(member, out)) return false
            }
            out.append('}')
        }
        else -> return false // undefined, elements, references, tagged values
    }
    return true
}

/** Plain data kept as JSON text, read back (the golden dumps write it as it was parsed). */
private fun materializedJSON(text: String): FlightJSON {
    val bytes = text.toByteArray(Charsets.UTF_8)
    fun plain(v: FlightValue): FlightJSON = when (v) {
        is FlightValue.Bool -> FlightJSON.Bool(v.value)
        is FlightValue.Number -> FlightJSON.Number(v.value)
        is FlightValue.Str -> FlightJSON.Str(v.value)
        is FlightValue.Arr -> FlightJSON.Arr(v.items.map { plain(it) })
        is FlightValue.Obj -> FlightJSON.Obj(v.members.mapValues { plain(it.value) })
        else -> FlightJSON.Null
    }
    return plain(FlightJSONReader.parse(ByteSlice(bytes, 0, bytes.size), false))
}

internal val NNValue.flightJSON: FlightJSON
    get() = when (this) {
        NNValue.Null, NNValue.Undefined -> FlightJSON.Null // undefined only survives inside arrays, where JSON has null
        is NNValue.Bool -> FlightJSON.Bool(value)
        is NNValue.Number -> FlightJSON.Number(value)
        is NNValue.Str -> FlightJSON.Str(value)
        is NNValue.Arr -> FlightJSON.Arr(items.map { it.flightJSON })
        is NNValue.Obj -> FlightJSON.Obj(members.mapValues { it.value.flightJSON })
        is NNValue.Nodes -> FlightJSON.Obj(mapOf("\$type" to FlightJSON.Str("Nodes"), "nodes" to nodesFlightJSON(nodes)))
        is NNValue.Tagged -> if (type == JSON_TYPE) materializedJSON(value)
            else FlightJSON.Obj(mapOf("\$type" to FlightJSON.Str(type), "value" to FlightJSON.Str(value)))
    }

/** Lazy rows are written as the nodes they stand for, so the JSON matches an eager parse. */
internal val NNNode.flightJSON: FlightJSON
    get() = when (this) {
        is NNNode.Element -> {
            val o = linkedMapOf<String, FlightJSON>("t" to FlightJSON.Str("el"), "tag" to FlightJSON.Str(tag),
                "props" to propsFlightJSON(props), "children" to nodesFlightJSON(children))
            if (key != null) o["key"] = FlightJSON.Str(key)
            FlightJSON.Obj(o)
        }
        is NNNode.Text -> FlightJSON.Obj(mapOf("t" to FlightJSON.Str("text"), "v" to FlightJSON.Str(value)))
        is NNNode.Client -> {
            val o = linkedMapOf("t" to FlightJSON.Str("client"), "id" to FlightJSON.Str(ref.id), "export" to FlightJSON.Str(ref.exportName),
                "modulePath" to (ref.modulePath?.let { FlightJSON.Str(it) } ?: FlightJSON.Null),
                "props" to propsFlightJSON(props), "children" to nodesFlightJSON(children))
            if (ref.builtin != null) o["builtin"] = FlightJSON.Str(ref.builtin)
            if (key != null) o["key"] = FlightJSON.Str(key)
            FlightJSON.Obj(o)
        }
        is NNNode.Suspense -> FlightJSON.Obj(mapOf("t" to FlightJSON.Str("suspense"), "fallback" to nodesFlightJSON(fallback),
            "children" to nodesFlightJSON(children)))
        is NNNode.LazyRows -> nodesFlightJSON(rows.nodes)
        is NNNode.Pending -> FlightJSON.Obj(mapOf("t" to FlightJSON.Str("pending"), "chunk" to FlightJSON.Str(chunk)))
        is NNNode.Error -> {
            val o = linkedMapOf<String, FlightJSON>("t" to FlightJSON.Str("error"), "chunk" to FlightJSON.Str(chunk))
            if (digest != null) o["digest"] = FlightJSON.Str(digest)
            if (message != null) o["message"] = FlightJSON.Str(message)
            FlightJSON.Obj(o)
        }
        is NNNode.Redirect -> FlightJSON.Obj(mapOf("t" to FlightJSON.Str("redirect"), "url" to FlightJSON.Str(url),
            "mode" to FlightJSON.Str(mode), "status" to FlightJSON.Number(status.toDouble())))
    }

private fun propsFlightJSON(props: Map<String, NNValue>): FlightJSON = FlightJSON.Obj(props.mapValues { it.value.flightJSON })

internal fun nodesFlightJSON(nodes: List<NNNode>): FlightJSON =
    FlightJSON.Arr(nodes.flatMap { node -> if (node is NNNode.LazyRows) node.rows.nodes.map { it.flightJSON } else listOf(node.flightJSON) })

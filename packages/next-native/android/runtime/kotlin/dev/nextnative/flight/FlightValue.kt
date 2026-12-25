// Port of ios/Runtime/Flight/FlightValue.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNSwift

/** A range of a byte array: the Swift port's `ArraySlice<UInt8>` (row bodies stay slices of the fed buffers). */
internal class ByteSlice(@JvmField val array: ByteArray, @JvmField val start: Int, @JvmField val end: Int) {
    val count: Int get() = end - start
    val isEmpty: Boolean get() = end <= start
    operator fun get(i: Int): Int = array[start + i].toInt() and 0xFF
    fun first(): Int? = if (isEmpty) null else get(0)
    fun dropFirst(n: Int = 1): ByteSlice = ByteSlice(array, minOf(start + n, end), end)
    fun toByteArray(): ByteArray = array.copyOfRange(start, end)
    /** `String(decoding: bytes, as: UTF8.self)`: malformed sequences become U+FFFD. */
    fun decodeUTF8(): String = String(array, start, count, Charsets.UTF_8)

    companion object {
        val empty = ByteSlice(ByteArray(0), 0, 0)
        fun of(bytes: ByteArray) = ByteSlice(bytes, 0, bytes.size)
    }
}

/** A Flight model value: JSON with React's `$`-string encodings revived (port of `parseModelString` and
 *  `reviveModel`). References stay unresolved until the tree builder reaches them, because rows arrive out of
 *  order and dev payloads point at debug rows that never arrive. */
internal sealed class FlightValue {
    object Null : FlightValue()
    object Undefined : FlightValue()
    class Bool private constructor(@JvmField val value: Boolean) : FlightValue() {
        companion object {
            val TRUE = Bool(true)
            val FALSE = Bool(false)
            fun of(v: Boolean) = if (v) TRUE else FALSE
        }
    }
    class Number(@JvmField val value: Double) : FlightValue()
    class Str(@JvmField val value: String) : FlightValue()
    class Arr(@JvmField val items: List<FlightValue>) : FlightValue()
    class Obj(@JvmField val members: Map<String, FlightValue>) : FlightValue()
    /** `["$", type, key, props]`; dev's debug slots 4–6 are read but never resolved. */
    class Element(@JvmField val type: FlightValue, @JvmField val key: String?, @JvmField val props: Map<String, FlightValue>) : FlightValue()
    class Ref(@JvmField val ref: FlightRef) : FlightValue()
    class Symbol(@JvmField val name: String) : FlightValue()
    /** Date, BigInt, Number (`Infinity`, `-Infinity`, `NaN`, `-0`), Function, TemporaryRef, Omitted. */
    class Tagged(@JvmField val type: String, @JvmField val value: String) : FlightValue()
    // Only produced when a chunk is resolved:
    class ClientModule(@JvmField val module: FlightModule) : FlightValue()
    object Stream : FlightValue()
    class Binary(@JvmField val tag: Int) : FlightValue()

    val stringValue: String? get() = (this as? Str)?.value

    val isNullish: Boolean get() = this === Null || this === Undefined

    /** A long list of plain data the reader kept as its JSON text ([FlightJSONReader]'s plainListText) as values. */
    val listValues: FlightValue get() {
        if (this !is Tagged || type != JSON_TYPE) return this
        val bytes = value.toByteArray(Charsets.UTF_8)
        return try { FlightJSONReader.parse(ByteSlice(bytes, 0, bytes.size), false) } catch (e: FlightJSONReader.SyntaxError) { this }
    }

    /** One step of a `$<id>:<key>:<key>…` property path (`props` works on elements, indices on arrays; a list kept as
     *  text is built by [FlightChunkTable.deref], once). */
    fun member(key: String): FlightValue = when (this) {
        is Obj -> members[key] ?: Undefined
        is Arr -> NNSwift.int(key)?.let { if (it >= 0 && it < items.size) items[it.toInt()] else null } ?: Undefined
        is Element -> when (key) {
            "type" -> type
            "key" -> this.key?.let { Str(it) } ?: Null
            "props" -> Obj(props)
            else -> Undefined
        }
        else -> Undefined
    }

    /** JavaScript `String(value)` for the scalar cases payloads use in hrefs, meta content and keys. */
    val jsString: String get() = when (this) {
        is Str -> value
        is Number -> FlightJSON.numberString(value)
        is Bool -> if (value) "true" else "false"
        Null -> "null"
        Undefined -> "undefined"
        is Arr -> items.joinToString(",") { if (it.isNullish) "" else it.jsString }
        else -> "[object Object]"
    }

    companion object {
        /** Port of React 19.2/19.3's `parseModelString`, including the dev-only encodings. */
        fun revive(s: String): FlightValue {
            if (s.length <= 1 || s[0] != '$') return Str(s) // includes the "$" marker
            val rest = s.substring(2)
            return when (s[1]) {
                '$' -> Str(s.substring(1)) // escaped literal "$…"
                'L' -> ref(FlightRef.Kind.LAZY, rest) // lazy node, may arrive later
                '@' -> ref(FlightRef.Kind.PROMISE, rest) // promise (use(), metadata outlet)
                'w' -> ref(FlightRef.Kind.PROMISE, rest) // 19.3 experimental channel: weak promise
                'S' -> Symbol(rest) // react.fragment, react.suspense, …
                'h' -> ref(FlightRef.Kind.SERVER, rest) // server reference → row {id, bound}
                'H' -> ref(FlightRef.Kind.SERVER, rest) // 19.3 experimental channel: server object reference → row {id}
                'T' -> Tagged("TemporaryRef", rest)
                'Q' -> ref(FlightRef.Kind.MAP, rest) // row = [[k, v], …]
                'W' -> ref(FlightRef.Kind.SET, rest) // row = [v, …]
                'B' -> ref(FlightRef.Kind.BLOB, rest)
                'K' -> ref(FlightRef.Kind.FORM_DATA, rest)
                'i' -> ref(FlightRef.Kind.ITERATOR, rest)
                'Z' -> if (rest.isEmpty()) Tagged("Omitted", "error") else ref(FlightRef.Kind.ERROR, rest)
                'I' -> Tagged("Number", "Infinity")
                '-' -> Tagged("Number", if (s == "$-0") "-0" else "-Infinity")
                'N' -> Tagged("Number", "NaN")
                'u' -> Undefined // "$undefined"
                'D' -> Tagged("Date", rest)
                'n' -> Tagged("BigInt", rest)
                'P' -> ref(FlightRef.Kind.DEBUG, rest) // dev: class instance (debug info)
                'E' -> Tagged("Function", rest) // dev: function source, never evaluated
                'Y' -> Tagged("Omitted", rest) // dev: omitted debug object
                else -> ref(FlightRef.Kind.MODEL, s.substring(1)) // "$<hex>[:key:key…]"
            }
        }

        /** `<hex>[:key:key…]` */
        private fun ref(kind: FlightRef.Kind, s: String): FlightValue {
            val colon = s.indexOf(':')
            val id = NNSwift.int(if (colon < 0) s else s.substring(0, colon), 16) ?: -1L
            val path = if (colon < 0) emptyList() else s.substring(colon + 1).split(':')
            return Ref(FlightRef(kind, id, path))
        }
    }
}

internal class FlightRef(@JvmField val kind: Kind, @JvmField val id: Long, @JvmField val path: List<String>) {
    enum class Kind { LAZY, PROMISE, MODEL, MAP, SET, SERVER, ITERATOR, BLOB, FORM_DATA, ERROR, DEBUG }
}

/** An `I` row (`[id, chunkUrls, exportName, async?]`). Chunk URLs are irrelevant natively. */
internal class FlightModule(@JvmField val id: String, @JvmField val exportName: String) {
    val key: String get() = "$id#$exportName"
}

// A Server Action as a Flight payload carries it (`$h` row → `Tagged("ServerAction" | "BoundServerAction")`,
// FlightTreeBuilder), the port of ios/Runtime/Forms/NNServerReference.swift: what a `<form action={…}>` posts without
// JavaScript, and what an island prop becomes.

package dev.nextnative.forms

import dev.nextnative.flight.FlightJSON
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue

class NNServerReference private constructor(val id: String, /** Bound arguments as JSON in React's reply encoding. */ val bound: String?) {
    override fun equals(other: Any?) = other is NNServerReference && other.id == id && other.bound == bound
    override fun hashCode() = id.hashCode() * 31 + (bound?.hashCode() ?: 0)

    /** `{"$nnAction": id, "bound": […]}` for islands.js. */
    val islandProp: Map<String, Any?>
        get() {
            val prop = LinkedHashMap<String, Any?>()
            prop["\$nnAction"] = id
            if (bound != null) try { prop["bound"] = NNJSON.parse(bound) } catch (e: Exception) {}
            return prop
        }

    /** Next's server-reference-info mask: 00 is an action with no used arguments (iOS twin). */
    val clickRequest: String?
        get() = if (bound == null && id.length == 42 && id.startsWith("00") && id.all { it in '0'..'9' || it in 'a'..'f' })
            """{"id":"$id","body":"[]"}""" else null

    /** The hidden fields React DOM renders into such a form for submission without JavaScript (react-server-dom's
     *  `defaultEncodeFormAction`): `$ACTION_ID_<id>`, or `$ACTION_REF_<prefix>` plus the encodeReply parts of
     *  `{id, bound}` (the bound array is an outlined promise, part 1). Next checks that the descriptor starts with
     *  `{"id":"`, so the key order is React's, not sorted. */
    fun formFields(prefix: String): List<Pair<String, String>> {
        val b = bound ?: return listOf("\$ACTION_ID_$id" to "")
        val ref = "{\"id\":" + FlightJSON.string(id).text + ",\"bound\":\"\$@1\"}"
        return listOf("\$ACTION_REF_$prefix" to "", "\$ACTION_$prefix:0" to ref, "\$ACTION_$prefix:1" to b)
    }

    companion object {
        fun from(value: NNValue?): NNServerReference? {
            val t = value as? NNValue.Tagged ?: return null
            return when (t.type) {
                "ServerAction" -> NNServerReference(t.value, null)
                "BoundServerAction" -> {
                    val nl = t.value.indexOf('\n')
                    if (nl < 0) null else NNServerReference(t.value.substring(0, nl), t.value.substring(nl + 1))
                }
                else -> null
            }
        }
    }
}

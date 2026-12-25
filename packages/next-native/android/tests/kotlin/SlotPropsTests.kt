// asChild over server children (model/NNSlotProps.kt): the props a JS nn-slot lends to its one server element, over the
// vectors ios/Tests/DOM reads too (src/compiler/test-fixtures/slot-props.json: checked against Radix's Slot).
import dev.nextnative.model.*
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0

private fun value(x: Any?): NNValue = when (x) {
    is String -> NNValue.Str(x)
    is Boolean -> NNValue.Bool(x)
    is Number -> NNValue.Number(x.toDouble())
    is Map<*, *> -> NNValue.Obj(LinkedHashMap<String, NNValue>().also { m -> for ((k, v) in x) m[k as String] = value(v) })
    else -> NNValue.Null
}

private fun obj(x: Any?): Map<String, NNValue> = (value(x) as NNValue.Obj).members

fun main(args: Array<String>) {
    @Suppress("UNCHECKED_CAST")
    val v = NNJSON.parse(File(args[0]).readBytes()) as Map<String, Any?>
    for (c in v["cases"] as List<*>) {
        c as Map<*, *>
        val got = NNSlotProps.merge(obj(c["slot"]), obj(c["child"]))
        val want = obj(c["merged"])
        checks++
        if (got != want || got.keys.toList() != (c["keys"] as List<*>) || got["style"]?.obj?.keys?.toList() != want["style"]?.obj?.keys?.toList()) {
            failures.add("${c["name"]}: $got")
        }
    }
    for (k in listOf("slot", "\$events", "\$nnDebug")) { checks++; if (NNSlotProps.lendable(k)) failures.add("$k is the slot's own") }
    // slot-child-refs: the part markers go with the clone (a popover anchors to the server trigger)
    for (k in listOf("className", "style", "data-state", "aria-expanded", "href", "\$nnTrigger", "\$nnPart")) { checks++; if (!NNSlotProps.lendable(k)) failures.add("$k is lent") }
    failures.forEach { println("FAIL: $it") }
    println("slot props: ${checks - failures.size}/$checks")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

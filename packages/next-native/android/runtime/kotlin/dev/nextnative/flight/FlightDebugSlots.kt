// Port of ios/Runtime/Flight/FlightDebugSlots.swift (lockstep:).

package dev.nextnative.flight

/** The dev inspector's hook into dev payloads (SPEC §13). A dev element tuple is
 *  `["$", type, key, props, owner, stack, validated]`: `owner` references the ReactComponentInfo row of the server
 *  component that created the element, `stack` the row with its creation stack. Next 16 sends those rows on React's
 *  debug channel (its HMR socket), not in the payload. A parser made with `debugRequest` keeps them as
 *  `props["$nnDebug"] = {r: request id, o: owner row, s: stack row}` (hex row ids), which the inspector resolves against
 *  that request's debug rows. Off by default: release and prod payloads (4-slot tuples) never reach this. */
internal object FlightDebugSlots {
    const val key = "\$nnDebug"

    /** `props` as JS gets them (an island's, an element's in a prop, a web island's server children): without the
     *  inspector's slots, which stay native (iOS moves an island's onto its element; Android's stay in the island's
     *  props). React would set them on a web island's DOM element ("Invalid attribute name: `$nnDebug`"). Props
     *  without them (release, prod) come back as they are. */
    fun forJS(props: Map<String, dev.nextnative.model.NNValue>): Map<String, dev.nextnative.model.NNValue> =
        if (props.containsKey(key)) props - key else props

    fun prop(slots: List<FlightValue>, request: String): FlightValue? {
        fun row(v: FlightValue?): FlightValue? {
            val r = (v as? FlightValue.Ref)?.ref ?: return null
            if (r.kind != FlightRef.Kind.MODEL || r.path.isNotEmpty() || r.id < 0) return null
            return FlightValue.Str(java.lang.Long.toString(r.id, 16))
        }
        val o = LinkedHashMap<String, FlightValue>()
        row(slots.firstOrNull())?.let { o["o"] = it }
        row(slots.drop(1).firstOrNull())?.let { o["s"] = it }
        if (o.isEmpty()) return null
        o["r"] = FlightValue.Str(request)
        return FlightValue.Obj(o)
    }
}

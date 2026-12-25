// Canonical JSON of route payloads (the reference parser's normalized output, see make-reference.ts), shared by the
// Flight harness and the golden-dump writer: the port of ios/Tests/Flight/main.swift's `canonical`, which
// ios/Tests/Golden/main.swift repeats.

import dev.nextnative.flight.FlightJSON
import dev.nextnative.flight.flightJSON
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteTree

internal object Canonical {
    private val kinds = mapOf(NNRoutePayload.Kind.INITIAL to "initial", NNRoutePayload.Kind.NAVIGATION to "navigation",
        NNRoutePayload.Kind.SEGMENT_PREFETCH to "segment-prefetch", NNRoutePayload.Kind.TREE_PREFETCH to "tree-prefetch",
        NNRoutePayload.Kind.UNKNOWN to "unknown")

    fun payload(p: NNRoutePayload): String = payloadJSON(p).text

    /** The payload in the reference parser's JSON shape (see make-reference.ts `normalize`). */
    fun payloadJSON(p: NNRoutePayload): FlightJSON {
        val metadata = linkedMapOf<String, FlightJSON>("icons" to FlightJSON.strings(p.metadata.icons),
            "other" to FlightJSON.Obj(p.metadata.other.mapValues { FlightJSON.Str(it.value) }))
        p.metadata.title?.let { metadata["title"] = FlightJSON.Str(it) }
        p.metadata.description?.let { metadata["description"] = FlightJSON.Str(it) }
        p.metadata.viewport?.let { metadata["viewport"] = FlightJSON.Str(it) }
        val o = linkedMapOf(
            "kind" to FlightJSON.Str(kinds[p.kind]!!),
            "tree" to FlightJSON.Arr(p.tree.map { it.flightJSON }),
            "metadata" to FlightJSON.Obj(metadata),
            "resources" to FlightJSON.Obj(mapOf("css" to FlightJSON.strings(p.resources.css), "fonts" to FlightJSON.strings(p.resources.fonts),
                "scripts" to FlightJSON.strings(p.resources.scripts))),
            "clientModules" to FlightJSON.Arr(p.clientModules.map {
                FlightJSON.Obj(mapOf("id" to FlightJSON.Str(it.id), "export" to FlightJSON.Str(it.exportName),
                    "modulePath" to (it.modulePath?.let { m -> FlightJSON.Str(m) } ?: FlightJSON.Null)))
            }),
        )
        p.buildId?.let { o["buildId"] = FlightJSON.Str(it) }
        p.canonicalUrl?.let { o["canonicalUrl"] = FlightJSON.Str(it) }
        p.isPartial?.let { o["isPartial"] = FlightJSON.Bool(it) }
        p.staleTime?.let { o["staleTime"] = FlightJSON.Number(it) }
        p.needsRuntimeRequest?.let { o["needsRuntimeRequest"] = FlightJSON.Bool(it) }
        o["isFallback"] = FlightJSON.Bool(p.isFallback)
        p.routeTree?.let { o["routeTree"] = routeTree(it) }
        return FlightJSON.Obj(o)
    }

    fun routeTree(t: NNRouteTree): FlightJSON {
        val o = linkedMapOf("segment" to FlightJSON.Str(t.segment), "hints" to FlightJSON.Number(t.hints.toDouble()),
            "slots" to FlightJSON.Arr(t.slots.map { FlightJSON.Obj(mapOf("key" to FlightJSON.Str(it.key), "node" to routeTree(it.node))) }))
        t.paramType?.let { o["paramType"] = FlightJSON.Str(it) }
        t.paramValue?.let { o["paramValue"] = FlightJSON.Str(it) }
        return FlightJSON.Obj(o)
    }
}

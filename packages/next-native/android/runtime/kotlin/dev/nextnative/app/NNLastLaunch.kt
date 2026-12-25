// SPEC §4.1. Only a public launch page can be shown stale until NNLaunch/NNNavigator
// can reach the server again. iOS twin: App/NNLastLaunch.swift.
package dev.nextnative.app

import dev.nextnative.flight.Flight
import dev.nextnative.model.NNRoutePayload

object NNLastLaunch {
    @Volatile var cache: NNLaunchCache? = null

    fun keeps(bundle: NNBundle, route: String): Boolean =
        bundle.key != null && route == bundle.initialRoute && bundle.payload(route) == null

    // The deployment pin is the same deployment ID already checked by the file reader.
    fun anonymous(): Boolean {
        val pin = NNDeployments.pinnedKey
        return NNHttp.cookies.all().all { it.name == "__vdpl" && it.value == pin }
    }

    fun answered(bundle: NNBundle, route: String, body: ByteArray, payload: NNRoutePayload, permit: NNLaunchCache.Permit?) {
        val key = bundle.key ?: return
        if (!keeps(bundle, route)) return
        if (permit == null || !payload.isComplete || payload.isPartial == true || payload.redirectedTo != null || !anonymous()) {
            cache?.invalidate()
            return
        }
        cache?.save(body, key, route, permit)
    }

    fun payload(bundle: NNBundle, route: String): NNRoutePayload? {
        val key = bundle.key ?: return null
        if (!keeps(bundle, route)) return null
        if (!anonymous()) { cache?.invalidate(); return null }
        val data = cache?.read(key, route) ?: return null
        return try {
            val payload = Flight.parseResponse(data, bundle.moduleMap)
            payload.takeIf { it.isComplete && NNRouteRequest.missingClientModules(bundle, it).isEmpty() }
        } catch (_: Exception) { null }
    }
}

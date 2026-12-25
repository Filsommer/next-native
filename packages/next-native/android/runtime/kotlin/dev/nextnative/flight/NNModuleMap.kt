// Port of ios/Runtime/Flight/NNModuleMap.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNJSON

/** A module id resolved through the map: module path and native handling (the Swift port's tuple). */
data class NNModuleResolution(val path: String?, val builtin: String?, val internal: String?)

/** Flight client-module id → module path and native handling, loaded from the compiler's `module-map.json`:
 *
 *      { "<flightId>": { "path": "[project]/app/x.tsx", "builtin": "next/image" | null, "internal": "layout-router" | null } }
 *
 *  `resolve` classifies Next's own modules from their path (same table as the reference parser), so `builtin`
 *  and `internal` in the file only matter for paths that table does not know. `internal` values:
 *  `layout-router`, `template-outlet`, `passthrough`, `drop`, `client-page`, `client-segment`.
 *  Dev payloads use the module path as the id (`"[project]/app/x.tsx [app-client] (ecmascript)"`); such ids
 *  resolve without a map entry. */
class NNModuleMap private constructor(private val entries: Map<String, Entry>) {
    // NEXT-16.4-ONLY: nextVersion and hints164 (nothing else reads them)
    /** The Next version of the deployment the map belongs to (NNBundle: its manifest's `next`, "16.4" when the manifest
     *  has none: a compiler before 16.5 support only built 16.4 apps); null for a map of no deployment (tests), read as
     *  16.5. Next 16.5 renumbered `PrefetchHint` (FlightTreeBuilder.routeTree, NNPrefetchHint; iOS). */
    var nextVersion: String? = null
    /** The deployment's route trees number `PrefetchHint` as Next 16.4 did. */
    val hints164: Boolean get() = nextVersion?.let { dev.nextnative.model.NNPrefetchHint.isBefore165(it) } ?: false

    /** `island`: next/image of an app with its own images.loaderFile (compiler/module-map.ts customImageLoader). */
    private class Entry(val path: String?, val builtin: String? = null, val internal: String? = null, val island: Boolean = false)

    class DecodeError(message: String) : Exception(message)

    companion object {
        /** `JSONDecoder().decode([String: Entry].self, …)`: throws when the file is not an object of objects or a field
         *  is not a string or null. */
        fun json(data: ByteArray): NNModuleMap {
            val root = try { NNJSON.parse(data) } catch (e: NNJSON.SyntaxError) { throw DecodeError("module map: ${e.message}") }
            val o = NNJSON.asObject(root) ?: throw DecodeError("module map: not an object")
            val entries = HashMap<String, Entry>(o.size * 2)
            for ((id, raw) in o) {
                val e = NNJSON.asObject(raw) ?: throw DecodeError("module map: entry $id is not an object")
                fun field(name: String): String? {
                    val v = e[name] ?: return null
                    return v as? String ?: throw DecodeError("module map: $id.$name is not a string")
                }
                entries[id] = Entry(field("path"), field("builtin"), field("internal"), island = e["island"] == true)
            }
            return NNModuleMap(entries)
        }

        /** Flight id → module path (e.g. inverted `clientModules` of the client-reference manifests). */
        fun paths(paths: Map<String, String>): NNModuleMap = NNModuleMap(paths.mapValues { Entry(it.value) })

        val empty = paths(emptyMap())

        /** Next's client modules, keyed by their path below `next/dist/` with `esm/` removed. */
        private val nextInternals: Map<String, Pair<String?, String?>> = mapOf(
            "client/components/layout-router.js" to (null to "layout-router"),
            "client/components/render-from-template-context.js" to (null to "template-outlet"),
            "client/components/http-access-fallback/error-boundary.js" to (null to "passthrough"),
            "client/components/error-boundary.js" to (null to "passthrough"),
            "client/components/redirect-boundary.js" to (null to "passthrough"),
            "client/components/dev-root-http-access-fallback-boundary.js" to (null to "passthrough"),
            "client/components/errors/graceful-degrade-boundary.js" to (null to "passthrough"),
            "client/components/errors/root-error-boundary.js" to (null to "passthrough"),
            "next-devtools/userspace/app/segment-explorer-node.js" to (null to "passthrough"), // dev SegmentViewNode
            "lib/framework/boundary-components.js" to (null to "drop"), // Outlet/Viewport/Metadata/RootLayoutBoundary
            "lib/metadata/generate/icon-mark.js" to (null to "drop"),
            "client/components/builtin/global-error.js" to (null to "drop"),
            "client/components/client-page.js" to (null to "client-page"),
            "client/components/client-segment.js" to (null to "client-segment"),
            "client/image-component.js" to ("next/image" to null),
            "client/app-dir/link.js" to ("next/link" to null),
            "client/app-dir/form.js" to ("next/form" to null),
            "client/script.js" to ("next/script" to null),
        )

        private fun nextInternal(path: String): Pair<String?, String?>? {
            val dist = "next/dist/"
            val at = path.indexOf(dist)
            if (at < 0) return null
            var rest = path.substring(at + dist.length)
            if (rest.startsWith("esm/")) rest = rest.substring(4)
            return nextInternals[rest]
        }

        /** next-native/tab-bar's parts (`TabBar.Root`, `.Tab`, `.Action`) a server component renders: the native renderer
         *  draws them itself (SPEC §10.0 item 5), never as islands. */
        const val tabBarBuiltin = "next-native/tab-bar"
        private val GLOBAL_ERROR = Regex("""/app/global-error\.(js|jsx|ts|tsx|mjs)$""")
        /** next-native/splash's Splash.Root a server component renders: lifted over the first frame (app/NNSplash). */
        const val splashBuiltin = "next-native/splash"

        /** `[project]/packages/next-native/src/tab-bar/parts.tsx` (a workspace), `…/node_modules/@next-native/core/src/…`, or
         *  `[@nextNative]/src/…` (an app that links the package from outside, Turbopack's additional root). */
        fun isTabBarModule(path: String): Boolean = isPackageParts(path, "tab-bar")

        /** next-native's `src/<dir>/parts.tsx`, or the compiled `parts.js` an installed package ships (bin/pack.mjs);
         *  module-map.ts TAB_BAR_PARTS / SPLASH_PARTS (lockstep with NNModuleMap.swift). */
        fun isPackageParts(path: String, dir: String): Boolean =
            listOf("next-native/src/", "@next-native/core/src/", "[@nextNative]/src/").any { root ->
                path.endsWith("$root$dir/parts.tsx") || path.endsWith("$root$dir/parts.js")
            }
    }

    /** The app's root `app/global-error.(js|jsx|ts|tsx|mjs)`: its Flight id, or null. Next renders it for an error no
     *  error.tsx catches (a throwing root layout included); its module is in the islands bundle, but a route's payload
     *  never names it (only the HTML's initial payload, `G`). iOS: NNModuleMap.globalError (lockstep). */
    val globalError: String? by lazy {
        entries.entries.filter { (_, e) -> e.path != null && !e.path.contains("/node_modules/") && GLOBAL_ERROR.containsMatchIn(e.path) }
            .map { it.key }.minOrNull()
    }

    /** Flight id → registry key for the modules in `registry` (the id map a deployment's islands get, SPEC §15; the
     *  Swift port also decodes the map inline from a deployment manifest). */
    fun idMap(registry: Map<String, String>): Map<String, String> =
        entries.mapNotNull { (id, e) -> e.path?.takeIf { registry.containsKey(it) }?.let { id to it } }.toMap()

    fun resolve(id: String): NNModuleResolution {
        val at = id.indexOf(" [app-client]")
        val devPath = if (at >= 0) id.substring(0, at) else null
        val entry = entries[id] ?: devPath?.let { entries[it] }
        val path = entry?.path ?: devPath
        if (path != null) {
            val next = nextInternal(path)
            // next/image with the app's own images.loaderFile: an island the compiler chose (module-map.ts customImageLoader)
            if (entry?.island == true) return NNModuleResolution(path, null, null)
            if (next != null) return NNModuleResolution(path, next.first, next.second)
            if (NNLucideIcon.isIconModule(path)) return NNModuleResolution(path, NNLucideIcon.builtin, null)
            if (isTabBarModule(path)) return NNModuleResolution(path, tabBarBuiltin, null)
            if (isPackageParts(path, "splash")) return NNModuleResolution(path, splashBuiltin, null)
        }
        return NNModuleResolution(path, entry?.builtin, entry?.internal)
    }
}

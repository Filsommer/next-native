// The embedded `nn` bundle (SPEC §4.1) in the APK's assets (`assets/nn/`), the twin of ios/Runtime/App/NNBundle.swift:
// manifest, style table, module map, fonts, prerendered payloads and public assets. Payloads from 64 KiB are `.rscz`
// zlib blocks (NNPayloadFile), stored uncompressed in the APK and memory-mapped; smaller `.rsc` files are deflated in
// the APK and read whole. With `dir`, the same layout read from a directory instead: the dev bundle the dev client
// downloads from the companion (dev/NNDevCache), whose payloads come live from `next dev`.
//
// A deployment adopted over the air (SPEC §15, ota/NNDeploymentStore.kt, `deployment`) is the same bundle with that
// deployment's files (blobs of the store, or the APK's identical ones), module map, routing, Server Actions and
// prerendered pages (`prerenders`, blobs of the store). One that published no pages (an older compiler) keeps the
// embedded deployment's payloads (parsed with its module map, `payloadMap`), and only those its client files render as
// built (`NNDeploymentPolicy.prerenders`: the same chunks, all they require, runtime and style table for the page). Never
// its initial route's: the deployment has its own static shell (NNDeployments.initialPayload).

package dev.nextnative.app

import android.content.res.AssetManager
import dev.nextnative.flight.FlightDataBytes
import dev.nextnative.flight.FlightPayloadBytes
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.model.NNImageSource
import dev.nextnative.model.NNJSON
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNRoutes
import dev.nextnative.nav.NNBasePath
import dev.nextnative.ota.NNBlobRef
import dev.nextnative.ota.NNDeploymentPolicy
import dev.nextnative.ota.NNOTAStore
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

class NNBundle private constructor(p: Parts) {
    val assets: AssetManager = p.assets
    val root: String = p.root
    val dir: java.io.File? = p.dir
    val manifest: Map<String, Any?> = p.manifest
    val styles: NNStyleTable = p.styles
    /** The module map of the deployment's live payloads. */
    val moduleMap: NNModuleMap? = p.moduleMap
    /** The module map of `payload(route)`'s prerendered payloads: the embedded deployment's (Flight ids are per build). */
    val payloadMap: NNModuleMap? = p.payloadMap
    val fonts: NNFonts = p.fonts
    /** Server for live payloads and for public assets missing from the bundle (manifest serverUrl). */
    var origin: String? = p.origin

    /** A dependency can call draftMode() outside the compiler's app source scan.
     *  Only the server can validate the bypass cookie for this deployment. */
    fun bypassesPrerender(route: String): Boolean {
        val server = NNHttp.origin(this) ?: return false
        val uri = try { java.net.URI(NNHttp.resolve(server, NNBasePath.server(route))) } catch (_: java.net.URISyntaxException) { return false }
        return NNHttp.cookies.matching(uri).any { it.name == "__prerender_bypass" }
    }

    val initialRoute: String = p.manifest["initialRoute"] as? String ?: "/"
    /** The prerendered payloads this bundle shows by path (a deployment adopted over the air: its own pages' blobs, or the
     *  embedded ones it renders as built). */
    val routes: Map<String, String> = p.routes
    /** An adopted deployment that published its pages: `routes` are blobs of the store. */
    private val ownPages: Boolean = p.store != null && NNOTAStore.prerendersOf(p.manifest) != null
    /** A deployment adopted over the air: its files are blobs of the store (or the APK's identical ones). */
    val store: NNOTAStore? = p.store
    /** The deployment the prerendered payloads come from (the binary's). */
    val embeddedKey: String? = p.embeddedKey
    /** The APK's `public/` files are this deployment's (always for the embedded one). */
    val usesEmbeddedPublic: Boolean = p.usesEmbeddedPublic
    /** next.config `images.path` (the optimizer's, `/_next/image`). */
    private val imagePath: String = (p.manifest["images"] as? Map<*, *>)?.get("path") as? String ?: "/_next/image"
    /** next.config `images.dangerouslyAllowSVG`: else the optimizer refuses SVG files (a 400), so none is read locally. */
    private val imageAllowSVG: Boolean = (p.manifest["images"] as? Map<*, *>)?.get("dangerouslyAllowSVG") == true
    // Only the embedded offline build has handler files. An adopted deployment cannot name local files.
    private val staticHandlers = if (store == null) NNJSON.asStringMap(manifest["staticHandlers"]) else null
    internal fun staticHandler(path: String): String? = staticHandlers?.get(path)?.takeIf {
        it.startsWith("handlers/") && ".." !in it.split('/') && '\u0000' !in it
    }
    private val publicFiles = HashMap<String, Boolean>()

    /** The APK has `public/<path>` (looked up once per path: an asset open is a lookup in the APK's zip directory). */
    private fun hasPublic(path: String): Boolean = synchronized(publicFiles) {
        publicFiles.getOrPut(path) { try { assets.open("$root/public$path").close(); true } catch (e: java.io.IOException) { false } }
    }

    /** The deployment this bundle runs (null: a dev bundle). */
    val key: String? get() = manifest["deployment"] as? String ?: (if (manifest["mode"] == "release") manifest["buildId"] as? String else null)
    /** Requests can be pinned to it (`x-deployment-id`, `?dpl=`, `__vdpl`). */
    val pinnable: Boolean get() = manifest["pinnable"] == true
    /** next-native.config.json `prefetch` (the binary's, kept by [deployment]): links prefetch unless `"links": false`; tabs
     *  are made ahead only with `"tabs": true` (NNPrefetch.linksOn, tabsAhead; iOS NNManifest.prefetchesLinks). */
    val prefetchesLinks: Boolean get() = (manifest["prefetch"] as? Map<*, *>)?.get("links") != false
    val preparesTabs: Boolean get() = (manifest["prefetch"] as? Map<*, *>)?.get("tabs") == true

    private class Parts(
        val assets: AssetManager, val root: String, val dir: java.io.File?, val manifest: Map<String, Any?>, val styles: NNStyleTable,
        val moduleMap: NNModuleMap?, val payloadMap: NNModuleMap?, val fonts: NNFonts, val origin: String?, val routes: Map<String, String>,
        val store: NNOTAStore?, val embeddedKey: String?, val usesEmbeddedPublic: Boolean,
    )

    /** The embedded bundle (`assets/<root>/`), or a downloaded dev bundle (`dir`); `manifest`: its manifest when the caller
     *  already read it ([readManifest]). */
    constructor(assets: AssetManager, density: Float, root: String = "nn", dir: java.io.File? = null, manifest: Map<String, Any?>? = null) :
        this(embeddedParts(assets, density, root, dir, manifest))

    companion object {
        private fun reader(assets: AssetManager, root: String, dir: java.io.File?) =
            { path: String -> dir?.let { java.io.File(it, path).readBytes() } ?: assets.open("$root/$path").use { it.readBytes() } }

        /** The manifest of the bundle alone: a launch that runs a deployment adopted over the air reads no more of the
         *  embedded bundle (NNDeployments.launchBundle). */
        fun readManifest(assets: AssetManager, root: String = "nn", dir: java.io.File? = null): Map<String, Any?> =
            NNJSON.asObject(NNJSON.parse(reader(assets, root, dir)("manifest.json"))) ?: throw IllegalStateException("nn/manifest.json is not an object")

        /** The module map of the bundle (null: none, or it does not parse). */
        fun readModuleMap(assets: AssetManager, root: String, dir: java.io.File?, manifest: Map<String, Any?>): NNModuleMap? {
            val map = try { NNModuleMap.json(reader(assets, root, dir)(manifest["moduleMap"] as? String ?: "module-map.json")) } catch (e: Exception) { null }
            // NEXT-16.4-ONLY: the assignment
            map?.nextVersion = manifest["next"] as? String ?: "16.4" // (its route trees' hint numbering; no `next`: an older compiler)
            return map
        }

        /** What the app's own bundle sets for the process: next.config basePath (nav/NNBasePath; OTA deployments keep the
         *  app's). Written only when it changes (the embedded bundle built after the launch, on the store's executor, sets the same). */
        fun registerApp(manifest: Map<String, Any?>) {
            val b = NNJSON.asObject(manifest["basePath"])
            val path = b?.get("path") as? String ?: ""
            val slash = b?.get("trailingSlash") == true
            if (NNBasePath.path != path) NNBasePath.path = path
            if (NNBasePath.trailingSlash != slash) NNBasePath.trailingSlash = slash
        }

        private fun keyOf(manifest: Map<String, Any?>): String? =
            manifest["deployment"] as? String ?: (if (manifest["mode"] == "release") manifest["buildId"] as? String else null)

        private fun embeddedParts(assets: AssetManager, density: Float, root: String, dir: java.io.File?, decoded: Map<String, Any?>?): Parts {
            val read = reader(assets, root, dir)
            val manifest = decoded ?: readManifest(assets, root, dir)
            val stylesJson = read(manifest["styles"] as? String ?: "styles.json")
            val moduleMap = readModuleMap(assets, root, dir, manifest)
            val styles = NNStyleTable(stylesJson).also { it.virtualList = manifest["virtualList"] as? String }
            val fonts = NNFonts(styles.fonts, assets, root, density, unicodeRanges(stylesJson), dir?.let { d -> { path: String -> java.io.File(d, path).readBytes() } }, followsDisplay = true)
            registerApp(manifest)
            return Parts(assets, root, dir, manifest, styles, moduleMap, moduleMap, fonts, (manifest["serverUrl"] as? String)?.trimEnd('/'),
                NNJSON.asStringMap(manifest["routes"]) ?: emptyMap(), null, keyOf(manifest), true)
        }

        /** The embedded bundle running deployment `d` (prepared: every file is in `store` or the APK). Its server URL and app
         *  config stay the binary's, its prerendered payloads only when `d` published none. Throws when a file the manifest names (the style table,
         *  the module map, islands.js) is missing, damaged on disk (`data` deletes it) or does not parse: the deployment is
         *  unusable (the launch falls back, a prepare's dry run refuses it). */
        fun deployment(embedded: NNBundle, d: Map<String, Any?>, store: NNOTAStore): NNBundle =
            deployment(embedded.assets, embedded.root, embedded.fonts.density, embedded.manifest, d, store, embedded.origin) { embedded.moduleMap }

        /** The same from the APK's `assets/<root>/` and the embedded manifest alone (a launch: NNDeployments.launchBundle);
         *  `embeddedMap` is read only for a deployment that published no pages of its own (its prerenders are the embedded ones). */
        fun deployment(assets: AssetManager, root: String, density: Float, e: Map<String, Any?>, d: Map<String, Any?>, store: NNOTAStore,
                       origin: String?, embeddedMap: () -> NNModuleMap?): NNBundle {
            val name = d["deployment"] as? String ?: "?"
            val files = NNOTAStore.filesOf(d) ?: emptyMap()
            val m = LinkedHashMap(d)
            val initial = (d["initialRoute"] as? String ?: "/").takeWhile { it != '?' && it != '#' }
            m["serverUrl"] = e["serverUrl"]
            m["app"] = e["app"]
            m["bench"] = e["bench"]
            m["launchSnapshot"] = e["launchSnapshot"] // the binary's option, as iOS (js/NNLaunchSnapshot)
            m["prefetch"] = e["prefetch"] // (next-native.config.json `prefetch`, as iOS: NNPrefetch.linksOn, NNNavigator.prepareTab)
            if (d["updates"] == null) m["updates"] = e["updates"]
            val stylesJson = files[d["styles"] as? String]?.let { store.data(it) } ?: throw NNOTAStore.Failure("$name: its style table is missing or damaged")
            val styles = NNStyleTable(stylesJson).also { it.virtualList = m["virtualList"] as? String }
            val map = files[d["moduleMap"] as? String]?.let { store.data(it) } ?: throw NNOTAStore.Failure("$name: its module map is missing or damaged")
            val moduleMap = try { NNModuleMap.json(map) } catch (x: Exception) { throw NNOTAStore.Failure("$name: its module map does not parse") }
            // NEXT-16.4-ONLY: the assignment
            moduleMap.nextVersion = d["next"] as? String ?: "16.4" // (its route trees' hint numbering)
            (d["islands"] as? String)?.let { islands -> if (files[islands]?.let { store.verifiedBlob(it) } == null) throw NNOTAStore.Failure("$name: its islands.js is missing or damaged") }
            val fonts = NNFonts(styles.fonts, assets, root, density, unicodeRanges(stylesJson), { path ->
                files[path]?.let { store.data(it) } ?: throw java.io.IOException("$name: font $path is missing or damaged")
            }, followsDisplay = true)
            // its own pages (the store's blobs), else (Q20) the embedded prerenders this deployment's client files render as
            // built; never its initial route's
            val own = NNOTAStore.prerendersOf(d)
            val (pages, all) = NNDeploymentPolicy.prerenders(e, d)
            val table = NNRoutes.of(e)
            val routes = own?.filterKeys { it != initial } ?: (NNJSON.asStringMap(e["routes"]) ?: emptyMap()).filterKeys { path ->
                path != initial && (all || (!NNIntercepts.isInterceptionPath(path) && table.match(path)?.page?.page?.let { pages.contains(it) } == true))
            }
            m["routes"] = routes
            return NNBundle(Parts(assets, root, null, m, styles, moduleMap, if (own != null) moduleMap else embeddedMap(), fonts, origin, routes, store,
                if (own != null) d["deployment"] as? String else keyOf(e), d["publicHash"] != null && d["publicHash"] == e["publicHash"]))
        }

        /** The `unicode-range` of each bundled family (the union over its faces' files), read from the style table's
         *  `fonts` object only (the shared table decoder keeps the files, not their ranges): Chrome uses a face only for
         *  the characters in its range, the next family for the others (`→` is not in next/font's latin subset). */
        private fun unicodeRanges(json: ByteArray): Map<String, IntArray> {
        val text = String(json, Charsets.UTF_8)
        val key = text.indexOf("\"fonts\":{")
        if (key < 0) return emptyMap()
        var i = key + 8
        var depth = 0
        var inString = false
        val start = i
        while (i < text.length) {
            val c = text[i]
            if (inString) { if (c == '\\') i++ else if (c == '"') inString = false }
            else if (c == '"') inString = true
            else if (c == '{') depth++
            else if (c == '}') { depth--; if (depth == 0) break }
            i++
        }
        val fonts = NNJSON.asObject(NNJSON.parse(text.substring(start, i + 1))) ?: return emptyMap()
        val out = HashMap<String, IntArray>()
        for ((family, raw) in fonts) {
            val faces = NNJSON.asObjectList(NNJSON.asObject(raw)?.get("faces")) ?: continue
            val ranges = ArrayList<Int>()
            var all = false
            for (face in faces) for (file in NNJSON.asObjectList(face["files"]) ?: emptyList()) {
                val r = file["range"] as? String
                if (r == null) { all = true; continue }
                for (part in r.split(',')) {
                    val p = part.trim().removePrefix("U+").removePrefix("u+")
                    val lo = p.substringBefore('-').toIntOrNull(16) ?: continue
                    val hi = if (p.contains('-')) p.substringAfter('-').toIntOrNull(16) ?: lo else lo
                    ranges.add(lo); ranges.add(hi)
                }
            }
            if (!all && ranges.isNotEmpty()) out[family] = ranges.toIntArray()
        }
        return out
        }
    }

    val appName: String? get() = NNJSON.asObject(manifest["app"])?.get("name") as? String

    fun read(path: String): ByteArray = dir?.let { java.io.File(it, path).readBytes() } ?: assets.open("$root/$path").use { it.readBytes() }

    /** The prerendered Flight payload of a path (a query does not matter; null for routes the bundle does not have). */
    fun payload(route: String): FlightPayloadBytes? {
        val path = route.substringBefore('?')
        val file = routes[path] ?: return null
        if (ownPages) return store?.data(file)?.let { FlightDataBytes(it) } // null until it is on the device (NNDeployments.fetchPages)
        if (file.endsWith(".rscz")) return NNPayloadFile.open(assets, "$root/$file")
        return try { FlightDataBytes(read(file)) } catch (e: java.io.IOException) { null }
    }

    /** The prerender of `path` is what a link's prefetch would get: only while the deployment that rendered it runs (an
     *  adopted one, which may keep the page, is asked: NNPrefetch; iOS NNPrefetcher.run). */
    fun prefetched(path: String): Boolean = key == embeddedKey && routes[path]?.let { !ownPages || store?.blob(it) != null } == true

    /** A file of the deployment (islands.js, a chunk, a font, the web islands page): where it is (the APK's copy or a
     *  verified blob), null when the deployment has none or a downloaded one is damaged on disk (deleted: the next launch
     *  falls back, the next prepare fetches it). The embedded bundle's files are its assets (`embeddedPath` = `path`). */
    fun file(path: String): NNBlobRef? {
        val s = store ?: return NNBlobRef(path, null)
        return NNOTAStore.filesOf(manifest)?.get(path)?.let { s.verifiedBlob(it) }
    }

    /** `src`/`href` → a loadable source (SPEC §4.1): root-relative paths come from `public/` when bundled (the image
     *  loader falls back to the server), absolute URLs as they are. A deployment whose `public/` differs from the APK's
     *  (`publicHash`) takes them from the server: a file can change under its URL. */
    fun resolveAsset(src: String): String? {
        // a dev bundle has no public/ files: they come from `next dev` (its origin), as everything else does in dev
        if ((dir != null || !usesEmbeddedPublic) && src.startsWith("/") && !src.startsWith("//")) origin?.let { return it + src }
        // (`public/` is served below next.config basePath: `/docs/a.png` is public/a.png; the server has other paths)
        val below = if (src.startsWith("/") && !src.startsWith("//")) NNBasePath.route(src) ?: return origin?.let { it + src } ?: src else src
        // an image optimizer URL (next/image's `/_next/image?url=%2Fa.png&w=828&q=75`): the file when the APK has it (read
        // without the network, decoded at the box's size), else the optimizer's variant from the server
        if (src.startsWith("$imagePath?")) {
            NNImageSource.optimizedLocalPath(src, imagePath, imageAllowSVG)?.let { NNBasePath.route(it) }?.let { local ->
                staticHandler(local)?.let { return "asset:$root/$it" }
                if (hasPublic(local)) return "asset:$root/public$local"
            }
            origin?.let { return it + src }
        }
        if (src.startsWith("/") && !src.startsWith("//")) {
            val file = below.substringBefore('?')
            staticHandler(file.substringBefore('#'))?.let {
                val fragment = if ('#' in below) "#" + below.substringAfter('#') else ""
                return "asset:$root/$it$fragment"
            }
            // a query on a path the APK's public/ lacks (a route handler: `/api/og?title=…`): the server's URL with its
            // query, as iOS's resolveAsset and Chrome (the asset fallback asked the server for the path alone)
            if (file.length != below.length && !hasPublic(file)) origin?.let { return it + src }
            return "asset:$root/public$file"
        }
        if (src.startsWith("//")) return "https:$src"
        return src // http(s)://, file://, data:
    }

    /** Reads public files and baked static GET responses for offline navigation and fetch.
     *  iOS twin: NNBundle.publicDocument. */
    fun readPublicDocument(route: String): NNHttp.Response? {
        val path = safePublicPath(route) ?: return null
        val handler = staticHandler(path)
        val bytes = if (dir != null) {
            val pub = java.io.File(dir, if (handler == null) "public" else "handlers").canonicalFile
            val f = java.io.File(pub, handler?.removePrefix("handlers/") ?: path.substring(1)).canonicalFile
            val prefix = if (pub.path.endsWith(java.io.File.separator)) pub.path else pub.path + java.io.File.separator
            if (f.path.startsWith(prefix) && f.isFile) try { f.readBytes() } catch (_: java.io.IOException) { null } else null
        } else if (usesEmbeddedPublic && (handler != null || hasPublic(path))) {
            val file = handler ?: "public$path"
            try { assets.open("$root/$file").use { it.readBytes() } } catch (_: java.io.IOException) { null }
        } else null
        if (bytes == null) return null
        return NNHttp.Response(200, "next-native://app$path", listOf("Content-Type" to mimeType(path)), bytes)
    }

    /** Validates and normalizes a root-relative path under `public/`, rejecting traversal (`..`, `%2e%2e`, backslashes). */
    internal fun safePublicPath(route: String): String? = companionSafePublicPath(route)
}

internal fun companionSafePublicPath(route: String): String? {
    val clean = route.substringBefore('#').substringBefore('?')
    val below = NNBasePath.route(clean) ?: return null
    val decoded = try { java.net.URLDecoder.decode(below.replace("+", "%2B"), "UTF-8") } catch (_: Exception) { return null }
    if (!decoded.startsWith("/") || decoded.length <= 1 || decoded.contains('\\') || decoded.contains('\u0000')) return null
    val parts = decoded.substring(1).split('/')
    if (parts.any { it.isEmpty() || it == "." || it == ".." }) return null
    return "/" + parts.joinToString("/")
}

/** Content-Type for a bundled `public/` document by file extension. iOS twin: NNBundle.mimeType. */
internal fun mimeType(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
    "md", "markdown" -> "text/markdown; charset=utf-8"
    "csv" -> "text/csv; charset=utf-8"
    "txt" -> "text/plain; charset=utf-8"
    "json" -> "application/json; charset=utf-8"
    "xml" -> "application/xml; charset=utf-8"
    "html", "htm" -> "text/html; charset=utf-8"
    "svg" -> "image/svg+xml"
    "pdf" -> "application/pdf"
    "png" -> "image/png"
    "jpg", "jpeg" -> "image/jpeg"
    "webp" -> "image/webp"
    "gif" -> "image/gif"
    else -> "application/octet-stream"
}

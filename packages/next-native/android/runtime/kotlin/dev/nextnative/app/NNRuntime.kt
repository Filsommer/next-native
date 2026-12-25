// The binary's side of the content contract (SPEC §15; the twin of NNRuntime in ios/Runtime/App/NNDeploymentStore.swift):
// its native ABI and build number, sent to the app's server as `x-nn-runtime: android/<abi>/<versionCode>`, and the
// native features `hasNative()` sees (`__nnHost.native`, next-native/platform). The deployment the app runs (adopted over
// the air: app/NNDeployment.kt) gives JS its registry, Flight id map and Server Action ids (`__nnHost.deployment()`).

package dev.nextnative.app

import android.content.Context
import android.os.Build
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNDeviceHints

object NNRuntime {
    /** compiler/ota.ts NN_ABI (ota/NNDeploymentStore.kt NNABI). */
    const val ABI = dev.nextnative.ota.NNABI.ABI

    /** The application (NNRuntime.init). */
    @Volatile var app: Context? = null
        private set

    /** versionCode, read on first use (off the launch path: a request, the JS engine's start). */
    val build: Long by lazy {
        val c = app ?: return@lazy 0L
        try {
            val info = c.packageManager.getPackageInfo(c.packageName, 0)
            if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
        } catch (e: Exception) { 0L }
    }

    val header: String by lazy { "android/$ABI/$build" }

    /** versionName, read on first use: with versionCode, the binary's identity for the OTA store (`state.binary`). */
    val versionName: String by lazy {
        val c = app ?: return@lazy "0"
        try { c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: "0" } catch (e: Exception) { "0" }
    }

    /** The app's version (next-native.config.json `version`; next-native/platform `appVersion`): versionName without
     *  the `+<hash8>` the CLI stamps on it (android/build.ts). */
    val version: String by lazy { versionName.replace(Regex("\\+[0-9a-f]{8}$"), "") }

    /** `X-Next-Native: android; app=1.2.0; build=42; os=16`: the app on every request to its server (pages, Flight,
     *  prefetches, Server Actions, route handlers, images, OTA, web islands), read by `@next-native/core/platform/server`
     *  (`nativeRequestInfo`). The app's version and build and Android's version, coarse device hints without an identifier
     *  (iOS: NNRuntime.appHeader). docs/guides/web-and-app.md. */
    private val appIdentity: String by lazy { "android; app=${token(version)}; build=$build; os=${token(Build.VERSION.RELEASE ?: "")}" }

    val appHeader: String get() = appIdentity + device.entries.joinToString("") { "; ${it.key}=${it.value}" }

    @Volatile private var hints = NNDeviceHints("unknown")
    val device: Map<String, String> get() = hints.fields

    fun reportFolds(folds: List<NNDisplayFeatures.Fold>) {
        hints = hints.withFold(folds.firstOrNull()?.halfOpened)
    }

    /** `<application id>/<version>`, the app in the User-Agent (NNHttp.userAgent) after `NextNative`. */
    val userAgentToken: String by lazy { "${token(app?.packageName ?: "app")}/${token(version)}" }

    /** A header-safe value: letters, digits and `.-_+` (iOS: NNRuntime.token). */
    fun token(s: String): String = s.filter { it.code < 128 && (it.isLetterOrDigit() || it in ".-_+") }

    /** `x-nn-runtime` and `X-Next-Native`: what every request to the app's server says about the app (islands' fetch()
     *  and WebSockets, captions: no pin). */
    val identityHeaders: List<Pair<String, String>> get() = listOf("x-nn-runtime" to header, "X-Next-Native" to appHeader)

    /** The headers every request to the app's server carries: the identity headers, and the pin to the deployment the app
     *  runs (`x-deployment-id`, where the host can pin one: NNDeployments). */
    val serverHeaders: List<Pair<String, String>> get() {
        val pin = NNDeployments.pinnedKey ?: return identityHeaders
        return identityHeaders + ("x-deployment-id" to pin)
    }

    fun init(context: Context) {
        val application = context.applicationContext ?: context
        app = application
        // Available before the first WindowLayoutInfo callback, including on the cover display.
        val hinge = Build.VERSION.SDK_INT >= 30 &&
            application.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_SENSOR_HINGE_ANGLE)
        hints = NNDeviceHints.launch(application.resources.configuration.smallestScreenWidthDp, hinge)
    }

    /** JS run before the islands bundle: `__nnHost.native` = the modules the binary registers and its capabilities, and
     *  for a release bundle `__nnHost.deployment()` = its registry, Flight id map and Server Action ids (islands.js of a
     *  deployment build reads them instead of embedding them, compiler/ota.ts; SPEC §15.2). */
    fun nativeBoot(modules: Collection<String>, bundle: NNBundle? = null, startupRoute: String? = null): String {
        val features = (modules.map { it.lowercase() } + listOf("tabbar", "sheet", "menu", "toast")).sorted()
        val native = mutableMapOf<String, Any>("features" to features, "runtime" to mapOf("platform" to "android", "abi" to ABI.toDouble(), "build" to build.toDouble(), "version" to version))
        if (startupRoute != null) native["startupRoute"] = startupRoute
        val registry = bundle?.let { dev.nextnative.model.NNJSON.asStringMap(it.manifest["registry"]) }
        val deployment = if (registry == null) "" else {
            val data = mapOf("registry" to registry, "actions" to (dev.nextnative.model.NNJSON.asStringMap(bundle.manifest["actions"]) ?: emptyMap<String, String>()),
                "idMap" to (bundle.moduleMap?.idMap(registry) ?: emptyMap<String, String>()))
            " const nnDeployment = ${NNJSONWriter.write(data)}; globalThis.__nnHost.deployment = () => nnDeployment;"
        }
        return "globalThis.__nnHost.native = ${NNJSONWriter.write(native)};$deployment 'ok'"
    }
}

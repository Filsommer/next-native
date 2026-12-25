// OTA by deployment on the JVM (ota/NNDeploymentStore.kt, SPEC §15): NNDeploymentPolicy against the shared vectors
// (src/compiler/test-fixtures/ota/vectors.json, which ios/Tests/OTA runs on the Swift twin), manifest validation, the
// store's blob lookup, verification and eviction, the initial shell's checks, and Q20's client hashes: the checks of
// ios/Tests/OTA/main.swift, one for one. Run by tests/run.sh.
import dev.nextnative.flight.Flight
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNDeviceHints
import dev.nextnative.model.NNJSON
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNRoutes
import dev.nextnative.ota.NNABI
import dev.nextnative.ota.NNDeploymentPolicy
import dev.nextnative.ota.NNDeploymentState
import dev.nextnative.ota.NNEmbeddedFiles
import dev.nextnative.ota.NNOTASigning
import dev.nextnative.ota.NNOTAStore
import dev.nextnative.ota.NNUpdates
import dev.nextnative.ota.NNStartupFailure
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }

private fun json(v: Any?): String = when (v) {
    null -> "null"
    is String -> NNDeploymentState.quote(v)
    is Boolean -> v.toString()
    is Number -> if (v.toDouble() == Math.floor(v.toDouble())) v.toLong().toString() else v.toString()
    is Map<*, *> -> "{" + v.entries.joinToString(",") { NNDeploymentState.quote(it.key as String) + ":" + json(it.value) } + "}"
    is List<*> -> "[" + v.joinToString(",") { json(it) } + "]"
    else -> error("json: $v")
}
private fun bytes(v: Any?) = json(v).toByteArray(Charsets.UTF_8)

/** One launch's fetch run of `key`'s pages, as NNDeployments.fetchPages loops: the next batch past the names asked. */
private fun oneLaunch(store: NNOTAStore, key: String) {
    var asked = emptySet<String>()
    while (true) { val r = store.preparePages(key, "http://h", false, asked); if (r.asked.isEmpty()) break; asked = asked + r.asked }
}

fun main(args: Array<String>) {
    val vectors = NNJSON.asObject(NNJSON.parse(File(args[0]).readBytes()))!!
    fun cases(name: String) = NNJSON.asObjectList(vectors[name])!!
    fun state(v: Any?) = NNDeploymentState.of(NNJSON.asObject(v))
    fun double(v: Any?) = NNJSON.asDouble(v)
    fun name(c: Map<String, Any?>) = c["name"]

    // MARK: policy (shared vectors)

    run {
        val dir = File(args[0]).parentFile
        val blank = Flight.parse(File(dir, "blank.rsc").readBytes(), null)
        val pending = Flight.parse(File(dir, "pending.rsc").readBytes(), null)
        check(blank.isComplete && NNDeploymentPolicy.blankShell(blank)) { "parsed empty shell" }
        check(!pending.isComplete && !NNDeploymentPolicy.blankShell(pending)) { "an unresolved body can still paint" }
        val page = NNRoutePayload(NNRoutePayload.Kind.INITIAL, "B", "/", emptyList(), NNRouteMetadata(), NNRouteResources(), emptyList(), true)
        check(NNDeploymentPolicy.blankShell(page)) { "no root" }
        page.tree = listOf(NNNode.Element("body", null, emptyMap(), listOf(NNNode.Text(" "))))
        check(NNDeploymentPolicy.blankShell(page)) { "empty body" }
        page.isPartial = true
        check(!NNDeploymentPolicy.blankShell(page)) { "an empty partial shell can still paint" }
        page.isPartial = false
        page.isComplete = false
        check(!NNDeploymentPolicy.blankShell(page)) { "still streaming" }
        page.isComplete = true
        page.tree = listOf(NNNode.Client(NNClientRef("1", "page", "default", null), null, emptyMap(), emptyList()))
        check(!NNDeploymentPolicy.blankShell(page)) { "client-only page" }
        page.tree = listOf(NNNode.Redirect("/home", "replace", 307))
        check(!NNDeploymentPolicy.blankShell(page)) { "redirect" }
    }

    for (c in cases("launch")) {
        val s = state(c["state"])
        val outcome = NNDeploymentPolicy.launch(s, c["binary"] as String, c["embedded"] as String, c["failedAttempt"] as? String)
        check(outcome == c["outcome"]) { "launch ${name(c)}: outcome $outcome" }
        check(s == state(c["expect"])) { "launch ${name(c)}: state ${s.json()}" }
    }
    for (c in cases("arm")) {
        val s = state(c["state"])
        val armed = NNDeploymentPolicy.arm(s, c["embedded"] as String, double(c["now"])!!, "7")
        check(armed == c["armed"]) { "arm ${name(c)}: $armed" }
        check(s == state(c["expect"])) { "arm ${name(c)}: state ${s.json()}" }
    }
    for (c in cases("fallback")) {
        val s = state(c["state"])
        val complete = NNJSON.asStringList(c["complete"])!!.toSet()
        val fellBack = NNDeploymentPolicy.fallback(s, c["embedded"] as String) { complete.contains(it) }
        check(fellBack == c["fellBack"]) { "fallback ${name(c)}: $fellBack" }
        check(s == state(c["expect"])) { "fallback ${name(c)}: state ${s.json()}" }
    }
    for (c in cases("latest")) {
        val s = state(c["state"])
        val decision = NNDeploymentPolicy.latest(s, c["key"] as String, c["runs"] as Boolean)
        check(decision == c["decision"]) { "latest ${name(c)}: $decision" }
        if (c.containsKey("expect")) check(s == state(c["expect"])) { "latest ${name(c)}: state ${s.json()}" }
    }
    for (c in cases("healthy")) {
        val s = state(c["state"])
        NNDeploymentPolicy.healthy(s, c["launch"] as Boolean)
        check(s == state(c["expect"])) { "healthy ${name(c)}: state ${s.json()}" }
    }
    for (c in cases("switch")) {
        val s = state(c["state"])
        NNDeploymentPolicy.switchTo(s, c["key"] as String, double(c["now"])!!, "7")
        check(s == state(c["expect"])) { "switch ${name(c)}: state ${s.json()}" }
    }
    for (c in cases("safePoint")) {
        val safe = NNDeploymentPolicy.safePoint(double(c["now"])!!, double(c["windowStart"]), double(c["firstInput"]), c["presenting"] as Boolean)
        check(safe == c["safe"]) { "safePoint ${name(c)}: $safe" }
    }
    for (c in cases("resume")) {
        val r = NNDeploymentPolicy.checksOnResume(double(c["backgroundSeconds"])!!, double(c["resumeMinutes"]))
        check(r == c["checks"]) { "resume ${name(c)}: $r" }
    }
    /** a build number as the vectors give it: a JSON number or string */
    fun text(v: Any?): String? = (v as? String) ?: NNJSON.asInt(v)?.toString() ?: (v as? Double)?.toString()
    for (c in cases("gate")) {
        val b = NNDeploymentPolicy.blocks(c["storeHasNewer"] as Boolean, text(c["build"])!!, text(c["minimumBuild"]), c["latestRuns"] as Boolean,
            double(c["seenDays"]), double(c["graceWeeks"]))
        check(b == c["blocks"]) { "gate ${name(c)}: $b" }
    }
    for (c in cases("payloads")) {
        val names = NNDeploymentPolicy.payloadDeployment(c["header"] as? String, c["b"] as? String, c["dpl"] as? String, c["pinnable"] as Boolean)
        check(names == c["names"] as? String) { "payloads ${name(c)}: $names" }
    }
    for (c in cases("versions")) {
        val a = c["a"] as String
        val b = c["b"] as String
        val order = NNJSON.asInt(c["order"])!!.toInt()
        check(NNDeploymentPolicy.compare(a, b) == order) { "versions $a vs $b: ${NNDeploymentPolicy.compare(a, b)}" }
        check(NNDeploymentPolicy.compare(b, a) == -order) { "versions $b vs $a: ${NNDeploymentPolicy.compare(b, a)}" }
    }
    for (c in cases("installable")) {
        val i = NNDeploymentPolicy.installable(c["minimumOs"] as? String, c["os"] as String)
        check(i == c["installable"]) { "installable ${name(c)}: $i" }
    }
    for (c in cases("keys")) check(NNOTAStore.isValidKey(c["key"] as String) == c["valid"]) { "key ${c["key"]}" }

    // MARK: the update policy (skew-lab-decisions: updates-vectors.json beside vectors.json, iOS runs the same)

    val updates = NNJSON.asObject(NNJSON.parse(File(File(args[0]).parentFile, "updates-vectors.json").readBytes()))!!
    fun updateCases(name: String) = NNJSON.asObjectList(updates[name])!!
    check(updateCases("required").isNotEmpty() && updateCases("arrival").isNotEmpty() && updateCases("updateState").isNotEmpty()) { "updates-vectors.json: no cases" }
    for (c in updateCases("required")) {
        val r = NNDeploymentPolicy.required(double(c["requiredBefore"]), double(c["builtAt"])!!)
        check(r == c["required"]) { "required ${name(c)}: $r" }
    }
    for (c in updateCases("arrival")) {
        val a = NNDeploymentPolicy.arrival(c["safe"] == true, c["deferred"] == true, c["required"] == true, c["waiting"] == true,
            c["action"] == true, c["holdsInput"] == true, c["presenting"] == true)
        check(a == c["arrival"]) { "arrival ${name(c)}: $a" }
    }
    for (c in updateCases("updateState")) {
        val (st, reason) = NNDeploymentPolicy.updateState(c["store"] == true, c["required"] as? String, c["pending"] == true, c["downloading"] == true)
        check(st == c["state"] && reason == c["reason"]) { "updateState ${name(c)}: $st $reason" }
    }
    for (c in updateCases("holdsFirstLaunch")) {
        val h = NNDeploymentPolicy.holdsFirstLaunch(c["outcome"] as String, c["firstLaunch"] as? String, c["firstLaunchPending"] == true,
            c["hasServer"] == true, c["bench"] == true, double(c["timeoutMs"]))
        check(h == c["holds"]) { "holdsFirstLaunch ${name(c)}: $h" }
    }
    for (c in updateCases("firstLaunchWait")) {
        val t = NNDeploymentPolicy.firstLaunchWait(double(c["timeoutMs"]))
        check(t == double(c["seconds"])) { "firstLaunchWait ${name(c)}: $t" }
    }
    for (c in updateCases("firstLaunchEnd")) {
        val a = NNDeploymentPolicy.firstLaunchEnd(c["mode"] as? String, c["reason"] as String, c["working"] as? Boolean ?: false)
        check(a == c["action"]) { "firstLaunchEnd ${name(c)}: $a" }
    }
    run {
        val pendingState = NNDeploymentState(current = "e", binary = "1", firstLaunchPending = true)
        check(pendingState.json().contains("\"firstLaunchPending\":true")) { "firstLaunchPending serialized when true" }
        val parsed = NNDeploymentState.of(NNJSON.asObject(NNJSON.parse(pendingState.json().toByteArray())))
        check(parsed.firstLaunchPending) { "firstLaunchPending round-trips" }
        check(!NNDeploymentState(current = "e", binary = "1").json().contains("firstLaunchPending")) { "firstLaunchPending omitted when false" }
    }

    // MARK: manifest

    fun manifest(fields: Map<String, Any?>): Map<String, Any?>? {
        val m = linkedMapOf<String, Any?>("v" to 2, "mode" to "release", "buildId" to "dpl_b", "deployment" to "dpl_b", "pinnable" to true, "platform" to "android",
            "runtime" to mapOf("abi" to 1, "minAbi" to 1), "initialRoute" to "/", "routes" to emptyMap<String, Any?>(), "moduleMap" to "module-map.json",
            "files" to mapOf("styles.json" to "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json", "module-map.json" to "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210.json"),
            "styles" to "styles.json", "islands" to null, "actions" to emptyMap<String, Any?>(), "routing" to null, "web" to null, "presentation" to null)
        m.putAll(fields)
        return NNOTAStore.manifest(bytes(m), "dpl_b")
    }
    check(manifest(emptyMap())?.let { NNOTAStore.filesOf(it)?.get("module-map.json") } != null) { "a published manifest (the embedded manifest's shape)" }
    check(manifest(mapOf("mode" to "dev")) == null) { "a dev manifest is not a deployment" }
    check(manifest(mapOf("deployment" to "dpl_c")) == null) { "a manifest of another deployment" }
    check(NNModuleMap.json("""{"12":{"path":"[project]/app/x.tsx","builtin":null,"internal":null}}""".toByteArray())
        .idMap(mapOf("[project]/app/x.tsx" to "islands/app/x.tsx.js")) == mapOf("12" to "[project]/app/x.tsx")) { "id map of the registry" }
    check(manifest(mapOf("files" to mapOf("../etc/passwd" to "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.js"))) == null) { "a path outside the bundle" }
    check(manifest(mapOf("files" to mapOf("/abs.js" to "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.js"))) == null) { "an absolute path" }
    check(manifest(mapOf("files" to mapOf("a.js" to "../../x.js"))) == null) { "a blob name with a path" }
    check(manifest(mapOf("files" to mapOf("a.js" to "0123456789ABCDEF0123456789abcdef0123456789ABCDEF0123456789abcdef.js"))) == null) { "a blob name that is not lowercase hex" }
    check(manifest(mapOf("files" to mapOf("styles.json" to "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json"))) == null) { "a module map that is not among its files" }
    check(manifest(mapOf("islands" to "islands.js")) == null) { "an islands.js that is not among its files" }
    check(NNOTAStore.manifest(bytes(mapOf("v" to 2, "mode" to "release", "deployment" to "a/b", "initialRoute" to "/", "routes" to emptyMap<String, Any?>(),
        "styles" to "s", "moduleMap" to "m", "files" to emptyMap<String, Any?>())), "a/b") == null) { "an invalid key" }
    check(NNABI.runs(mapOf("abi" to 1.0, "minAbi" to 1.0))) { "same ABI runs" }
    check(!NNABI.runs(mapOf("abi" to 2.0, "minAbi" to 2.0))) { "content for a newer runtime only" }
    check(NNABI.runs(mapOf("abi" to 2.0, "minAbi" to 1.0))) { "newer content that still supports this runtime" }
    check(NNABI.runs(null)) { "no runtime field" }
    // a deployment's Next (next.json, which next-version.ts and the Swift twin run too)
    val nextVectors = NNJSON.asObject(NNJSON.parse(File(File(args[0]).absoluteFile.parentFile, "next.json").readBytes()))!!
    for (c in NNJSON.asList(nextVectors["cases"])!!.map { NNJSON.asObject(it)!! }) {
        val reads = NNABI.readsNext(c["version"] as? String, NNJSON.asStringList(c["supported"]))
        check(reads == c["reads"]) { "readsNext ${c["version"]} with ${c["supported"]}: $reads (${c["why"]})" }
    }
    check(NNOTAStore.buildId("0:{\"P\":null,\"b\":\"G_sKNy5_2cy2Eko4\",\"c\":[\"\"]}\n".toByteArray()) == "G_sKNy5_2cy2Eko4") { "build id of a payload" }
    val moduleRows = (1..60).joinToString("") { "${Integer.toHexString(it)}:I[$it,[\"/_next/static/chunks/0123456789abcdef.js\",\"x\"],\"default\"]\n" }
    check(NNOTAStore.buildId((moduleRows + "0:{\"P\":null,\"t\":{\"s\":\"\"},\"b\":\"qulGsgnOcqY6nIes\"}\n").toByteArray()) == "qulGsgnOcqY6nIes") {
        "build id of a static shell whose row 0 follows ${moduleRows.length} B of module rows"
    }
    check(NNOTAStore.buildId(moduleRows.toByteArray()) == null) { "no row 0, no build id" }
    val full = MessageDigest.getInstance("SHA-256").digest("1,/_full,0,0".toByteArray()).copyOf(12)
    check(Base64.getUrlEncoder().withoutPadding().encodeToString(full) == NNOTAStore.FULL_SEGMENT_RSC) { "the /_full segment prefetch's _rsc" }
    check(manifest(mapOf("updates" to mapOf("graceWeeks" to 2, "android" to mapOf("lookupUrl" to "https://x")), "web" to mapOf("preload" to "idle", "modules" to mapOf("k" to "use web"))))
        ?.let { m -> NNJSON.asDouble(NNJSON.asObject(m["updates"])?.get("graceWeeks")) == 2.0 && NNJSON.asObject(m["web"])?.get("preload") == "idle" &&
            NNJSON.asInt(NNJSON.asObject(m["runtime"])?.get("abi")) == 1L && NNUpdates.of(m).lookupUrl == "https://x" && NNUpdates.of(m).graceWeeks == 2.0 } == true) {
        "nested parts of a manifest"
    }
    check(manifest(mapOf("updates" to mapOf("minimumBuild" to mapOf("android" to "1.2.3"))))?.let { NNUpdates.of(it).minimumBuild == "1.2.3" } == true) { "minimumBuild as a string" }
    check(manifest(mapOf("updates" to mapOf("minimumBuild" to mapOf("android" to 50))))?.let { NNUpdates.of(it).minimumBuild == "50" } == true) { "minimumBuild as a number" }
    check(manifest(mapOf("updates" to mapOf("graceWeeks" to "8", "minimumBuild" to mapOf("android" to listOf(1)), "android" to 5)))
        ?.let { NNUpdates.of(it).graceWeeks == null && NNUpdates.of(it).minimumBuild == null && NNUpdates.of(it).lookupUrl == null } == true) {
        "an updates member of another type is dropped, never a manifest that fails to decode"
    }
    check(manifest(mapOf("runtime" to mapOf("abi" to "1"))) == null) { "a runtime that is not {abi, minAbi}" }
    check(manifest(mapOf("builtAt" to 1764590000000.0, "updates" to mapOf("requiredBefore" to 1764600000000.0, "prompt" to false)))?.let {
        NNUpdates.builtAt(it) == 1764590000000.0 && NNUpdates.of(it).requiredBefore == 1764600000000.0 && NNUpdates.of(it).prompt == false } == true) {
        "builtAt, updates.requiredBefore and updates.prompt"
    }
    check(manifest(mapOf("builtAt" to "yesterday", "updates" to mapOf("requiredBefore" to "2026-12-01", "prompt" to 0)))?.let {
        NNUpdates.builtAt(it) == 0.0 && NNUpdates.of(it).requiredBefore == null && NNUpdates.of(it).prompt == null } == true) {
        "builtAt / requiredBefore / prompt of another type: dropped (builtAt 0), never a manifest that fails to decode"
    }
    check(manifest(emptyMap())?.let { NNUpdates.builtAt(it) == 0.0 && NNUpdates.of(it).requiredBefore == null && NNUpdates.of(it).prompt == null } == true) {
        "no builtAt (an older compiler): 0, older than anything"
    }
    check(NNDeploymentPolicy.required(2000.0, 1000.0) && !NNDeploymentPolicy.required(1000.0, 1000.0) && !NNDeploymentPolicy.required(null, 0.0) &&
        NNDeploymentPolicy.required(1.0, 0.0)) { "required: requiredBefore strictly after the running deployment's builtAt" }

    // MARK: store

    val tmp = File(System.getProperty("java.io.tmpdir"), "nn-ota-${java.util.UUID.randomUUID()}")
    val app = File(tmp, "App/nn")
    val dir = File(tmp, "ota")
    val markers = File(tmp, "markers").apply { mkdirs() }
    val original = Thread.getDefaultUncaughtExceptionHandler()
    try {
        var during: String? = null
        val prior = Thread.UncaughtExceptionHandler { _, _ -> during = NNStartupFailure.read(markers) }
        Thread.setDefaultUncaughtExceptionHandler(prior)
        NNStartupFailure.arm(markers, "worker")
        Thread { error("handled by prior handler") }.apply { start(); join() }
        check(during == "worker") { "record before delegating in case the prior handler terminates the process" }
        check(NNStartupFailure.read(markers) == null) { "a returning worker handler left a crash marker" }
        NNStartupFailure.disarm()
        check(Thread.getDefaultUncaughtExceptionHandler() === prior) { "restore the prior handler" }
    } finally {
        NNStartupFailure.disarm()
        Thread.setDefaultUncaughtExceptionHandler(original)
    }
    File(app, "islands").mkdirs()
    File(app, "islands/a.js").writeText("embedded")
    val embeddedFiles = object : NNEmbeddedFiles { override fun read(path: String) = try { File(app, path).readBytes() } catch (e: Exception) { null } }
    val embeddedBlob = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js"
    val store = NNOTAStore(dir, "A", mapOf("islands/a.js" to embeddedBlob), embeddedFiles, NNOTASigning.Trust(emptyList(), unsigned = true))
    check(store.blob(embeddedBlob)?.embeddedPath == "islands/a.js") { "a blob the APK has is its file" }
    check(store.blob("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js") == null) { "a missing blob" }
    // state.json that cannot be written (a full disk): `update` says so (the crash guard then refuses to run a deployment)
    check(store.update { it.current = "A" } && store.update { }) { "a state written, an unchanged state" }
    dir.setWritable(false)
    check(!store.update { it.switchedAt = 1.0 } && store.state.switchedAt == 1.0) { "a state that cannot be written: false, in memory only" }
    dir.setWritable(true)
    store.state = NNDeploymentState()
    File(dir, "b").mkdirs()
    File(dir, "d").mkdirs()
    for (n in listOf("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js", "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json", "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js")) File(dir, "b/$n").writeText(n)
    fun writeManifest(key: String, files: Map<String, String>) {
        File(dir, "d/$key.json").writeBytes(bytes(mapOf("v" to 2, "mode" to "release", "deployment" to key, "pinnable" to false, "platform" to "android",
            "initialRoute" to "/", "routes" to emptyMap<String, Any?>(), "files" to files, "styles" to "styles.json", "actions" to emptyMap<String, Any?>(),
            "moduleMap" to "styles.json")))
        File(dir, "d/$key.initial.rsc").writeText("0:{}\n")
    }
    writeManifest("B", mapOf("islands/a.js" to embeddedBlob, "islands/b.js" to "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js", "styles.json" to "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"))
    writeManifest("C", mapOf("islands/a.js" to "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js", "styles.json" to "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"))
    check(store.manifest("B")?.let { store.isComplete(it) } == true) { "B's files are on the device (one of them in the APK)" }
    check(store.manifest("../B") == null) { "an invalid key reads nothing" }
    store.state = NNDeploymentState(current = "B", previous = "A", binary = "1")
    val freed = store.evict()
    val left = File(dir, "b").list()!!.toSet()
    check(left == setOf("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js", "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json")) { "eviction keeps current and previous: $left" }
    check(freed > 0 && !File(dir, "d/C.json").exists() && !File(dir, "d/C.initial.rsc").exists()) { "eviction drops another deployment's manifest and payload" }
    check(NNOTAStore(dir, "A", emptyMap(), embeddedFiles, NNOTASigning.Trust(emptyList(), unsigned = true)).state == NNDeploymentState(current = "B", previous = "A", binary = "1")) { "state.json survives a relaunch" }
    check(store.runs("A") && store.runs("B") && !store.runs("C")) { "B runs (its files are there), C no longer (evicted), A always" }
    // a key made pending before the eviction is kept (NNDeployments.ready runs on the store's executor before any eviction)
    writeManifest("C", mapOf("islands/a.js" to "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js", "styles.json" to "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"))
    File(dir, "b/dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js").writeText("d")
    store.update { it.pending = "C" }
    store.evict()
    check(store.runs("C") && store.runs("B")) { "eviction keeps the pending deployment's files" }
    // the initial shell is one of the deployment's files: missing, the deployment is incomplete; empty, Next has none
    val shellC = File(dir, "d/C.initial.rsc")
    shellC.delete()
    check(!store.runs("C") && store.initialPayload("C") == null) { "C without its initial shell does not run" }
    shellC.writeBytes(ByteArray(0))
    check(store.runs("C") && store.initialPayload("C") == null) { "an empty shell file: the route has none, C runs" }
    check(store.initialPayload("B")?.let { String(it) } == "0:{}\n") { "B's stored shell" }
    // a deployment's built-in pages (`prerenders`): it runs without them, the missing ones are fetched, eviction keeps them
    val pageA = "1111111111111111111111111111111111111111111111111111111111111111.txt"
    val pageB = NNOTAStore.hashName("b".toByteArray()) + ".txt"
    val pageHome = "3333333333333333333333333333333333333333333333333333333333333333.txt"
    File(dir, "d/P.json").writeBytes(bytes(mapOf("v" to 2, "mode" to "release", "deployment" to "P", "pinnable" to false, "platform" to "android",
        "initialRoute" to "/?tab=1", "routes" to emptyMap<String, Any?>(), "files" to mapOf("styles.json" to "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"),
        "styles" to "styles.json", "moduleMap" to "styles.json", "prerenders" to mapOf("/" to pageHome, "/a" to pageA, "/b" to pageB, "/b2" to pageB))))
    File(dir, "d/P.initial.rsc").writeText("0:{}\n")
    File(dir, "b/$pageA").writeText("a")
    check(store.runs("P") && store.missingPages("P") == listOf(pageB)) { "a deployment runs without its pages; missing: those the device lacks, not the initial route's: ${store.missingPages("P")}" }
    check(store.missingPages("B").isEmpty()) { "a deployment that published no pages" }
    store.update { it.pending = "P" }
    store.evict()
    check(store.blob(pageA) != null) { "eviction keeps a kept deployment's pages" }
    store.http = NNOTAStore.Http { _, _ -> NNOTAStore.Response(404, emptyMap(), ByteArray(0)) }
    store.preparePages("P", "http://h", false).let { r -> check(r.asked == listOf(pageB) && r.stored == 0 && r.failure != null && store.runs("P")) { "a page that cannot be fetched: asked, not stored, its failure; the deployment still runs" } }
    val asked = ArrayList<String>()
    store.http = NNOTAStore.Http { url, _ -> asked.add(url); NNOTAStore.Response(200, emptyMap(), "b".toByteArray()) }
    store.preparePages("P", "http://h", true).let { r -> check(r.stored == 1 && r.bytes == 1 && r.failure == null && asked == listOf("http://h/_next/static/nn/b/$pageB?dpl=P") && store.missingPages("P").isEmpty()) { "the missing page is fetched, once: $asked" } }
    check(store.preparePages("P", "http://h", true).asked.isEmpty() && asked.size == 1) { "then nothing is" }
    // Same local reconstruction, alias, changed page and unmodified source checks as the Swift OTA suite.
    run {
        fun page(sheet: String, query: String, id: String, text: String) =
            ":HL[\"/_next/static/chunks/$sheet.css$query\",\"style\"]\n0:{\"b\":\"$id\",\"text\":\"$text\"}\n"
        val old = page("old", "?dpl=A", "A", "café")
        val target = page("new", "", "", "café")
        val changed = page("new", "", "", "changed")
        val plain = "0:{\"b\":\"\"}\n"
        fun hash(value: String) = NNOTAStore.hashName(value.toByteArray()) + ".txt"
        val paths = mapOf("/" to pageHome, "/one" to hash(target), "/alias" to hash(target), "/two" to hash(changed), "/plain" to hash(plain))
        val json = NNJSON.asObject(NNJSON.parse(File(dir, "d/P.json").readBytes()))!!.toMutableMap()
        json["deployment"] = "Reuse"; json["prerenders"] = paths
        File(dir, "d/Reuse.json").writeBytes(bytes(json))
        File(dir, "d/Reuse.initial.rsc").writeText(page("new", "?dpl=Reuse", "", "home"))
        File(app, "old.rsc").writeText(old)
        File(app, "plain.rsc").writeText("0:{\"b\":\"A\"}\n")
        val reuse = NNOTAStore(dir, "A", emptyMap(), embeddedFiles, store.trust,
            embeddedRoutes = mapOf("/one" to "old.rsc", "/two" to "old.rsc", "/plain" to "plain.rsc"))
        val sent = java.util.concurrent.ConcurrentLinkedQueue<String>()
        reuse.http = NNOTAStore.Http { url, _ -> sent.add(url); NNOTAStore.Response(200, emptyMap(), changed.toByteArray()) }
        val batch = reuse.preparePages("Reuse", "http://h", true)
        check(batch.stored == 3 && batch.failure == null && batch.bytes == changed.toByteArray().size &&
            sent.toList() == listOf("http://h/_next/static/nn/b/" + hash(changed) + "?dpl=Reuse")) { "only the changed page downloads: $sent" }
        for (value in listOf(target, plain, changed))
            check(reuse.data(hash(value))?.contentEquals(value.toByteArray()) == true) { "stored the exact published bytes of $value" }
        check(File(app, "old.rsc").readText() == old) { "reusing a page leaves the original intact" }
        check(reuse.missingPages("Reuse").isEmpty() && reuse.blob(pageHome) == null) { "aliases share a blob, the initial page uses its own shell" }
    }
    // a blob lost for good (404) does not hold back the others: one launch's fetch run (NNDeployments.fetchPages) gets every
    // page that is there, past the lost ones, in batches of 8; the lost ones are asked again at the next launch
    for (lost in listOf(1, 8)) {
        val many = (0 until 18).associate { i -> "/m$i" to NNOTAStore.hashName("m$i".toByteArray()) + ".txt" }
        val gone = many.values.sorted().take(lost).toSet() // the first names asked
        File(dir, "d/Q.json").writeBytes(bytes(mapOf("v" to 2, "mode" to "release", "deployment" to "Q", "pinnable" to false, "platform" to "android",
            "initialRoute" to "/", "routes" to emptyMap<String, Any?>(), "files" to mapOf("styles.json" to "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"),
            "styles" to "styles.json", "moduleMap" to "styles.json", "prerenders" to many)))
        File(dir, "d/Q.initial.rsc").writeText("0:{}\n")
        many.values.forEach { File(dir, "b/$it").delete() }
        store.http = NNOTAStore.Http { url, _ ->
            val name = url.substringAfterLast('/')
            val path = many.entries.first { it.value == name }.key
            if (name in gone) NNOTAStore.Response(404, emptyMap(), ByteArray(0)) else NNOTAStore.Response(200, emptyMap(), path.drop(1).toByteArray())
        }
        oneLaunch(store, "Q")
        check(store.missingPages("Q").toSet() == gone) { "$lost of 18 pages lost for good: one launch gets the other ${18 - lost}, ${store.missingPages("Q").size} missing" }
        store.http = NNOTAStore.Http { url, _ -> val name = url.substringAfterLast('/'); NNOTAStore.Response(200, emptyMap(), many.entries.first { it.value == name }.key.drop(1).toByteArray()) }
        oneLaunch(store, "Q")
        check(store.missingPages("Q").isEmpty()) { "the next launch asks the lost ones again: ${store.missingPages("Q").size} missing" }
    }
    for (bad in listOf("../x.txt", "1111.txt")) {
        val m = mapOf("v" to 2, "mode" to "release", "deployment" to "K", "initialRoute" to "/", "routes" to emptyMap<String, Any?>(), "files" to mapOf("styles.json" to pageA),
            "styles" to "styles.json", "moduleMap" to "styles.json", "prerenders" to mapOf("/a" to bad))
        check(NNOTAStore.manifest(bytes(m), "K") == null) { "a page blob named $bad: no manifest" }
    }
    check(NNOTAStore.embeddedFilesOf(mapOf("files" to mapOf("s" to "x"), "routes" to mapOf("/a" to "routes/a.rsc", "/big" to "routes/big.rscz"),
        "prerenders" to mapOf("/a" to pageA, "/big" to pageB, "/gone" to pageHome))) == mapOf("s" to "x", "routes/a.rsc" to pageA)) { "the APK's blobs: its files and the pages stored as published" }
    tmp.deleteRecursively()

    // MARK: initial shell (SPEC §15.3): stored only whole; a damaged one is deleted when read

    val shellText = "1:\"\$Sreact.fragment\"\n2:I[39756,[\"/_next/static/chunks/a.js\"],\"default\"]\n:HL[\"/a.css\",\"style\"]\n" +
        "3:T6,héllo4:{\"x\":\"\$L9\"}\n0:{\"P\":null,\"b\":\"dpl_b\",\"c\":[\"\",\"\"],\"q\":\"\",\"i\":false,\"f\":[[[\"\",{\"children\":[\"__PAGE__\",{}]},\"\$undefined\",\"\$undefined\",true]," +
        "[\"\$\",\"\$1\",\"c\",{\"children\":[\"\$\",\"main\",null,{\"children\":\"\$4\"}]}],null,false]],\"S\":true}\n5:C\n6:false\n"
    val shell = shellText.toByteArray(Charsets.UTF_8)
    check(NNOTAStore.isShell(shell, true) && NNOTAStore.isShell(shell, false)) { "a whole static shell" }
    check(try { Flight.parse(shell, null); true } catch (e: Exception) { false }) { "the test shell is a route payload" }
    var cutsCaught = 0
    var boundaries = 0
    for (n in 1 until shell.size) {
        val cut = shell.copyOf(n)
        if (cut.last() == 0x0A.toByte()) { boundaries++; continue }
        if (!NNOTAStore.isShell(cut, true) && !NNOTAStore.isShell(cut, false)) cutsCaught++
    }
    check(cutsCaught == shell.size - 1 - boundaries) { "every cut inside a row is caught: $cutsCaught of ${shell.size - 1 - boundaries}" }
    check(!NNOTAStore.isShell(shellText.replace("4:{\"x\"", "4:{\"x\"}{").toByteArray(), true)) { "a malformed JSON row" }
    check(!NNOTAStore.isShell(shellText.replace("2:I[39756,", "2:I[39756").toByteArray(), true)) { "a malformed I row" }
    check(!NNOTAStore.isShell("1:\"x\"\n".toByteArray(), true) && !NNOTAStore.isShell("1:\"x\"\n".toByteArray(), false)) { "no row 0" }
    check(!NNOTAStore.isShell("0:[1]\n".toByteArray(), true)) { "row 0 not an object" }
    check(!NNOTAStore.isShell("<html>captive portal</html>".toByteArray(), false)) { "not Flight" }
    check(!NNOTAStore.isShell(ByteArray(0), false)) { "empty" }
    check(NNOTAStore.isShell(("~$shellText").toByteArray(), true)) { "a shell with a 16.4 marker byte" }

    // what the shell request's answer means (prepare): proven from the deployment, else the prepare fails
    fun answer(status: Int, data: ByteArray, headers: Map<String, String>): String = try {
        if (NNOTAStore.initialShell("dpl_b", data, status) { k -> headers.entries.firstOrNull { it.key.equals(k, true) }?.value }.isEmpty()) "none" else "shell"
    } catch (e: Exception) { "fail" }
    val rsc = "text/x-component"
    check(answer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b", "x-nextjs-postponed" to "2")) == "shell") { "a static shell from the deployment" }
    check(answer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-postponed" to "2")) == "shell") { "a build-id host: the payload's build id proves it" }
    check(answer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_c", "x-nextjs-postponed" to "2")) == "fail") { "another deployment answered" }
    check(answer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b")) == "none") { "a whole dynamic render: the route has no static shell" }
    check(answer(200, shell.copyOf(300), mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b", "x-nextjs-postponed" to "2")) == "fail") { "a shell cut short (ended cleanly)" }
    check(answer(200, shell.copyOf(300), mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b")) == "fail") { "a dynamic render cut short: not recorded as none" }
    check(answer(307, ByteArray(0), mapOf("x-nextjs-deployment-id" to "dpl_b", "Location" to "/search")) == "none") { "the deployment redirects its initial route" }
    check(answer(404, ByteArray(0), mapOf("x-nextjs-deployment-id" to "dpl_b")) == "none") { "the deployment has no such page" }
    // client-only-apps: a static export's host serves the initial route's `.txt` page as text/plain, the whole (static) page
    fun exportAnswer(status: Int, data: ByteArray, headers: Map<String, String>): String = try {
        if (NNOTAStore.initialShell("dpl_b", data, status, true) { k -> headers.entries.firstOrNull { it.key.equals(k, true) }?.value }.isEmpty()) "none" else "shell"
    } catch (e: Exception) { "fail" }
    check(exportAnswer(200, shell, mapOf("Content-Type" to "text/plain; charset=utf-8")) == "shell") { "an export's .txt page from the deployment (its build id): the shell" }
    check(answer(200, shell, mapOf("Content-Type" to "text/plain; charset=utf-8")) == "fail") { "text/plain from a server that is not an export's: not a payload" }
    check(exportAnswer(200, "<!DOCTYPE html><html>".toByteArray(), mapOf("Content-Type" to "text/html")) == "fail") { "an export host's HTML (a SPA fallback): fails, asked again" }
    check(exportAnswer(200, shell.copyOf(300), mapOf("Content-Type" to "text/plain")) == "fail") { "an export's page cut short" }
    check(exportAnswer(200, shell, mapOf("Content-Type" to "text/plain", "x-nextjs-deployment-id" to "dpl_c")) == "fail") { "an export host naming another deployment" }
    // the latest check (NNDeployment.askLatest): the app's cookies but not the pin; a redirect for this user is reported
    fun cookie(name: String, value: String) = dev.nextnative.model.NNCookie(name, value, "app.example", true, "/", Long.MAX_VALUE, false, false, null, 0L)
    check(NNOTAStore.latestCookieHeader(listOf(cookie("session", "s1"), cookie("__vdpl", "dpl_a"), cookie("theme", "dark"))) == "session=s1; theme=dark") {
        "the latest check sends the app's cookies, not the deployment pin" }
    check(NNOTAStore.latestCookieHeader(listOf(cookie("__vdpl", "dpl_a"))) == null && NNOTAStore.latestCookieHeader(emptyList()) == null) { "no Cookie header when only the pin is left" }
    fun latest(status: Int, body: ByteArray?, headers: Map<String, String>): String =
        NNOTAStore.latestAnswer(status, body) { headers[it] }.let { "${it.first ?: "-"} ${it.second} ${it.third}" }
    check(latest(307, ByteArray(0), mapOf("Location" to "/home")) == "- false true") { "a signed-in user's redirect (proxy.ts, next-learn NL-20): no key, redirected" }
    check(latest(307, ByteArray(0), mapOf("Location" to "/home", "x-nextjs-deployment-id" to "dpl_b")) == "dpl_b true true") { "a redirect that names the deployment: its key for OTA, still redirected" }
    check(latest(200, shell, mapOf("x-nextjs-deployment-id" to "dpl_b")) == "dpl_b true false") { "the route's page from the deployment" }
    check(latest(200, shell, emptyMap()).endsWith(" false false") && !latest(200, shell, emptyMap()).startsWith("-")) { "a build-id host: the payload's build id" }
    check(latest(404, ByteArray(0), emptyMap()) == "- false false" && latest(302, ByteArray(0), emptyMap()) == "- false false") { "no key; a 3xx without Location is no redirect" }
    // client-only-apps fix (skeptic): an export built with a deploymentId (NEXT_DEPLOYMENT_ID, next.config deploymentId,
    // Vercel's skew protection): Next 16.4 writes no "b" in row 0 and a static host sends no x-nextjs-deployment-id, so
    // MAIN saw no key (never updated) and refused the shell. The id is on the page's asset URLs (`?dpl=`). Real
    // `out/index.txt` pages of examples/client-only (Next 16.4.6), one built with NEXT_DEPLOYMENT_ID=dplskeptic1 (iOS twin).
    val otaFixtures = File(args[0]).absoluteFile.parentFile
    val dplPage = File(otaFixtures, "export-dpl-index.txt").readBytes()
    val buildPage = File(otaFixtures, "export-build-index.txt").readBytes()
    val plainText = mapOf("Content-Type" to "text/plain; charset=utf-8")
    check(latest(200, dplPage, plainText) == "dplskeptic1 true false") { "an export with a deploymentId: the check names it (?dpl=): ${latest(200, dplPage, plainText)}" }
    check(latest(200, buildPage, plainText) == "tHqkk4wiauo_LsZv false false") { "an export without one: its build id: ${latest(200, buildPage, plainText)}" }
    fun exportShell(key: String, data: ByteArray, headers: Map<String, String>): String = try {
        if (NNOTAStore.initialShell(key, data, 200, true) { k -> headers.entries.firstOrNull { it.key.equals(k, true) }?.value }.isEmpty()) "none" else "shell"
    } catch (e: Exception) { "fail" }
    check(exportShell("dplskeptic1", dplPage, plainText) == "shell") { "an export with a deploymentId: its page is the shell of that deployment" }
    check(exportShell("dpl_other", dplPage, plainText) == "fail" && exportShell("tHqkk4wiauo_LsZv", dplPage, plainText) == "fail") { "another deployment's key: refused" }
    check(exportShell("tHqkk4wiauo_LsZv", buildPage, plainText) == "shell" && exportShell("dplskeptic1", buildPage, plainText) == "fail") { "an export on build ids: as before" }
    // a navigation's payload names its deployment the same way (NNDeployments.other): on MAIN every payload such a host
    // served named none, so none was rendered
    val dplPayload = Flight.parse(dplPage, null)
    val buildPayload = Flight.parse(buildPage, null)
    check(dplPayload.buildId == null && dplPayload.deploymentId == "dplskeptic1") { "the payload's deployment id: ${dplPayload.deploymentId}" }
    check(buildPayload.buildId == "tHqkk4wiauo_LsZv" && buildPayload.deploymentId == null) { "a payload without one: its build id only" }
    check(NNDeploymentPolicy.payloadDeployment(null, dplPayload.buildId, dplPayload.deploymentId, true) == "dplskeptic1") { "a payload of an export with a deploymentId names it" }
    // only Next's asset URLs count, and only row 0's "b" (a later row's is the page's own data)
    fun rowsDeployment(rows: String): String? = Flight.assetDeployment((rows + "\n").toByteArray())
    check(rowsDeployment("1:I[1,[\"/api/feed?dpl=nope\"],\"default\"]") == null && rowsDeployment("2:\"https://cdn.example/_next/static/chunks/a.js?v=1&dpl=dpl_9\"\n1:I[1,[\"\$2\"],\"default\"]") == "dpl_9" &&
        rowsDeployment("1:I[1,[\"/docs/_next/static/chunks/a.js?dpl=\"],\"default\"]") == null) { "asset URLs only (an assetPrefix's too), an id only" }
    check(latest(200, "1:I[1,[\"/_next/static/chunks/a.js?dpl=no/key\"],\"default\"]\n0:{\"P\":null}\n".toByteArray(), plainText) == "- false false") { "an id that is no key: none" }
    // limits-known-bugs: only where Next's own client meets the id: the chunk URLs of I rows and a same-origin :HL hint. MAIN
    // took the first /_next/static/…?dpl= of any short row, the page's data too (another site's image), and refused the page
    val otherSiteImage = "a0:[\"\$\",\"img\",null,{\"src\":\"https://other.example/_next/static/x.js?dpl=dpl_x\"}]\n"
    check(rowsDeployment(otherSiteImage) == null && rowsDeployment("a0:[\"\$\",\"a\",null,{\"href\":\"/_next/static/y.js?dpl=dpl_y\"}]") == null &&
        rowsDeployment("a0:\"https://other.example/_next/static/x.js?dpl=dpl_x\"") == null) { "the page's data names no deployment" }
    check(rowsDeployment(":HL[\"https://other.example/_next/static/x.css?dpl=dpl_x\",\"style\"]") == null && rowsDeployment(":HL[\"//other.example/_next/static/x.css?dpl=dpl_x\",\"style\"]") == null &&
        rowsDeployment(":HL[\"/_next/static/chunks/a.css?dpl=dpl_h\",\"style\"]") == "dpl_h") { "a preload hint: same origin only" }
    val buildWithImage = Flight.parse(buildPage + otherSiteImage.toByteArray(), null)
    check(buildWithImage.deploymentId == null && NNDeploymentPolicy.payloadDeployment(null, buildWithImage.buildId, buildWithImage.deploymentId, false) == "tHqkk4wiauo_LsZv") {
        "a host without deployment ids, another site's ?dpl= in the data: the page's build id names it: ${buildWithImage.deploymentId}" }
    val imageFirst = otherSiteImage.toByteArray() + dplPage
    check(Flight.parse(imageFirst, null).deploymentId == "dplskeptic1" && latest(200, imageFirst, plainText) == "dplskeptic1 true false") {
        "another site's ?dpl= before the chunk rows: the chunks' id: ${latest(200, imageFirst, plainText)}" }
    check(NNOTAStore.buildId("0:{\"P\":null,\"c\":[\"\",\"\"]}\n1:{\"b\":\"page_data\"}\n".toByteArray()) == null) { "a later row's b is no build id" }
    // a webpack export (`next build --webpack`, deploymentId dplw1, assetPrefix https://cdn.example, a CSS file, one client
    // component; Next 16.5): its I rows' chunk paths are relative to the asset prefix (`static/chunks/…?dpl=`, no `/_next/`)
    // and its :HL CSS hint is on the CDN, so the first pass named nothing and refused the shell. The I rows name it; without
    // the :HL row (a CSS-less export) too (iOS twin)
    val webpackPage = File(otaFixtures, "export-dpl-webpack-index.txt").readBytes()
    val webpackNoCSS = String(webpackPage).split("\n").filterNot { it.startsWith(":HL[") }.joinToString("\n").toByteArray()
    check(Flight.parse(webpackPage, null).deploymentId == "dplw1" && latest(200, webpackPage, plainText) == "dplw1 true false" &&
        exportShell("dplw1", webpackPage, plainText) == "shell" && exportShell("dpl_other", webpackPage, plainText) == "fail") {
        "a webpack export with an assetPrefix: its I rows name it: ${latest(200, webpackPage, plainText)}" }
    check(webpackNoCSS.size < webpackPage.size && latest(200, webpackNoCSS, plainText) == "dplw1 true false") { "a CSS-less webpack export: ${latest(200, webpackNoCSS, plainText)}" }
    check(rowsDeployment("1:I[1,[\"974\",\"static/chunks/a.js?dpl=dpl_w\"],\"default\"]") == "dpl_w" && rowsDeployment("1:I[1,[\"chunks/a.js?dpl=dpl_w\"],\"default\"]") == null &&
        rowsDeployment("a0:[\"\$\",\"img\",null,{\"src\":\"static/chunks/a.js?dpl=dpl_w\"}]") == null && rowsDeployment(":HL[\"static/x.css?dpl=dpl_w\",\"style\"]") == null) {
        "a relative chunk path: in an I row only" }
    // the latest check asks the route below next.config basePath (next-conformance-11: app-basepath's launches asked
    // `/client?_rsc=…` outside `/base`, a 404)
    check(NNOTAStore.latestCheckPath("/client?x=1#h") == "/client" && NNOTAStore.latestCheckPath("/") == "/") { "no basePath: the route's path" }
    dev.nextnative.nav.NNBasePath.path = "/base"
    check(NNOTAStore.latestCheckPath("/client?x=1") == "/base/client" && NNOTAStore.latestCheckPath("/") == "/base") { "below basePath: ${NNOTAStore.latestCheckPath("/client")}" }
    // hosting-matrix: a deployment's manifest and blobs are asked below basePath (at the root: a 404, never adopted)
    check(NNOTAStore.assetPath("/_next/static/nn/k/android.json") == "/base/_next/static/nn/k/android.json") { "OTA files below basePath: ${NNOTAStore.assetPath("/_next/static/nn/k/android.json")}" }
    dev.nextnative.nav.NNBasePath.path = ""
    // hosting-matrix: a cache keyed by URL answered the latest check with an older deployment's tree after a deploy
    // (the app switched back at every launch): each check's URL is new, and the initial shell's names its deployment
    val checkA = NNOTAStore.latestCheckUrlPath("/client?x=1", "_i_aeImnuN6u1u1r", 1_795_000_000_123L)
    val checkB = NNOTAStore.latestCheckUrlPath("/client", "_i_aeImnuN6u1u1r", 1_795_000_001_500L)
    check(checkA == "/client?_rsc=_i_aeImnuN6u1u1r&_nnc=1795000000123" && checkB != checkA) { "the latest check's URL is new each time: $checkA" }
    check(NNOTAStore.assetPath("/_next/static/nn/b/x.js") == "/_next/static/nn/b/x.js") { "OTA files without basePath: at the root" }
    check(NNOTAStore.shellQuery("dpl_b") == "?_rsc=${NNOTAStore.FULL_SEGMENT_RSC}&dpl=dpl_b") { "the shell request names its deployment: ${NNOTAStore.shellQuery("dpl_b")}" }
    // client-only-apps: on a static export's host the latest check and the initial shell ask the route's `.txt` file
    check(NNOTAStore.latestExportCheckUrlPath("/", false, 1_795_000_000_123L) == "/index.txt?_nnc=1795000000123") { "an export's latest check: ${NNOTAStore.latestExportCheckUrlPath("/", false, 1L)}" }
    check(NNOTAStore.latestExportCheckUrlPath("/about?x=1#h", false, 1000L) == "/about.txt?_nnc=1000" &&
        NNOTAStore.latestExportCheckUrlPath("/about", true, 1000L) == "/about/index.txt?_nnc=1000") { "an export's latest check drops the query; trailingSlash" }
    check(NNOTAStore.exportShellPath("/", false, "k") == "/index.txt?dpl=k" && NNOTAStore.exportShellPath("/recipes/1", true, "k") == "/recipes/1/index.txt?dpl=k") { "an export's shell request" }
    check(NNOTAStore.exportOf(mapOf("staticExport" to mapOf("trailingSlash" to true))) == true && NNOTAStore.exportOf(mapOf("staticExport" to null)) == null) { "a manifest's staticExport" }
    dev.nextnative.nav.NNBasePath.path = "/base"
    check(NNOTAStore.latestExportCheckUrlPath("/", false, 1000L) == "/base/index.txt?_nnc=1000") { "an export below basePath" }
    dev.nextnative.nav.NNBasePath.path = ""
    // hosting-matrix-skeptic §1: a CDN not purged after a deploy answered the launch route's refresh (an app without
    // Cache Components: a static route's payload is s-maxage a year) with the old deployment's payload, which switched
    // the app back at every launch: an answer from another deployment that a shared cache may have kept is asked once
    // more past it (iOS ios/Tests/OTA)
    val staleUrl = "https://plain.localtest.me:5710/about?_rsc"
    val past = NNOTAStore.staleCopyRetry(staleUrl, "s-maxage=31536000, stale-while-revalidate=31535999", 1_795_000_002_250L)
    check(past == "https://plain.localtest.me:5710/about?_rsc&_nnc=1795000002250") { "a static route's payload from another deployment is asked past the cache: $past" }
    check(NNOTAStore.staleCopyRetry("/a.txt#h", null, 1_000L) == "/a.txt?_nnc=1000#h") { "no Cache-Control (a static host's file): asked past the cache" }
    check(NNOTAStore.staleCopyRetry(staleUrl, "private, no-cache, no-store, max-age=0, must-revalidate") == null) { "a dynamic route's answer is the answer: not asked again" }
    check(NNOTAStore.staleCopyRetry(past ?: "", "s-maxage=31536000") == null) { "asked past the cache once only" }
    for (status in listOf(301, 302, 307, 401, 403, 404, 410)) {
        check(answer(status, "blocked".toByteArray(), mapOf("Content-Type" to "text/html")) == "fail") { "$status from a CDN, WAF or captive portal (no deployment id): fails, asked again" }
    }
    check(answer(403, shell, mapOf("Content-Type" to rsc)) == "none") { "a 4xx RSC payload whose build id is the key (a build-id host)" }
    // Next 16.5 without Cache Components (no `/_full` segment): the initial route's whole payload (`RSC: 1`), a shell when
    // Next served it from the prerender (`x-nextjs-prerender`), none when it rendered it (iOS OTA suite)
    fun pageAnswer(status: Int, data: ByteArray, headers: Map<String, String>): String = try {
        if (NNOTAStore.initialShell("dpl_b", data, status, page = true) { k -> headers.entries.firstOrNull { it.key.equals(k, true) }?.value }.isEmpty()) "none" else "shell"
    } catch (e: Exception) { "fail" }
    check(pageAnswer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b", "x-nextjs-prerender" to "1, 1", "x-nextjs-cache" to "HIT")) == "shell") { "16.5 page shell: the prerendered payload" }
    check(pageAnswer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b")) == "none") { "16.5 page shell: a dynamic render is none" }
    check(answer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b", "x-nextjs-prerender" to "1")) == "none") { "a `/_full` answer needs the postponed mark" }
    check(pageAnswer(200, shell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_c", "x-nextjs-prerender" to "1")) == "fail") { "16.5 page shell: another deployment" }
    // NEXT-16.4-ONLY: the rows without `next` and with 16.4.6
    for ((fields, page) in listOf(emptyMap<String, Any?>() to false, mapOf("next" to "16.4.6") to false, mapOf("next" to "16.5.0") to true,
            mapOf("next" to "16.5.0", "cacheComponents" to true) to false, mapOf("next" to "17.0.0") to true)) {
        check(NNOTAStore.pageShell(fields) == page) { "the initial shell request of $fields: ${if (page) "the page" else "/_full"}" }
    }
    check(NNOTAStore.pageShellQuery("dpl_b") == "?_rsc&dpl=dpl_b") { "the page shell request's query (Next's bare `_rsc` for RSC: 1 alone)" }
    for (status in listOf(408, 429, 500, 502, 503)) check(answer(status, ByteArray(0), mapOf("x-nextjs-deployment-id" to "dpl_b")) == "fail") { "$status fails the prepare" }
    check(answer(200, "<html>".toByteArray(), mapOf("Content-Type" to "text/html", "x-nextjs-deployment-id" to "dpl_b")) == "fail") { "HTML instead of RSC" }
    // a deep page's shell checked on a 512 KB thread: no crash (the store's executor has a large stack)
    val deepShell = ("1:" + "[".repeat(5000) + "]".repeat(5000) + "\n0:{\"P\":null,\"b\":\"dpl_b\",\"x\":\"\$1\"}\n").toByteArray()
    var deepAnswer = ""
    val t = Thread(null, { deepAnswer = answer(200, deepShell, mapOf("Content-Type" to rsc, "x-nextjs-deployment-id" to "dpl_b", "x-nextjs-postponed" to "2")) }, "deep", 512L shl 10)
    t.start(); t.join()
    check(deepAnswer == "shell" || deepAnswer == "fail") { "a 5,000-level shell checked from a 512 KB thread: $deepAnswer" }

    // the store: a damaged stored shell makes the deployment incomplete and is deleted; an empty one is "none"
    val tmp2 = File(System.getProperty("java.io.tmpdir"), "nn-ota-${java.util.UUID.randomUUID()}")
    val dir2 = File(tmp2, "ota")
    File(dir2, "d").mkdirs()
    File(app, "islands").mkdirs()
    File(app, "islands/a.js").writeText("embedded")
    val store2 = NNOTAStore(dir2, "A", mapOf("islands/a.js" to embeddedBlob), embeddedFiles, NNOTASigning.Trust(emptyList(), unsigned = true))
    val json2 = linkedMapOf<String, Any?>("v" to 2, "mode" to "release", "deployment" to "S", "pinnable" to false, "platform" to "android", "initialRoute" to "/",
        "routes" to emptyMap<String, Any?>(), "files" to mapOf("islands/a.js" to embeddedBlob), "styles" to "islands/a.js", "actions" to emptyMap<String, Any?>(),
        "moduleMap" to "islands/a.js")
    File(dir2, "d/S.json").writeBytes(bytes(json2))
    val shellFile = File(dir2, "d/S.initial.rsc")
    shellFile.writeBytes(shell)
    check(store2.runs("S") && store2.initialPayload("S")?.contentEquals(shell) == true) { "a whole stored shell: S runs" }
    shellFile.writeBytes(shell.copyOf(9174 % shell.size))
    check(!store2.runs("S") && !shellFile.exists()) { "a stored shell cut short: S does not run, the shell is deleted (fetched again)" }
    shellFile.writeBytes(ByteArray(0))
    check(store2.runs("S")) { "an empty shell: none, S runs" }
    shellFile.writeBytes(shell)
    check(store2.discardShell("S") && !store2.runs("S") && !store2.discardShell("S")) { "discarding a shell a launch could not parse" }
    // a blob damaged on disk (its bundle could not be built): deleted, fetched again by the next prepare
    File(dir2, "b").mkdirs()
    val goodData = "console.log(1)".toByteArray()
    val good = NNOTAStore.hashName(goodData) + ".js"
    val bad = NNOTAStore.hashName("x".toByteArray()) + ".js"
    File(dir2, "b/$good").writeBytes(goodData)
    File(dir2, "b/$bad").writeText("damaged")
    val damagedManifest = NNOTAStore.manifest(bytes(json2 + mapOf("files" to mapOf("islands/a.js" to embeddedBlob, "islands/g.js" to good, "islands/h.js" to bad))), "S")!!
    check(store2.discardDamaged(damagedManifest) == 1 && store2.blob(good) != null && store2.blob(bad) == null && store2.blob(embeddedBlob) != null) {
        "discardDamaged deletes only the downloaded blob whose content does not match its name"
    }
    // a blob read for its content is checked against its name once per process; a damaged one is deleted (refetched)
    check(store2.data(good)?.contentEquals(goodData) == true && store2.verifiedBlob(good) != null) { "a downloaded blob whose content matches its name" }
    File(dir2, "b/$bad").writeText("damaged")
    check(store2.verifiedBlob(bad) == null && store2.blob(bad) == null) { "a damaged blob read through its file (a chunk, a font): null, deleted" }
    File(dir2, "b/$bad").writeText("damaged")
    check(store2.data(bad) == null && store2.blob(bad) == null) { "a damaged blob read for its content (a module map): null, deleted" }
    check(store2.data(embeddedBlob)?.let { String(it) } == "embedded") { "the APK's copy as it is (signed with the app)" }
    check(store2.data("e".repeat(64) + ".js") == null) { "a missing blob" }
    // after a launch's first frame: every stored blob, also one no manifest names (a deployment the launch fell back from)
    val orphan = NNOTAStore.hashName("y".toByteArray()) + ".js"
    File(dir2, "b/$bad").writeText("damaged")
    File(dir2, "b/$orphan").writeText("damaged too")
    check(store2.discardDamaged() == 2 && store2.blob(bad) == null && store2.blob(orphan) == null && store2.blob(good) != null) { "discardDamaged() checks every stored blob" }
    tmp2.deleteRecursively()
    tmp.deleteRecursively()

    // MARK: Q20: embedded prerenders an adopted deployment renders as built (compiler/ota.ts clientHashes)

    fun clientManifest(client: Map<String, String>?, pages: List<String> = listOf("/", "/product/[id]", "/search")): Map<String, Any?> {
        val m = linkedMapOf<String, Any?>("v" to 2, "mode" to "release", "deployment" to "x", "initialRoute" to "/", "routes" to emptyMap<String, Any?>(),
            "styles" to "s", "moduleMap" to "m", "routing" to mapOf("pages" to pages.map { mapOf("page" to it, "segments" to emptyList<String>()) }))
        if (client != null) m["client"] = client
        return NNJSON.asObject(NNJSON.parse(bytes(m)))!!
    }
    val hashesA = mapOf("*" to "all-a", "/" to "home-1", "/product/[id]" to "product-1", "/search" to "search-1", "/old" to "old-1")
    val eA = clientManifest(hashesA, listOf("/", "/product/[id]", "/search", "/old"))
    val pSame = NNDeploymentPolicy.prerenders(eA, clientManifest(hashesA.filterKeys { it != "/old" } + mapOf("*" to "all-a")))
    check(pSame.second && pSame.first == setOf("/", "/product/[id]", "/search")) { "a server-only change: every prerender renders as built, a removed page not ($pSame)" }
    val pG = NNDeploymentPolicy.prerenders(eA, clientManifest(mapOf("*" to "all-g", "/" to "home-1", "/product/[id]" to "product-g", "/search" to "search-1")))
    check(!pG.second && pG.first == setOf("/", "/search")) { "a client component of one page (G): only that page is not shown ($pG)" }
    val pK = NNDeploymentPolicy.prerenders(eA, clientManifest(mapOf("*" to "all-k", "/" to "home-k", "/product/[id]" to "product-k", "/search" to "search-k")))
    check(!pK.second && pK.first.isEmpty()) { "a shared chunk of the root layout's client component, or the style table (K, T): no prerender ($pK)" }
    check(NNDeploymentPolicy.prerenders(eA, clientManifest(null)).first.isEmpty() && NNDeploymentPolicy.prerenders(clientManifest(null), clientManifest(null)).first.isEmpty()) {
        "manifests without client hashes (another compiler): no prerender"
    }
    check(NNDeploymentPolicy.sameClient("/search", eA, clientManifest(mapOf("/search" to "search-1"))) &&
        !NNDeploymentPolicy.sameClient("/product/[id]", eA, clientManifest(mapOf("/product/[id]" to "product-g"))) &&
        NNDeploymentPolicy.sameClient(null, eA, clientManifest(mapOf("*" to "all-a"))) && !NNDeploymentPolicy.sameClient("/nope", eA, eA)) {
        "a screen shown during a switch in place: kept only when its page's client files are the same"
    }
    // modal routes: a modal's screen is the page under it and the intercepting route over it, each with its own hash
    val gallery = listOf("/gallery", "/gallery/photos/[id]")
    val m1 = clientManifest(mapOf("*" to "all-1", "/gallery" to "g-1", "/gallery/photos/[id]" to "p-1", "/gallery/(.)photos/[id]" to "modal-1"), gallery)
    val m4 = clientManifest(mapOf("*" to "all-4", "/gallery" to "g-1", "/gallery/photos/[id]" to "p-1", "/gallery/(.)photos/[id]" to "modal-4"), gallery)
    val m2 = clientManifest(mapOf("*" to "all-1", "/gallery" to "g-1", "/gallery/photos/[id]" to "p-1", "/gallery/(.)photos/[id]" to "modal-1"), gallery)
    val galleryTable = NNRoutes.of(m1)
    check(!NNDeploymentPolicy.sameScreen("/gallery", listOf("/gallery/(.)photos/[id]"), m1, m4, galleryTable) &&
        NNDeploymentPolicy.sameScreen("/gallery", emptyList(), m1, m4, galleryTable) &&
        NNDeploymentPolicy.sameScreen("/gallery/photos/6", emptyList(), m1, m4, galleryTable)) { "m4: the photo modal over the gallery changed, the gallery and the full photo page did not" }
    check(NNDeploymentPolicy.sameScreen("/gallery", listOf("/gallery/(.)photos/[id]"), m1, m2, galleryTable)) { "a server-only redeploy: the modal's screen stays" }
    check(!NNDeploymentPolicy.sameScreen("/gallery", listOf("/gallery/(.)photos/[id]"), m1, clientManifest(mapOf("*" to "all-1", "/gallery" to "g-1"), gallery), galleryTable)) {
        "a manifest without the modal's hash (an older compiler): changed"
    }
    check(!NNDeploymentPolicy.sameScreen("/gallery", listOf("/gallery/(.)photos/[id]"), m1,
        clientManifest(mapOf("*" to "all-5", "/gallery" to "g-5", "/gallery/(.)photos/[id]" to "modal-1"), gallery), galleryTable)) {
        "the page under the modal changed (its style table, a layout): changed"
    }
    // a parked modal route's entry after a switch: still intercepted by the same route into the same slot, else shown
    // again as its URL's full page (the ota-modal skeptic's SK10a/b)
    fun intercepts(rules: List<Map<String, Any?>>): Map<String, Any?> = mapOf("routing" to mapOf("pages" to emptyList<Any?>(), "intercepts" to rules))
    val photoRule = mapOf<String, Any?>("regex" to "^/gallery/photos/(?<nxtPid>[^/]+?)(?:/)?$", "nextUrl" to "/gallery(?:/.*)?", "destination" to "/gallery/(.)photos/:nxtPid",
        "page" to "/gallery/(.)photos/[id]", "slot" to "modal", "depth" to 2.0, "host" to "/gallery")
    val artistRule = mapOf<String, Any?>("regex" to "^/gallery/artists/(?<nxtPname>[^/]+?)(?:/)?$", "nextUrl" to "/gallery/people(?:/.*)?",
        "destination" to "/gallery/people/(..)artists/:nxtPname", "page" to "/gallery/people/(..)artists/[name]", "slot" to "modal", "depth" to 3.0, "host" to "/gallery/people")
    val rulesM1 = intercepts(listOf(photoRule, artistRule))
    val ada = NNIntercepts.intercept(rulesM1, "/gallery/artists/ada", "/gallery/people")!!
    val photo1 = NNIntercepts.intercept(rulesM1, "/gallery/photos/1", "/gallery")!!
    check(NNDeploymentPolicy.keepsInterception(ada, "/gallery/artists/ada", "/gallery/people", rulesM1) &&
        NNDeploymentPolicy.keepsInterception(photo1, "/gallery/photos/1", "/gallery", intercepts(listOf(artistRule, photoRule)))) {
        "a deployment with the same intercepting routes keeps a parked modal entry"
    }
    check(!NNDeploymentPolicy.keepsInterception(ada, "/gallery/artists/ada", "/gallery/people", intercepts(listOf(photoRule))) &&
        !NNDeploymentPolicy.keepsInterception(photo1, "/gallery/photos/1", "/gallery", intercepts(emptyList())) &&
        !NNDeploymentPolicy.keepsInterception(photo1, "/gallery/photos/1", "/gallery", null)) { "its intercepting route removed (m7): its URL's full page" }
    val sheetRule = photoRule + mapOf("slot" to "sheet")
    val hostRule = photoRule + mapOf("depth" to 3.0, "nextUrl" to "/gallery/people(?:/.*)?")
    val pageRule = photoRule + mapOf("page" to "/gallery/(.)pictures/[id]", "destination" to "/gallery/(.)pictures/:nxtPid")
    check(!NNDeploymentPolicy.keepsInterception(photo1, "/gallery/photos/1", "/gallery", intercepts(listOf(sheetRule))) &&
        !NNDeploymentPolicy.keepsInterception(photo1, "/gallery/photos/1", "/gallery", intercepts(listOf(hostRule))) &&
        !NNDeploymentPolicy.keepsInterception(photo1, "/gallery/photos/1", "/gallery", intercepts(listOf(pageRule)))) {
        "moved to another slot, another host (no longer from this page) or another intercepting route: its URL's full page"
    }

    // MARK: integrity (NNOTASigning, compiler/ota-signing.ts): signing.json, which the Swift twin runs too
    val signing = NNJSON.asObject(NNJSON.parse(File(File(args[0]).absoluteFile.parentFile, "signing.json").readBytes()))!!
    val testKeys = NNJSON.asStringMap(signing["keys"])!!
    fun trust(names: List<String>, unsigned: Boolean = false) = NNOTASigning.Trust(names.map { testKeys[it]!! }, unsigned)
    for (c in (signing["manifests"] as List<*>).map { NNJSON.asObject(it)!! }) {
        val key = c["key"] as String
        val (m, outcome) = NNOTASigning.check((c["file"] as String).toByteArray(), key, c["platform"] as String,
            trust(NNJSON.asStringList(c["trust"])!!, c["unsigned"] == true), NNJSON.asDouble(c["floor"]))
        check(outcome == c["outcome"]) { "signing ${c["name"]}: $outcome" }
        check((m != null) == (outcome == "ok") && (m == null || m["deployment"] == key)) { "signing ${c["name"]}: the manifest only when ok" }
    }
    for (c in (signing["blobs"] as List<*>).map { NNJSON.asObject(it)!! }) {
        check(NNOTAStore.matches(c["name"] as String, (c["data"] as String).toByteArray()) == c["matches"]) { "blob ${c["name"]} matches: ${c["matches"]}" }
    }
    fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    val edCases = (signing["ed25519"] as List<*>).map { NNJSON.asObject(it)!! }
    for ((i, c) in edCases.withIndex()) {
        val ok = dev.nextnative.ota.NNEd25519.verify(hex(c["pub"] as String), hex(c["msg"] as String), hex(c["sig"] as String))
        check(ok == c["valid"]) { "ed25519 $i: $ok" }
    }
    // the JDK's Ed25519 agrees on random keys and messages, also with a flipped bit (Kotlin's verify is ours: Android has
    // none before API 33)
    val gen = java.security.KeyPairGenerator.getInstance("Ed25519")
    val rnd = java.util.Random(7)
    for (i in 0 until 24) {
        val kp = gen.generateKeyPair()
        val raw = kp.public.encoded.copyOfRange(12, 44) // SPKI: 12 bytes of prefix, then the key
        val msg = ByteArray(rnd.nextInt(300)).also { rnd.nextBytes(it) }
        val sig = java.security.Signature.getInstance("Ed25519").run { initSign(kp.private); update(msg); sign() }
        check(dev.nextnative.ota.NNEd25519.verify(raw, msg, sig)) { "ed25519 random $i: a JDK signature" }
        val bad = sig.copyOf().also { it[i % 64] = (it[i % 64].toInt() xor (1 shl (i % 8))).toByte() }
        check(!dev.nextnative.ota.NNEd25519.verify(raw, msg, bad)) { "ed25519 random $i: a flipped bit" }
    }
    val signedFile = (NNJSON.asObject((signing["manifests"] as List<*>)[0])!!["file"] as String).toByteArray()
    val t0 = System.nanoTime()
    repeat(20) { NNOTASigning.check(signedFile, "dpl_b", "ios", trust(listOf("A")), null) }
    println("OTA: a manifest's signature checked in ${"%.1f".format(java.util.Locale.ROOT, (System.nanoTime() - t0) / 20e6)} ms (JVM, mean of 20)")

    // the store's prepare against a host: it adopts only what the binary's key signed, never older than what it took (unless
    // signed again for a rollback), and every blob's whole sha256
    val host = NNJSON.asObject(signing["prepare"])!!
    val hostManifests = NNJSON.asStringMap(host["manifests"])!!
    val hostBlobs = NNJSON.asStringMap(host["blobs"])!!
    val signedRoot = java.nio.file.Files.createTempDirectory("nn-ota-signed").toFile()
    var serving = HashMap<String, String>()
    var blobsServed = HashMap(hostBlobs)
    var hostKey = ""
    val hostAsked = java.util.Collections.synchronizedList(ArrayList<String>())
    fun signedStore(unsigned: Boolean = false, next: List<String>? = null): NNOTAStore {
        val st = NNOTAStore(File(signedRoot, java.util.UUID.randomUUID().toString()), "A0", emptyMap(), object : NNEmbeddedFiles { override fun read(path: String): ByteArray? = null },
            trust(NNJSON.asStringList(host["trust"])!!, unsigned), nextSupported = next)
        st.http = NNOTAStore.Http { url, _ ->
            hostAsked.add(url)
            val path = java.net.URI(url).path
            val body = when {
                path.startsWith("/_next/static/nn/b/") -> blobsServed[path.substringAfterLast('/')]
                path.endsWith("/ios.json") -> serving[hostKey] // (the vectors' manifests are iOS's: prepared as one)
                else -> null
            }
            NNOTAStore.Response(if (body != null) 200 else 404, mapOf("x-nextjs-deployment-id" to hostKey), body?.toByteArray() ?: ByteArray(0))
        }
        st.state = NNDeploymentState(current = "A0", binary = "1")
        return st
    }
    /** Serves manifest `name` as deployment `key`, prepares it (NNDeployments.ready: pending, the floor at its seq). */
    fun prepareSigned(st: NNOTAStore, key: String, name: String = key): String {
        hostKey = key
        serving = hashMapOf(key to hostManifests[name]!!)
        return try {
            st.prepare(key, "https://app.example", false, platform = "ios")
            val seq = st.manifest(key)?.let { NNJSON.asDouble(it["seq"]) } ?: 0.0
            st.update { it.pending = key; if (seq > (it.seq ?: 0.0)) it.seq = seq }
            "prepared"
        } catch (e: NNOTAStore.Failure) { (if (e.refused) "refused: " else "failed: ") + e.message } catch (e: Exception) { "failed: $e" }
    }
    // The shared signed fixture uses ios.json. Report a fold after launch and change posture during the same prepare.
    run {
        val st = signedStore()
        var hints = NNDeviceHints.launch(390, hinge = false)
        st.configureHeaders("test-agent") {
            listOf("X-Next-Native" to ("android" + hints.fields.entries.joinToString("") { "; ${it.key}=${it.value}" }))
        }
        val hostHttp = st.http
        val sent = java.util.Collections.synchronizedList(mutableListOf<String?>())
        st.http = NNOTAStore.Http { url, headers ->
            sent.add(headers.toMap()["X-Next-Native"])
            if (url.endsWith("/ios.json")) hints = hints.withFold(true)
            hostHttp.get(url, headers)
        }
        hints = hints.withFold(false)
        check(prepareSigned(st, "NEW") == "prepared") { "prepare across hinge updates" }
        check(sent.firstOrNull() == "android; kind=foldable; posture=open") { "open fold on manifest: $sent" }
        check(sent.size > 1 && sent.drop(1).all { it == "android; kind=foldable; posture=partially-open" }) {
            "new posture on subsequent OTA requests: $sent"
        }
    }
    var device = signedStore()
    val evil = prepareSigned(device, "EVIL")
    check(evil.startsWith("refused: EVIL is not signed with a key this app trusts") && !device.runs("EVIL")) { "a deployment signed with another key: $evil" }
    check(prepareSigned(device, "NEW") == "prepared" && device.runs("NEW") && device.state.seq == 2000.0) { "a signed deployment: prepared, the floor at its seq" }
    val replay = prepareSigned(device, "OLD")
    check(replay.startsWith("refused: OLD is older than the deployment this app runs") && !device.runs("OLD")) { "a replayed older deployment: $replay" }
    // a blob changed on the way
    device = signedStore()
    val newIslands = NNOTAStore.hashName("/* NEW */".toByteArray()) + ".js"
    blobsServed[newIslands] = "/* NEW, changed on the way */"
    val changed = prepareSigned(device, "NEW")
    check(changed.startsWith("refused: blob $newIslands") && !device.runs("NEW") && device.blob(newIslands) == null) { "a blob whose content is not its sha256: $changed" }
    blobsServed = HashMap(hostBlobs)
    // a deployment the device prepared earlier (OLD), then NEW: OLD is no longer admitted; the host's rollback of OLD (signed
    // again, later) is fetched again past caches and adopted
    device = signedStore()
    check(prepareSigned(device, "OLD") == "prepared" && prepareSigned(device, "NEW") == "prepared") { "OLD, then NEW" }
    check(device.runs("OLD") && !device.admits("OLD", "ios") && device.admits("NEW", "ios")) { "OLD's files are here, but it is older than the floor" }
    check(prepareSigned(device, "OLD").startsWith("refused: OLD is older")) { "the host rolled back without signing again: refused" }
    hostAsked.clear()
    val rolledBack = prepareSigned(device, "OLD", "OLD-rollback")
    check(rolledBack == "prepared" && device.manifest("OLD")?.get("rollback") == true && device.state.seq == 3000.0) { "a signed rollback: adopted ($rolledBack)" }
    check(hostAsked.firstOrNull()?.contains("/OLD/ios.json?_nns=") == true) { "a stored manifest fetched again past caches: $hostAsked" }
    check(prepareSigned(device, "NEW").startsWith("refused: NEW is older")) { "after the rollback, NEW (signed before it) needs signing again too" }
    // the embedded deployment as the server's answer (a check answered with A0, NNDeployments.ready: prepared unless it runs
    // and is admitted): a rollback like any other once the device took a newer one. Its manifest is asked of the host (past
    // caches), refused when signed before NEW, adopted when signed again; its files are the app's own (nothing else fetched)
    device = signedStore()
    check(device.runs("A0") && device.admits("A0", "ios")) { "the embedded deployment, nothing newer taken: admitted, no prepare" }
    check(prepareSigned(device, "NEW") == "prepared" && device.state.seq == 2000.0) { "then NEW" }
    check(!device.admits("A0", "ios")) { "after NEW: the embedded deployment (no seq: a build of local code) is not admitted" }
    val backToEmbedded = prepareSigned(device, "A0")
    check(backToEmbedded.startsWith("refused: A0 is older than the deployment this app runs")) { "production back on the embedded deployment: refused ($backToEmbedded)" }
    hostAsked.clear()
    val embeddedRolledBack = prepareSigned(device, "A0", "A0-rollback")
    check(embeddedRolledBack == "prepared" && device.state.seq == 4000.0 && device.admits("A0", "ios") && !device.admits("NEW", "ios")) {
        "the embedded deployment signed again for a rollback: adopted, the floor at its seq ($embeddedRolledBack)"
    }
    check(hostAsked.size == 1 && hostAsked[0].contains("/A0/ios.json?_nns=")) { "only its manifest, past caches: $hostAsked" }
    check(device.manifest("A0")?.get("prerenders") != null && device.missingPages("A0").isEmpty()) { "its pages are the app bundle's: none to fetch" }
    // a deployment built with a Next minor this binary does not read: refused as one for another runtime (the update gate
    // decides, NNDeployments.adopt), never pending; a patch of a minor it reads is adopted; a binary before the check adopts it
    device = signedStore(next = listOf("16.4", "16.5"))
    val next66 = prepareSigned(device, "N66")
    check(next66 == "failed: N66 is built with Next 16.6.0, which needs another native runtime" && !device.runs("N66") && device.state.pending == null
        && device.state.current == "A0") { "Next 16.6 on a binary that reads 16.4 and 16.5: not adopted, the app stays on A0 ($next66)" }
    check(device.manifest("N66") != null && !device.runs("N66")) { "its manifest is kept (no download at every launch), it never runs" }
    check(prepareSigned(device, "N659") == "prepared" && device.runs("N659")) { "Next 16.5.9, a patch of 16.5: adopted" }
    check(prepareSigned(signedStore(), "N66") == "prepared") { "a binary before the check (no nextSupported) adopts the 16.6 deployment" }
    // a debug or preview build: unsigned deployments, any age
    device = signedStore(unsigned = true)
    check(prepareSigned(device, "EVIL") == "prepared") { "a debug or preview build adopts what its server publishes" }
    check(device.admits("A0", "ios")) { "a debug or preview build: the embedded deployment at any age" }
    check(NNOTAStore(device.dir, "A0", emptyMap(), object : NNEmbeddedFiles { override fun read(path: String): ByteArray? = null }, trust(listOf("A"))).state.seq == 9000.0) { "state.json keeps seq" }
    signedRoot.deleteRecursively()
    // antigravity-security L9: an OTA path names a file of the origin's server, its port included
    val o = "https://app.example"
    check(NNOTAStore.url(o, "/_next/x.js") == "https://app.example/_next/x.js" && NNOTAStore.url("$o:443", "/a") == "https://app.example:443/a") { "OTA url: same server" }
    check(listOf("https://app.example:8443/x", "//evil.example/x", "http://app.example/x").all { p -> try { NNOTAStore.url(o, p); false } catch (e: NNOTAStore.Failure) { true } }) { "OTA url: another port / host / scheme refused" }

    if (failures.isEmpty()) {
        println("OTA: $checks checks passed")
    } else {
        failures.forEach { println("FAIL $it") }
        println("OTA: ${failures.size} of $checks checks failed")
        exitProcess(1)
    }
}

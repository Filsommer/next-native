// The update gate (SPEC §15.4), the twin of ios/Runtime/App/NNUpdateGate.swift:
// an old binary that the store has replaced shows a blocking "Update required" card (NNUpdateRequired) when its versionCode is below
// `updates.minimumBuild.android`, when the latest deployment no longer runs on it, or when this device has known about
// the newer binary for longer than `updates.graceWeeks` (8; counted from the first lookup that found it, persisted, as
// Play's clientVersionStalenessDays). It blocks only when the store confirms a newer versionCode that this device can
// install (its minimum API level against the device's), so a misconfigured policy, a build still in review or a device
// the new version left behind never locks anyone out. The button opens the app's store page (`market://details?id=`,
// else Play's web page), and the dialog is there again when the user comes back. An app that draws the `store` case
// itself (`next-native/updates`) gets no dialog: the state says `store` with the store page's URL (contract §1.2).
//
// Play has no public version lookup (the App Store's `itunes.apple.com/lookup` has no Play twin), so the store's answer
// comes from `updates.android.lookupUrl`: JSON `{"versionCode": 58, "minSdk": 26}` (`version` and `minimumOsVersion` are
// read too). Without one the gate never asks and never blocks. Play In-App Updates (IMMEDIATE) needs Play's library,
// which this Gradle-free, AndroidX-free build does not ship (SPEC §15.7).
//
// Asked after the latest check, at most once a day while it does not block (every launch once it does, and at once when
// the latest deployment does not run; an answer without this app counts as a lookup that did not block, a network
// failure does not count). `--es NNStoreLookup <url>` replaces the lookup URL (tests, the bench's fake store) and asks on every launch; `--es NNUpdateGateSeen "<versionCode> <seconds since 1970>"` replaces when it was
// first seen.

package dev.nextnative.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import dev.nextnative.model.NNJSON
import dev.nextnative.ota.NNDeploymentPolicy
import dev.nextnative.ota.NNDeploymentState
import dev.nextnative.ota.NNOTAStore
import dev.nextnative.ota.NNUpdates

object NNUpdateGate {
    /** `--es NNStoreLookup <url>`. */
    @Volatile var lookupOverride: String? = null
    /** `--es NNUpdateGateSeen "<versionCode> <seconds>"`. */
    @Volatile var seenOverride: String? = null

    private val main = Handler(Looper.getMainLooper())
    // main
    /** False once a check found that the latest deployment does not run on this binary (kept: a later answer decides
     *  with it). */
    private var latestRuns = true
    private var updates: NNUpdates? = null
    /** The store's answer this launch: its versionCode and the API level it needs. */
    private var answer: Pair<String, String?>? = null
    private var running = false
    /** Decided to block (it stays for this process). */
    private var blocking = false
    private var dialog: NNUpdateRequired? = null
    private var app: Context? = null

    val isShowing: Boolean get() = dialog?.isShowing == true
    /** Test hooks: the dialog's window while it shows. */
    val dialogViewForTests: android.view.View? get() = dialog?.takeIf { it.isShowing }?.window?.decorView
    /** It decided to block: `Updates.state` is `store`. Main. */
    val blocks: Boolean get() = blocking
    /** The app's store page (Play's web URL; `openStore` tries the Play app's `market://` first). */
    val storeUrl: String? get() = (app ?: NNNavigator.activity)?.packageName?.let { "https://play.google.com/store/apps/details?id=$it" }

    fun check(context: Context?, bundle: NNBundle?, latestRuns: Boolean) {
        val b = bundle ?: return
        if (b.manifest["mode"] != "release") return
        val c = (context ?: NNNavigator.activity)?.applicationContext ?: return
        app = c
        updates = NNUpdates.of(b.manifest)
        this.latestRuns = this.latestRuns && latestRuns
        if (answer != null) return decide()
        val url = lookupOverride ?: updates?.lookupUrl ?: return
        val prefs = c.getSharedPreferences("next-native-ota", Context.MODE_PRIVATE)
        if (running) return
        if (lookupOverride == null && this.latestRuns && System.currentTimeMillis() / 1000 - prefs.getLong("checkedAt", 0) <= 86_400) return
        running = true
        NNHttp.pool.execute {
            val r = try { NNHttp.withoutCookies { NNOTAStore.Http.Default.get(url, listOf("User-Agent" to NNHttp.userAgent)) } } catch (e: Exception) { null }
            val o = r?.takeIf { it.status == 200 }?.let { try { NNJSON.asObject(NNJSON.parse(it.body)) } catch (e: Exception) { null } }
            val first = NNJSON.asObjectList(o?.get("results"))?.firstOrNull() ?: o
            fun text(v: Any?): String? = (v as? String) ?: NNJSON.asInt(v)?.toString()
            val version = text(first?.get("versionCode")) ?: text(first?.get("version"))
            val minSdk = text(first?.get("minSdk")) ?: text(first?.get("minimumOsVersion"))
            main.post {
                running = false
                // the store answered without this app: it cannot block, so this counts as the day's lookup (as iOS's;
                // a network failure is asked again)
                if (version == null) { if (o != null) prefs.edit().putLong("checkedAt", System.currentTimeMillis() / 1000).apply(); return@post }
                answer = version to minSdk
                decide()
            }
        }
    }

    /** Decides with the store's answer (again when a later check says the latest deployment does not run). */
    private fun decide() {
        val (store, minSdk) = answer ?: return
        val c = app ?: return
        if (blocking) return
        val prefs = c.getSharedPreferences("next-native-ota", Context.MODE_PRIVATE)
        val mine = NNRuntime.build.toString()
        val now = System.currentTimeMillis() / 1000
        // a newer binary this device cannot install (it needs a newer Android) is none: no block, no grace counted
        val installable = NNDeploymentPolicy.installable(minSdk, Build.VERSION.SDK_INT.toString())
        val newer = NNDeploymentPolicy.compare(store, mine) > 0 && installable
        // when this binary first learned of a newer one ("<its versionCode> <seconds>"; a new binary starts over)
        val recorded = seenOverride ?: prefs.getString("seen", null)
        val seen = recorded?.takeIf { it.startsWith("$mine ") }?.substring(mine.length + 1)?.toDoubleOrNull()
        if (!newer) prefs.edit().remove("seen").apply() else if (seen == null) prefs.edit().putString("seen", "$mine $now").apply()
        val seenDays = if (newer) (now - (seen ?: now.toDouble()).toLong()) / 86_400.0 else null
        val u = updates
        val blocks = NNDeploymentPolicy.blocks(newer, mine, u?.minimumBuild, latestRuns, seenDays, u?.graceWeeks)
        NNDeployments.log("update-gate", "\"store\":${NNDeploymentState.quote(store)},\"mine\":${NNDeploymentState.quote(mine)},\"installable\":$installable," +
            "\"seenAt\":${(seen ?: now.toDouble()).toLong()},\"seenDays\":${seenDays?.toLong() ?: -1},\"latestRuns\":$latestRuns,\"blocks\":$blocks")
        if (!blocks) { prefs.edit().putLong("checkedAt", now).apply(); return }
        blocking = true
        NNDeployments.changed() // the state's `store`; the dialog unless the app handles it
    }

    /** The dialog follows what the app handles (NNDeployments.changed): handled while it shows, it goes; not handled
     *  (again) while blocking, it shows. Main. */
    fun reconcile() {
        if (!blocking) return
        if ("store" in NNDeployments.handled) dialog?.let { dialog = null; it.dismiss() } else if (!isShowing) present()
    }

    /** The app's store page: the Play app (`market://`), else Play's web page. False when nothing opened it. Main. */
    fun openStore(): Boolean {
        val a = NNNavigator.activity ?: return false
        val pkg = a.packageName
        return listOf("market://details?id=$pkg", "https://play.google.com/store/apps/details?id=$pkg").any { url ->
            try { a.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true } catch (e: Exception) { false }
        }
    }

    /** The blocking dialog (it ships in the binary, so it works whatever the content): its one button opens the app's
     *  store page, and the dialog shows again when the app comes back. */
    private fun present() {
        val a = NNNavigator.activity ?: return
        if (isShowing || a.isFinishing || "store" in NNDeployments.handled) return
        val name = try { a.applicationInfo.loadLabel(a.packageManager).toString() } catch (e: Exception) { "This app" }
        // the card stays while the store opens: it is there when the user comes back
        dialog = NNUpdateRequired(a, titleText = "Update required", bodyText = "A new version of $name is available; update to keep using it.",
            buttonText = "Update on Google Play", busyOnTap = false) { openStore() }.also { it.show() }
    }

    /** The app came back (from the store page): a block shows again. Main. */
    fun resumed() { if (blocking && !isShowing) main.post { present() } }
}

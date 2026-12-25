package dev.nextnative.app

// Android App Links (next-native.config.json `links`: src/cli/links.ts, docs/guides/universal-links.md; iOS
// Navigation/NNUniversalLinks.swift): the verified https intent filter (build-direct.mjs appLinksFilter) hands the app
// links to its domains and paths; such a link opens its route as a deep link does (NNNavigator.deepLinkRoute), query
// and fragment kept, cold (MainActivity.onCreate) and while running (onNewIntent). Android 15+ keeps a path
// `links.exclude` names out (the filter's exclusion groups); before 15, or a path the filter reads otherwise (`..`,
// `//`), it reaches the app and goes on to the browser (pinned to it: the system would hand it back); at a cold
// launch the app's task then ends, so Back in the browser returns to where the link was tapped.
// The rules come from the manifest's meta-data `dev.nextnative.links` (nav/NNLinkRules.kt).

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.util.Log
import dev.nextnative.nav.NNLinkRules

object NNUniversalLinks {
    @Volatile var rules: NNLinkRules? = null
    @Volatile private var loaded = false

    /** The manifest's copy, once (MainActivity.onCreate, before the launch intent's link is read). */
    fun load(context: Context) {
        if (loaded) return
        val json = try {
            @Suppress("DEPRECATION")
            context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA).metaData?.getString("dev.nextnative.links")
        } catch (e: Exception) { null }
        rules = NNLinkRules.parse(json)
        loaded = true
    }

    fun match(url: String) = rules?.match(url)

    /** Whether `url` is a link of the app's domains (an https URL `links` covers). */
    fun covers(url: String) = match(url) != null

    /** A link of the app's domains that stays on the web, in the browser: the default one (else the first), never this
     *  app (an unpinned intent would come back here). `newTask`: in the browser's own task (the cold launch's hand-off,
     *  whose activity then ends its task: MainActivity.onCreate). False when no browser took it. Main. */
    fun openOutside(a: Activity, url: String, newTask: Boolean = false): Boolean {
        val pm = a.packageManager
        val probe = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.invalid/")).addCategory(Intent.CATEGORY_BROWSABLE)
        val browser = pm.resolveActivity(probe, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName?.takeIf { it != a.packageName && it != "android" }
            ?: pm.queryIntentActivities(probe, 0).map { it.activityInfo.packageName }.firstOrNull { it != a.packageName }
        if (browser == null) { Log.w("NNUniversalLinks", "no browser for ${dev.nextnative.model.NNOrigin.redacted(url)}"); return false }
        val view = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(browser)
        if (newTask) view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try { a.startActivity(view); true }
        catch (e: Exception) { Log.w("NNUniversalLinks", "cannot open ${dev.nextnative.model.NNOrigin.redacted(url)}: ${e.javaClass.simpleName}"); false }
    }
}

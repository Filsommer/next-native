// Next Native Go, the twin of ios/Runtime/Dev/NNGo.swift: one prebuilt dev shell that
// opens any next-native app from its `next-native go` session. A shell whose manifest has the `dev.nextnative.go`
// meta-data starts on Go's home (an address field, the recent projects) instead of a dev server; opening a project
// asks its companion for `/__nn/go` (the session's servers and what needs a dev build), gives the project its own
// storage (localStorage, IndexedDB, OPFS, cookies) and starts the dev client as a dev build does. "Go home" in the dev
// menu comes back here. Debug builds only.

package dev.nextnative.dev

import dev.nextnative.app.NNSystemBars
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import dev.nextnative.app.NNDevHooks
import dev.nextnative.app.NNHttp
import dev.nextnative.model.NNJSON
import dev.nextnative.js.NNJSONWriter
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

object NNGo {
    @Volatile var enabled = false
        private set
    private lateinit var app: Context
    private val main = Handler(Looper.getMainLooper())
    private var homeActivity: Activity? = null
    /** `-e NNGoOpen <address>` (adb am start): opened as if typed, once per process (automation); `-e NNGoShowcaseOpen <id>`
     *  the same for a showcase entry. */
    private var autoOpened = false
    private var autoShowcase = false

    fun init(context: Context) {
        app = context.applicationContext ?: context
        enabled = try {
            app.packageManager.getApplicationInfo(app.packageName, android.content.pm.PackageManager.GET_META_DATA).metaData?.getBoolean("dev.nextnative.go") == true
        } catch (e: Exception) { false }
        // the project's activity leaving (Back at its root, "Go home", a link to Go's home): its session ends at once
        // (its screens close with the activity: MainActivity.onDestroy, which the system may hold until Go's list is idle)
        if (enabled) (app as? android.app.Application)?.registerActivityLifecycleCallbacks(object : android.app.Application.ActivityLifecycleCallbacks {
            override fun onActivityPaused(a: Activity) { if (a.isFinishing) projectLeft(a) }
            override fun onActivityDestroyed(a: Activity) { if (!a.isChangingConfigurations) projectLeft(a) }
            override fun onActivityCreated(a: Activity, b: android.os.Bundle?) {}
            override fun onActivityStarted(a: Activity) {}
            override fun onActivityResumed(a: Activity) {}
            override fun onActivityStopped(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: android.os.Bundle) {}
        })
    }

    /** `app`: the project's key (`/__nn/go`): a new session of it (another token or port, a renamed app) takes its row. */
    data class Recent(val url: String, val name: String, val app: String? = null)

    private val prefs get() = app.getSharedPreferences("next-native-go", Context.MODE_PRIVATE)

    /** The tab Go's home shows (Projects 0, Showcase 1): the one a project was opened from; `-e NNGoTab 1` (automation). */
    private var tab: Int
        get() = prefs.getInt("tab", 0)
        set(v) { prefs.edit().putInt("tab", v).apply() }

    // Showcase

    /** The showcase's `next-native go` session: the one set in the tab, else the build's (NN_GO_SHOWCASE: the manifest's
     *  dev.nextnative.go.showcase). */
    var showcaseAddress: String?
        get() = prefs.getString("showcase", null) ?: try {
            app.packageManager.getApplicationInfo(app.packageName, android.content.pm.PackageManager.GET_META_DATA).metaData?.getString("dev.nextnative.go.showcase")
        } catch (e: Exception) { null }
        set(v) { prefs.edit().apply { if (v == null) remove("showcase") else putString("showcase", v) }.apply() }

    /** One row of the showcase's `/showcase.json` (go/showcase/app/showcase.json/route.ts). */
    data class ShowcaseEntry(val id: String, val title: String, val summary: String, val route: String, val source: String)

    /** The last list read (shown at once, and while the session cannot be reached). */
    private var showcaseEntries: List<ShowcaseEntry>
        get() = entriesOf(try { NNJSON.parse(prefs.getString("showcaseEntries", "[]")!!) } catch (e: Exception) { null })
        set(v) { prefs.edit().putString("showcaseEntries", NNJSONWriter.write(v.map { mapOf("id" to it.id, "title" to it.title, "summary" to it.summary, "route" to it.route, "source" to it.source) })).apply() }
    private fun entriesOf(list: Any?) = NNJSON.asObjectList(list)?.mapNotNull { e ->
        val id = e["id"] as? String ?: return@mapNotNull null
        ShowcaseEntry(id, e["title"] as? String ?: id, e["summary"] as? String ?: "", e["route"] as? String ?: "/", e["source"] as? String ?: "/")
    } ?: emptyList()
    /** The showcase's next server (its pages and `/source/<id>`), once the session answered. */
    @Volatile private var showcaseServer: String? = null
    private var showcaseStatus: String? = null

    /** (a worker thread) The showcase's session, then its next server's entries. */
    private fun loadShowcase(): Result<List<ShowcaseEntry>> {
        val url = showcaseAddress?.let(::normalized) ?: return Result.failure(Exception("No showcase server is set: tap Showcase server below and enter the address go/showcase/scripts/host.sh prints."))
        val server = info(url).getOrElse { return Result.failure(it) }["server"] as? String ?: return Result.failure(Exception("The showcase session gave no server."))
        return try {
            // a first request compiles the route in next dev: longer than a project's /__nn/go
            val c = URL("$server/showcase.json").openConnection() as HttpURLConnection
            c.connectTimeout = 8000; c.readTimeout = 30000
            if (c.responseCode != 200) return Result.failure(Exception("${URL(server).host} has no showcase (/showcase.json)."))
            val entries = entriesOf(NNJSON.asObject(NNJSON.parse(c.inputStream.use { it.readBytes() }))?.get("entries"))
            showcaseServer = server
            main.post { showcaseEntries = entries }
            Result.success(entries)
        } catch (e: Exception) { Result.failure(Exception("Could not read the showcase: ${e.message}")) }
    }

    var recents: List<Recent>
        get() = NNJSON.asObjectList(try { NNJSON.parse(prefs.getString("recents", "[]")!!) } catch (e: Exception) { null })
            ?.mapNotNull { r -> (r["url"] as? String)?.let { Recent(it, r["name"] as? String ?: it, r["app"] as? String) } } ?: emptyList()
        set(v) { prefs.edit().putString("recents", NNJSONWriter.write(v.take(12).map { mapOf("url" to it.url, "name" to it.name, "app" to it.app) })).apply() }

    /** A typed or scanned address: `192.0.2.20:3101/?token=…`, with or without `http://`, or the QR code's
     *  `nngo://…`; null if it is none. */
    fun normalized(text: String): String? {
        var s = text.trim()
        if (s.isEmpty()) return null
        if (s.startsWith("$SCHEME://", ignoreCase = true)) s = "http://" + s.substring(SCHEME.length + 3)
        if (!s.contains("://")) s = "http://$s"
        val u = try { URL(s) } catch (e: Exception) { return null }
        if (u.protocol !in listOf("http", "https") || u.host.isNullOrEmpty()) return null
        return "${u.protocol}://${u.host}${if (u.port > 0) ":${u.port}" else ""}${u.path.ifEmpty { "/" }}${u.query?.let { "?$it" } ?: ""}"
    }

    /** Go's home in the activity (no bundle yet, or "Go home"): true. */
    fun showHome(activity: Activity): Boolean {
        homeActivity = activity
        // over the activity's own content (its screens draw there once a project opens: MainActivity.show)
        val content = activity.findViewById<android.view.ViewGroup>(android.R.id.content)
        content.findViewWithTag<View>("go-home")?.let(content::removeView)
        activity.intent?.getStringExtra("NNGoTab")?.toIntOrNull()?.let { tab = it; activity.intent.removeExtra("NNGoTab") }
        content.addView(HomeView(activity, tab), android.view.ViewGroup.LayoutParams(-1, -1))
        val auto = activity.intent?.getStringExtra("NNGoOpen")
        if (auto != null && !autoOpened) { autoOpened = true; main.post { open(activity, auto) } }
        pendingLink?.let { l -> pendingLink = null; main.post { open(activity, l) } }
        return true
    }

    /** The QR code's scheme (`next-native go` prints `nngo://<computer>:<port>/?token=…`): the camera app opens Go with it. */
    const val SCHEME = "nngo"
    private var pendingLink: String? = null

    /** An `nngo://` link (the activity's launch or new intent; NNDev.activityCreated): the project opens as if typed, from
     *  Go's home (over a project: a new activity, goHome). True when it was one. */
    fun link(activity: Activity, intent: android.content.Intent?): Boolean {
        val data = intent?.data?.takeIf { intent.action == android.content.Intent.ACTION_VIEW && it.scheme.equals(SCHEME, ignoreCase = true) } ?: return false
        intent.data = null // (taken: an activity made again from this intent opens nothing)
        pendingLink = data.toString()
        tab = 0
        // (the link reaches Go's home activity, singleTask: the system finished a project's activity over it)
        if (project != null) goHome() else if (activity.window.decorView.findViewWithTag<View>("go-home") != null) showHome(activity) // at home already
        return true // (a launch: the home it shows next opens it)
    }

    /** The project on screen: its own activity (NNGoProject) over Go's home, and what it opens with (NNGo.start →
     *  projectCreated). */
    private class Pending(val config: NNDevConfig, val title: String, val subtitle: String)
    private var pending: Pending? = null
    private var project: java.lang.ref.WeakReference<Activity>? = null

    /** The dev menu's "Go home": the project's activity finishes (Back at its root does the same through the system, with
     *  its predictive animation); Go's home shows the tab the project was opened from. */
    fun goHome() {
        val a = project?.get()
        if (a != null) projectLeft(a)
        if (a != null && !a.isFinishing) a.finish()
        homeActivity?.takeIf { !it.isFinishing && !it.isDestroyed }?.let { showHome(it) }
    }

    /** The project's activity is leaving: its session ends, its storage is put away (once, and not for a newer one's). */
    private fun projectLeft(a: Activity) {
        if (a !is NNGoProject || project?.get() !== a) return
        project = null
        NNDevClient.stopShared()
        switchStorage(null)
    }

    /** (NNDev, main) An activity was created: the project's (NNGoProject) starts its session with Go's loading screen
     *  over it; true when it was that one. Made again by the system without a project to open (the process had ended):
     *  it finishes, Go's list shows. */
    fun projectCreated(a: Activity): Boolean {
        if (a !is NNGoProject) return false
        val p = pending ?: run { a.finish(); return true }
        pending = null
        project = java.lang.ref.WeakReference(a)
        val loading = LoadingView(a, p.title, p.subtitle)
        a.findViewById<android.view.ViewGroup>(android.R.id.content).addView(loading, android.view.ViewGroup.LayoutParams(-1, -1))
        NNDevClient.start(p.config, a)
        NNDevClient.shared?.onLaunchStep = { s -> loading.step(s); if (s == "content" || s == "failed") NNDevClient.shared?.onLaunchStep = null }
        return true
    }

    private var busy = false

    /** (a worker thread) The session's `/__nn/go`. */
    private fun info(url: String): Result<Map<String, Any?>> = try {
        val u = URL(url)
        val info = URL(u.protocol, u.host, u.port, "/__nn/go${u.query?.let { "?$it" } ?: ""}")
        val c = info.openConnection() as HttpURLConnection
        c.connectTimeout = 8000; c.readTimeout = 8000
        val status = c.responseCode
        val body = (if (status < 400) c.inputStream else c.errorStream)?.use { it.readBytes() } ?: ByteArray(0)
        if (status == 403) Result.failure(Exception("The session refused this address (${String(body)}). Scan the QR code again: the token changes with every session."))
        else if (status != 200) Result.failure(Exception("${u.host} answered $status without a Go session: start it with `npx next-native go`."))
        else Result.success(NNJSON.asObject(NNJSON.parse(body)) ?: emptyMap())
    } catch (e: Exception) {
        Result.failure(Exception("Could not reach ${try { URL(url).authority } catch (_: Exception) { url }}.\n\nIs `npx next-native go` running, and is this phone on the same Wi-Fi?\n\n${e.message}"))
    }

    /** Opens the project at its initial route, or at `route` (a showcase entry: not one of the recents). */
    fun open(activity: Activity, text: String, route: String? = null, title: String? = null, done: () -> Unit = {}) {
        if (busy) return
        val url = normalized(text) ?: return alert(activity, "Could not open the project", "That is not an address. Enter the one `npx next-native go` prints, e.g. 192.0.2.20:3101/?token=…")
        busy = true
        (activity.window.decorView.findViewWithTag<View>("go-home") as? HomeView)?.connecting(true)
        Thread {
            val result = info(url)
            main.post {
                busy = false
                done()
                (activity.window.decorView.findViewWithTag<View>("go-home") as? HomeView)?.connecting(false)
                result.onFailure { alert(activity, "Could not open ${if (route == null) "the project" else "the showcase"}", it.message ?: "") }
                result.onSuccess { info -> confirm(activity, url, info, route, title) }
            }
        }.start()
    }

    private fun confirm(activity: Activity, url: String, info: Map<String, Any?>, route: String? = null, title: String? = null) {
        val name = info["name"] as? String ?: "This project"
        val limits = NNJSON.asObjectList(info["needsDevBuild"]).orEmpty()
        val go = { start(activity, url, name, info, route, title) }
        if (limits.isEmpty()) return go()
        AlertDialog.Builder(activity)
            .setTitle("$name needs a dev build for some parts")
            .setMessage("Go has only the framework's native code. Without a dev build these do not work:\n\n" +
                limits.joinToString("\n") { "• ${it["what"]}: ${it["detail"]}" } + "\n\nFor them: npx next-native dev android")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Open anyway") { _, _ -> go() }
            .show()
    }

    /** "View source": the entry's `/source/<id>` page in the browser. */
    private fun showSource(activity: Activity, e: ShowcaseEntry) {
        Thread {
            if (showcaseServer == null) loadShowcase()
            val server = showcaseServer
            main.post {
                val url = server?.let { NNGoSource.url(e.source, it) }
                if (url == null) alert(activity, "The showcase server is not reachable", if (server == null) showcaseStatus ?: "" else "Its source \"${e.source}\" is not a page of the showcase server.")
                else try { activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))) }
                catch (x: Exception) { alert(activity, "No browser", x.message ?: "") }
            }
        }.start()
    }

    private fun editServer(activity: Activity) {
        val f = EditText(activity).apply {
            setText(showcaseAddress ?: ""); isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        val pad = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, 20f, activity.resources.displayMetrics).toInt()
        val box = android.widget.FrameLayout(activity).apply { setPadding(pad, pad / 2, pad, 0); addView(f) }
        val d = AlertDialog.Builder(activity).setTitle("Showcase server").setMessage("The address go/showcase/scripts/host.sh prints.").setView(box)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ -> showcaseAddress = f.text.toString().trim().ifEmpty { null }; showcaseServer = null; showHome(activity) }
        if (prefs.contains("showcase")) d.setNeutralButton("Use the app's") { _, _ -> showcaseAddress = null; showcaseServer = null; showHome(activity) }
        d.show()
    }

    private fun start(activity: Activity, url: String, name: String, info: Map<String, Any?>, route: String? = null, title: String? = null) {
        val server = info["server"] as? String
        val companion = NNJSON.asObject(info["companions"])?.get("android") as? String
        if (server == null || companion == null) return alert(activity, "Could not open the project", "This session serves no Android phone (started with --ios?): run `npx next-native go` without it.")
        val key = info["app"] as? String
        if (route == null) recents = listOf(Recent(url, name, key)) + recents.filter { it.url != url && it.name != name && (key == null || it.app != key) }
        tab = if (route == null) 0 else 1
        project?.get()?.let { goHome() } // (one project at a time)
        switchStorage(key)
        // the project opens as a screen pushed over Go's list: its own activity (the system's open animation; Back at its
        // root finishes it with the system's predictive back animation, Go's list below), Go's loading screen in it until
        // the first content shows (iOS: NNGo.start pushes it on Go's navigation stack, the same loading screen)
        pending = Pending(NNDevConfig(server, NNDevConfig.origin(companion), route ?: info["initialRoute"] as? String, key),
            title ?: name, if (title != null) name else try { URL(url).authority } catch (e: Exception) { url })
        activity.startActivity(android.content.Intent(activity, NNGoProject::class.java))
    }

    /** Opening a project: its name, where it comes from, and the launch's steps (NNDevClient.onLaunchStep) until its
     *  first content shows, then it fades out. Back leaves (the activity finishes, as at the project's root). */
    private class LoadingView(activity: Activity, title: String, subtitle: String) : android.widget.FrameLayout(activity) {
        private val dark = (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        private val bar = android.widget.ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100; progress = 8; contentDescription = "go-loading-progress" }
        private val status = TextView(activity)
        private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

        init {
            tag = "go-loading"
            isClickable = true // (touches stay here, not on the page building below)
            setBackgroundColor(if (dark) Color.BLACK else Color.rgb(242, 242, 247))
            val ink = if (dark) Color.WHITE else Color.rgb(17, 17, 17)
            val muted = if (dark) Color.rgb(160, 160, 165) else Color.rgb(110, 110, 115)
            val col = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setPadding(dp(40f), 0, dp(40f), 0) }
            col.addView(TextView(activity).apply { text = title; textSize = 26f; setTextColor(ink); typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER; contentDescription = "go-loading-title" })
            col.addView(TextView(activity).apply { text = subtitle; textSize = 14f; setTextColor(muted); gravity = Gravity.CENTER; setPadding(0, dp(4f), 0, dp(24f)) })
            col.addView(bar, LinearLayout.LayoutParams(-1, dp(6f)))
            status.apply { text = "Connecting…"; textSize = 14f; setTextColor(muted); gravity = Gravity.CENTER; setPadding(0, dp(12f), 0, 0) }
            col.addView(status)
            addView(col, LayoutParams(-1, -2, Gravity.CENTER))
        }

        /** NNDevClient's launch milestones (main). */
        fun step(name: String) {
            when (name) {
                "client" -> set(15, "Downloading the app…")
                "bundle" -> set(50, "Starting the app…")
                "request" -> set(65, "Loading the page…")
                "rows" -> set(85, "Showing the page…")
                "content" -> { set(100, "Ready"); animate().alpha(0f).setDuration(150).withEndAction { (parent as? android.view.ViewGroup)?.removeView(this) } }
                "failed" -> (parent as? android.view.ViewGroup)?.removeView(this) // (the dev overlay says why)
            }
        }

        private fun set(p: Int, s: String) {
            if (p < bar.progress) return
            bar.setProgress(p, true)
            status.text = s
        }

    }

    /** Each project keeps its own storage: localStorage, IndexedDB and OPFS in `nn-go/<key>` (the next islands engine
     *  reads them there), its cookies in `noBackupFilesDir/nn-go/<key>/nn-cookies.json` (the jar starts again from it),
     *  and the HTTP cache starts empty (every project comes from the same computer's address). */
    private fun switchStorage(key: String?) {
        val safe = key?.filter { it.isLetterOrDigit() }?.take(32)
        NNDevHooks.storageScope = safe?.let { "nn-go/$it" }
        dev.nextnative.js.NNIndexedDB.close()
        NNHttp.cookies.swap(safe?.let { File(app.noBackupFilesDir, "nn-go/$it").apply { mkdirs() }.let { d -> File(d, "nn-cookies.json") } }
            ?: File(app.noBackupFilesDir, "nn-cookies.json"))
        try { android.net.http.HttpResponseCache.getInstalled()?.delete() } catch (e: Exception) {}
    }

    private fun alert(activity: Activity, title: String, message: String) {
        AlertDialog.Builder(activity).setTitle(title).setMessage(message).setPositiveButton("OK", null).show()
    }

    /** Go's home: two tabs. Projects: the address field, Connect, the recent projects. Showcase: the hosted showcase
     *  app's entries (title, one sentence); a tap opens the showcase at the entry's page, "View source" its files. */
    private class HomeView(private val activity: Activity, private val selected: Int) : ScrollView(activity) {
        private val dark = (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        private val ink = if (dark) Color.WHITE else Color.rgb(17, 17, 17)
        private val muted = if (dark) Color.rgb(160, 160, 165) else Color.rgb(110, 110, 115)
        private val card = if (dark) Color.rgb(28, 28, 30) else Color.WHITE
        private val accent = Color.rgb(10, 132, 255)
        private val field = EditText(activity)
        private val connect = Button(activity)
        private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

        init {
            tag = "go-home"
            setBackgroundColor(if (dark) Color.BLACK else Color.rgb(242, 242, 247))
            isFillViewport = true
            val col = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20f), dp(24f), dp(20f), dp(32f)) }
            addView(col)
            setOnApplyWindowInsetsListener { v, insets ->
                val bars = NNSystemBars.insets(insets, cutout = false, keyboard = true)
                col.setPadding(dp(20f), bars.top + dp(24f), dp(20f), bars.bottom + dp(32f))
                insets
            }
            post { requestApplyInsets() } // (a home made again for the other tab gets the window's insets too)
            col.addView(text(if (selected == 1) "Showcase" else "Next Native Go", 34f, ink, bold = true).apply { setPadding(0, dp(16f), 0, dp(14f)) })
            // the tabs: a segmented row (Projects | Showcase)
            val tabs = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; background = rounded(if (dark) Color.rgb(44, 44, 46) else Color.rgb(227, 227, 232)); setPadding(dp(3f), dp(3f), dp(3f), dp(3f)) }
            for ((i, label) in listOf("Projects", "Showcase").withIndex()) {
                tabs.addView(text(label, 15f, ink, bold = i == selected).apply {
                    gravity = Gravity.CENTER; setPadding(0, dp(7f), 0, dp(7f)); contentDescription = "tab-$label"
                    if (i == selected) background = rounded(card)
                    isClickable = true
                    setOnClickListener { if (i != selected) { tab = i; showHome(activity) } }
                }, LinearLayout.LayoutParams(0, -2, 1f))
            }
            col.addView(tabs, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(20f) })
            if (selected == 1) showcase(col) else projects(col)
        }

        private fun projects(col: LinearLayout) {
            col.addView(text("OPEN A PROJECT", 13f, muted).apply { setPadding(dp(16f), 0, 0, dp(6f)) })
            val box = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; background = rounded(card); setPadding(dp(16f), dp(4f), dp(16f), dp(8f)) }
            field.apply {
                hint = "192.0.2.20:3101/?token=…"
                setHintTextColor(muted); setTextColor(ink); textSize = 17f
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
                imeOptions = EditorInfo.IME_ACTION_GO
                isSingleLine = true
                contentDescription = "go-url"
                setText(recents.firstOrNull()?.url ?: "")
                setOnEditorActionListener { _, id, e -> if (id == EditorInfo.IME_ACTION_GO || e?.keyCode == KeyEvent.KEYCODE_ENTER) { go(); true } else false }
            }
            box.addView(field)
            connect.apply {
                text = "Connect"; isAllCaps = false; textSize = 17f; setTextColor(Color.WHITE)
                background = rounded(accent)
                setOnClickListener { go() }
            }
            box.addView(connect, LinearLayout.LayoutParams(-1, dp(48f)).apply { topMargin = dp(8f) })
            col.addView(box)
            col.addView(text("In your app's folder run npx next-native go, then enter the address it prints (or open its QR code with the camera). The phone and the computer must be on the same Wi-Fi.", 13f, muted)
                .apply { setPadding(dp(16f), dp(8f), dp(16f), dp(24f)) })
            val list = recents
            if (list.isNotEmpty()) {
                col.addView(text("RECENTLY OPENED", 13f, muted).apply { setPadding(dp(16f), 0, 0, dp(6f)) })
                val rows = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; background = rounded(card) }
                for (r in list) {
                    val row = LinearLayout(activity).apply {
                        orientation = LinearLayout.VERTICAL; setPadding(dp(16f), dp(12f), dp(16f), dp(12f))
                        isClickable = true; contentDescription = r.name
                        setOnClickListener { field.setText(r.url); go() }
                        setOnLongClickListener { recents = recents.filter { it.url != r.url }; showHome(activity); true }
                    }
                    row.addView(text(r.name, 17f, ink))
                    row.addView(text(r.url, 13f, muted))
                    rows.addView(row)
                }
                col.addView(rows)
            }
        }

        private var opening: String? = null

        /** The Showcase tab: the last list read at once, then the session's (`/showcase.json`). */
        private fun showcase(col: LinearLayout) {
            col.addView(text("BUILT WITH NEXT-NATIVE, ONE NEXT.JS APP", 13f, muted).apply { setPadding(dp(16f), 0, 0, dp(6f)) })
            val rows = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; background = rounded(card) }
            col.addView(rows)
            val note = text("", 13f, muted).apply { setPadding(dp(16f), dp(8f), dp(16f), dp(24f)) }
            col.addView(note)
            val server = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL; background = rounded(card); setPadding(dp(16f), dp(12f), dp(16f), dp(12f))
                isClickable = true; contentDescription = "showcase-server"; setOnClickListener { editServer(activity) }
            }
            server.addView(text("Showcase server", 17f, ink))
            server.addView(text(showcaseAddress?.let(::normalized)?.let { try { URL(it).authority } catch (e: Exception) { it } } ?: "Not set", 13f, muted))
            col.addView(server)
            fun fill(list: List<ShowcaseEntry>, status: String?) {
                rows.removeAllViews()
                for ((i, e) in list.withIndex()) {
                    val row = LinearLayout(activity).apply {
                        orientation = LinearLayout.VERTICAL; setPadding(dp(16f), dp(12f), dp(16f), dp(10f))
                        isClickable = true; contentDescription = "showcase-${e.id}"
                        setOnClickListener {
                            val address = showcaseAddress ?: return@setOnClickListener
                            if (opening != null) return@setOnClickListener
                            opening = e.id; alpha = 0.5f
                            open(activity, address, e.route, e.title) { opening = null; alpha = 1f }
                        }
                    }
                    row.addView(text(e.title, 17f, ink, bold = true))
                    row.addView(text(e.summary, 14f, muted).apply { setPadding(0, dp(2f), 0, dp(4f)) })
                    row.addView(text("View source", 14f, accent).apply {
                        isClickable = true; contentDescription = "source-${e.id}"; setPadding(0, dp(4f), dp(16f), dp(2f))
                        setOnClickListener { showSource(activity, e) }
                    }, LinearLayout.LayoutParams(-2, -2))
                    rows.addView(row)
                    if (i < list.size - 1) rows.addView(View(activity).apply { setBackgroundColor(if (dark) Color.rgb(44, 44, 46) else Color.rgb(226, 226, 231)) }, LinearLayout.LayoutParams(-1, 1).apply { leftMargin = dp(16f) })
                }
                rows.visibility = if (list.isEmpty()) View.GONE else View.VISIBLE
                note.text = status ?: if (list.isEmpty()) "Loading…" else "Each one opens the showcase app at that page. Back at its first page comes back here."
            }
            fill(showcaseEntries, null)
            Thread {
                val r = loadShowcase()
                main.post {
                    showcaseStatus = r.exceptionOrNull()?.message
                    if (isAttachedToWindow) fill(r.getOrNull() ?: showcaseEntries, showcaseStatus)
                    val auto = activity.intent?.getStringExtra("NNGoShowcaseOpen")
                    val e = r.getOrNull()?.firstOrNull { it.id == auto }
                    if (e != null && !autoShowcase) { autoShowcase = true; showcaseAddress?.let { open(activity, it, e.route, e.title) } }
                }
            }.start()
        }

        fun connecting(on: Boolean) { connect.text = if (on) "Connecting…" else "Connect"; connect.isEnabled = !on }

        private fun go() {
            (activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(windowToken, 0)
            open(activity, field.text.toString())
        }

        private fun text(s: String, size: Float, color: Int, bold: Boolean = false) = TextView(activity).apply {
            text = s; textSize = size; setTextColor(color); gravity = Gravity.START
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }

        private fun rounded(color: Int) = GradientDrawable().apply { setColor(color); cornerRadius = dp(14f).toFloat() }
    }
}

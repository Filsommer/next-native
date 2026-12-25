// Dev mode (SPEC §4.5), the twin of ios/Runtime/Dev/NNDevConfig.swift: the shell is in
// dev mode when it knows a Next dev server, from the launch intent's extras (`am start … -e NN_DEV_SERVER <url>
// -e NN_COMPANION <url> [-e NN_INITIAL_ROUTE /path]`, what `next-native dev android` passes), or the last dev session
// (remembered in the app's preferences, as iOS remembers it in UserDefaults). No deep link re-points it: a web page could
// (security-review F8): the `connect?url=` link is gone, and the extras count only on an intent that is neither VIEW nor
// BROWSABLE (a page's `intent:` link carries `S.` extras through the deep-link filter; `am start -n` has neither).
// Debug builds only.

package dev.nextnative.dev

import android.content.Context
import android.content.Intent
import android.net.Uri

class NNDevConfig(
    /** `next dev` origin (`http://localhost:3000` through `adb reverse`): route payloads, `/_next/hmr`, public files. */
    val server: String,
    /** next-native companion origin (`http://localhost:3101`): dev bundle, style/islands pushes, agent automation. */
    val companion: String?,
    val initialRoute: String?,
    /** `NN_DEV_APP`: the app directory's key (CLI devAppKey); the dev cache keeps it with the bundle (NNDevCache.app). */
    val app: String? = null,
) {
    /** Keeps the servers for later launches without extras (the Application reads them before the activity exists). */
    fun persist(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("server", server).putString("companion", companion).putString("app", app).apply()
    }

    override fun equals(other: Any?) = other is NNDevConfig && other.server == server && other.companion == companion
    override fun hashCode() = server.hashCode() * 31 + (companion?.hashCode() ?: 0)

    companion object {
        private const val PREFS = "next-native-dev"

        /** The launch intent's dev extras; null when they name no dev server or come with a deep link (VIEW / BROWSABLE). */
        fun from(intent: Intent?): NNDevConfig? {
            intent ?: return null
            if (intent.action == Intent.ACTION_VIEW || intent.hasCategory(Intent.CATEGORY_BROWSABLE)) return null
            intent.getStringExtra("NN_DEV_SERVER")?.let { server ->
                return NNDevConfig(origin(server), intent.getStringExtra("NN_COMPANION")?.let(::origin), intent.getStringExtra("NN_INITIAL_ROUTE"),
                    intent.getStringExtra("NN_DEV_APP"))
            }
            return null
        }

        /** The last dev session's servers, or null. */
        fun remembered(context: Context): NNDevConfig? {
            val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val server = p.getString("server", null) ?: return null
            return NNDevConfig(server, p.getString("companion", null), null, p.getString("app", null))
        }

        /** `ws://localhost:3101/__nn/ws?token=…` and `http://localhost:3101/` both name the origin `http://localhost:3101`
         *  (a query such as the LAN token is kept). */
        fun origin(url: String): String {
            val u = Uri.parse(url.trim())
            val scheme = when (u.scheme?.lowercase()) { "ws" -> "http"; "wss" -> "https"; null -> "http"; else -> u.scheme!!.lowercase() }
            val port = if (u.port > 0) ":${u.port}" else ""
            val query = u.encodedQuery?.let { "/?$it" } ?: ""
            return "$scheme://${u.host}$port$query"
        }
    }
}

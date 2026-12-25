// antigravity-security xplat: the pure decisions of two Android fixes, the twins of ios/Tests/DOM's antigravity-security
// block. H4: a release web island page calls only the native modules its code names (NNWebIslandView.allowsModule,
// manifest web.native). M7: the auth panel hands back only the flow's callback paths (NNAuthSheet.returnPaths), not
// any path of the app's origin a provider page links to. Usage: java … XplatSecurityKt (yoga-fixtures/run.sh)

import dev.nextnative.app.NNAuthSheet
import dev.nextnative.web.NNWebIslandView
import kotlin.system.exitProcess

fun main() {
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: String) { if (!ok) failures.add(what) }
    val listed = mapOf<String, Any?>("web" to mapOf("preload" to "idle", "native" to listOf("SecureStore")))
    check(NNWebIslandView.allowsModule(listed, "SecureStore") && !NNWebIslandView.allowsModule(listed, "SharedData"), "web.native: listed modules only")
    check(!NNWebIslandView.allowsModule(mapOf("web" to mapOf("native" to emptyList<String>())), "SecureStore"), "web.native []: none")
    check(NNWebIslandView.allowsModule(mapOf("web" to mapOf("preload" to "idle")), "SecureStore") && NNWebIslandView.allowsModule(null, "x"), "no web.native: any")
    val app = "https://app.example"
    val gh = "https://github.com/login/oauth/authorize?client_id=x&redirect_uri=https%3A%2F%2Fapp.example%2Fapi%2Fauth%2Fcallback%2Fgithub&state=s"
    check(NNAuthSheet.returnPaths(gh, app) == setOf("/api/auth/callback/github"), "GitHub's redirect_uri: ${NNAuthSheet.returnPaths(gh, app)}")
    check(NNAuthSheet.returnPaths("https://x.supabase.co/auth/v1/authorize?provider=github&redirect_to=https://app.example/auth/callback", app) == setOf("/auth/callback"), "Supabase's redirect_to")
    check(NNAuthSheet.returnPaths("https://idp.example/login?redirect_uri=https%3A%2F%2Fother.example%2Fcb", app).isEmpty(), "another origin's callback: no flow")
    check(NNAuthSheet.returnPaths("$app/login?redirect_uri=$app/cb", app).isEmpty(), "the app's own page: no flow")
    check(NNAuthSheet.callbackPath("$app/api/auth/callback/github?code=c&state=s") == "/api/auth/callback/github" && NNAuthSheet.callbackPath("$app/logout") !in NNAuthSheet.returnPaths(gh, app),
        "the callback is handed back; /logout is not")
    if (failures.isEmpty()) println("xplat security: all checks passed") else { println("xplat security: ${failures.size} FAILURES"); failures.forEach { println("  - $it") }; exitProcess(1) }
}

// The Android route table (nav/NNRoutes.kt) over the shared route tables (ios/Tests/Routing/routing.json), with the
// page matches of ios/Tests/Routing/main.swift (what Next 16.4 reports on the web), where a page without a loading
// state shows its error (the layouts it shares with a bundled page, over a 16.4 build capture: args[1]), and the
// prefetch protocol (nav/NNPrefetchProtocol.kt) against Next's own encodings (Node's crypto for `_rsc`). Run by
// tests/run.sh.
import dev.nextnative.app.NNLaunchCache
import dev.nextnative.flight.Flight
import dev.nextnative.flight.compose
import dev.nextnative.model.NNHeadItem
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNPrefetchHint
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNRouteTree
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNBackForwardCache
import dev.nextnative.nav.NNBasePath
import dev.nextnative.nav.NNClientCache
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNPrefetchProtocol
import dev.nextnative.nav.NNRoutes
import dev.nextnative.nav.NNTabMatch
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private fun check(ok: Boolean, message: () -> String) { if (!ok) failures.add(message()) }

// Check both a literal href and the route the platform resolves for it, as in ios/Tests/Routing.
private fun checkTabs(file: File) {
    val fixture = NNJSON.asObject(NNJSON.parse(file.readBytes()))!!
    val bars = NNJSON.asObject(fixture["bars"])!!.mapValues { (_, tabs) ->
        NNJSON.asObjectList(tabs)!!.map {
            val match = it["match"]
            NNTabMatch.Tab(it["href"] as String, if (match is String) listOf(match) else NNJSON.asStringList(match))
        }
    }
    val rows = NNJSON.asListList(fixture["current"])!!
    for (row in rows) {
        val bar = row[0] as String
        val route = row[1] as String
        val expected = NNJSON.asInt(row[2])?.toInt()
        for (path in listOf(route, checkNotNull(NNBasePath.inApp(route, "/start", null)))) {
            val got = NNTabMatch.current(path, bars.getValue(bar))
            check(got == expected) { "tab of $route as $path in $bar was $got, expected $expected" }
        }
    }
    check(rows.size >= 20) { "tab-match cases read: ${rows.size}" }
}

// The same request/response vectors and disk transitions as ios/Tests/Routing.
private fun checkLaunchCache(file: File) {
    val cases = NNJSON.asObjectList(NNJSON.parse(file.readBytes()))!!
    val origin = java.net.URI("https://example.org/")
    val dir = kotlin.io.path.createTempDirectory("launch").toFile()
    try {
        val legacy = File(dir, "last-launch.rsc")
        legacy.writeText("nn-last-launch 1\nd\n/\nSample record 482")
        val v2 = File(dir, "public-launch.rsc")
        v2.writeText("nn-last-launch 2\nd\n/\nQuoted extension")
        val v3 = File(dir, "public-launch-v3.rsc")
        v3.writeText("nn-last-launch 3\nd\n/\nNo expiry")
        val v4 = File(dir, "public-launch-v4.rsc")
        v4.writeText("nn-last-launch 4\nd\n/\n1700000000000 1700000121000\nToo much grace")
        val v5 = File(dir, "public-launch-v5.rsc")
        v5.writeText("nn-last-launch 5\nd\n/\n1700000000000 1700000120000\nEnglish")
        val cache = NNLaunchCache(dir)
        fun offline() = cache.read("d", "/")
        check(offline() == null && !legacy.exists()) { "upgrade after sign-out" }
        check(offline() == null && !v2.exists()) { "discard v2 with unverified directives" }
        check(offline() == null && !v3.exists()) { "discard v3 without expiry" }
        val home = "public".toByteArray()
        // Tue, 14 Nov 2023 22:13:20 GMT. Each positive vector gives the exclusive offline deadline.
        val sent = 1_700_000_000_000L
        check(cache.read("d", "/", sent + 3000) == null && !v4.exists()) { "discard v4 with unverified deadline" }
        check(cache.read("d", "/", sent + 3000) == null && !v5.exists()) { "discard fresh v5 with unknown Vary" }
        for ((i, row) in cases.withIndex()) {
            fun headers(key: String) = NNJSON.asObject(row[key]).orEmpty().map { it.key to it.value as String }
            val url = (row["url"] as? String)?.let { java.net.URI(it) } ?: origin
            (row["prefetchSeconds"] as? Number)?.toLong()?.let { seconds ->
                val until = NNLaunchCache.sharedUntil(200, headers("response"), sent, prefetch = true)
                check(until == (if (seconds > 0) sent + seconds * 1000 else null)) { "prefetch case $i deadline" }
            }
            val permit = if (NNLaunchCache.anonymous(url.toURL(), headers("request")))
                NNLaunchCache.permit((row["status"] as? Number)?.toInt() ?: 200, headers("response"), cache.begin(sent)) else null
            val ms = (row["seconds"] as Number).toLong() * 1000
            check((permit != null) == (ms > 0)) { "launch cache case $i admission" }
            if (permit == null) continue
            cache.save(home, "d", "/", permit)
            val cold = NNLaunchCache(dir)
            fun at(delta: Long) = cold.read("d", "/", sent + delta)
            check(at(-1) == null && home.contentEquals(at(0)) && home.contentEquals(at(ms - 1)) &&
                at(ms) == null && at(ms + 10000) == null) { "launch cache case $i deadline" }
        }
        val publicPage = listOf("Cache-Control" to "public, max-age=120")
        val variants = listOf("Vary" to "RSC", "vArY" to "Accept-Language")
        check(NNLaunchCache.permit(200, publicPage + variants, cache.begin()) == null) { "multiple Vary fields" }
        for (extra in listOf("private", "max-age=300", "no-cache")) {
            check(NNLaunchCache.permit(200, publicPage + ("cache-control" to extra), cache.begin()) == null) { "multiple fields: $extra" }
        }
        cache.save(home, "d", "/", NNLaunchCache.permit(200, publicPage, cache.begin())!!)
        check(home.contentEquals(offline()) && cache.read("other", "/") == null && cache.read("d", "/x") == null) {
            "only replay public home for the same deployment and route"
        }
        val jar = dev.nextnative.model.NNCookieJar(null)
        jar.onMutation = cache::invalidate
        for (value in listOf("sample=A; HttpOnly", "sample=; Max-Age=0; HttpOnly", "sample=B; HttpOnly")) {
            val pending = NNLaunchCache.permit(200, publicPage, cache.begin())!!
            jar.put(origin.resolve("/flag"), listOf(value))
            cache.save("late answer".toByteArray(), "d", "/", pending)
            check(offline() == null) { "cookie mutation invalidates both stored and pending answers: $value" }
        }
        println("launch cache: ${cases.size} header cases, offline deadlines, upgrade, public replay and cookie changes")
    } finally { dir.deleteRecursively() }
}

fun main(args: Array<String>) {
    val route = "/guide?q=1"
    for (url in listOf(route, "$route#", "$route#part%202", "$route#a+b#c")) {
        check(NNRoutes.forwardUrl(route, url) == url) { "forward lost the fragment of $url" }
    }
    check(NNRoutes.forwardUrl(route, "/other#part") == route) { "forward borrowed a fragment from another route" }
    checkLaunchCache(File(File(args[0]).parentFile, "launch-cache.json"))
    checkTabs(File(File(args[0]).parentFile, "tab-match.json"))
    val fixture = NNJSON.asObject(NNJSON.parse(File(args[0]).readBytes()))!!
    val parallel = NNRoutes.of(mapOf("routing" to NNJSON.parse("""{"slots":[""],"pages":[
        {"page":"/[artist]/[album]","segments":["[artist]","[album]"]},
        {"page":"/[...path]","segments":[],"slot":"crumbs"}]}""")))
    check(parallel.followingSlots("/one/two", 2) == mapOf("crumbs" to 1)) { "an ancestor catch-all follows the child" }
    check(parallel.followingSlots("/one/two", 1) == null) { "a direct slot host stays a whole-screen navigation" }
    val nested = NNRoutes.of(mapOf("routing" to NNJSON.parse("""{"slots":["[lang]/posts"],"pages":[
        {"page":"/[lang]/posts/[id]","segments":["[lang]","posts","[id]"]}]}""")))
    check(nested.followingSlots("/en/posts/one", 2)?.isEmpty() == true) { "slots under the exchanged segment travel with it" }
    val demo = NNRoutes.of(mapOf("routing" to fixture["demo"]))
    val app = NNRoutes.of(mapOf("routing" to fixture["synthetic"]))
    fun expect(t: NNRoutes, route: String, page: String?, path: String? = null) {
        val m = t.match(route)
        check(m?.page?.page == page) { "$route: page ${m?.page?.page}, expected $page" }
        if (path != null) check(m?.path == path) { "$route: matched path ${m?.path}, expected $path" }
    }
    // with useParams()'s params and useSelectedLayoutSegments()'s values (ios/Tests/Routing/main.swift's)
    fun expect(t: NNRoutes, route: String, page: String?, params: Map<String, Any>, segments: List<String>, path: String? = null) {
        expect(t, route, page, path)
        val m = t.match(route) ?: return
        check(m.params == params) { "$route: params ${m.params}, expected $params" }
        check(m.segments == segments) { "$route: segments ${m.segments}, expected $segments" }
    }
    expect(demo, "/", "/", emptyMap(), emptyList())
    expect(demo, "/blog", "/blog", emptyMap(), listOf("blog"))
    expect(demo, "/blog/routing", "/blog/[slug]", mapOf("slug" to "routing"), listOf("blog", "routing"))
    expect(demo, "/blog/error-demo", "/blog/error-demo", emptyMap(), listOf("blog", "error-demo"))
    expect(demo, "/blog/routing?x=1", "/blog/[slug]", mapOf("slug" to "routing"), listOf("blog", "routing"), "/blog/routing")
    expect(demo, "/docs", "/docs/[[...path]]", emptyMap(), listOf("docs"))
    expect(demo, "/docs/routing/a%20b%C3%A9?tab=x&tab=y", "/docs/[[...path]]", mapOf("path" to listOf("routing", "a%20b%C3%A9")), listOf("docs", "routing/a%20b%C3%A9"))
    expect(demo, "/pricing", "/pricing", emptyMap(), listOf("(marketing)", "pricing"))
    expect(demo, "/pricing/enterprise", "/pricing/[plan]", mapOf("plan" to "enterprise"), listOf("(marketing)", "pricing", "enterprise"))
    expect(demo, "/handbook/routing", "/docs/[[...path]]", mapOf("path" to listOf("routing")), listOf("docs", "routing"), "/docs/routing")
    expect(demo, "/handbook", "/docs/[[...path]]", emptyMap(), listOf("docs"), "/docs")
    expect(demo, "/nope", null)
    expect(demo, "/blog/a/b", null)
    val loading = demo.match("/blog/streaming")?.page
    check(loading?.loadingFrom == "/blog/first-steps" && loading.loadingDepth == 2) { "loading state of /blog/[slug]: ${loading?.loadingFrom} ${loading?.loadingDepth}" }
    check(demo.match("/pricing/pro")?.page?.dynamicParams == null) { "/pricing/[plan] has no dynamicParams under Cache Components" }
    val closed = NNRoutes.of(mapOf("routing" to NNJSON.parse("""{"pages":[{"page":"/p/[id]","segments":["p","[id]"],"dynamicParams":false}]}""")))
    check(closed.match("/p/1")?.page?.dynamicParams == false) { "dynamicParams = false decodes" }
    // the demo's guestbook calls revalidatePath: a complete embedded copy is refetched after it shows (nda-baked-revalidation)
    check(demo.match("/")?.page?.revalidate == true && demo.match("/blog/islands")?.page?.revalidate == true) { "revalidate decodes (the demo calls revalidatePath)" }
    check(closed.match("/p/1")?.page?.revalidate == false) { "no revalidate: the deployment that built the copy answering is enough" }
    check(demo.redirect("/posts/islands?x=1") == "/blog/islands?x=1") { "next.config redirect keeps the query: ${demo.redirect("/posts/islands?x=1")}" }
    check(demo.redirect("/posts") == null && demo.redirect("/blog/posts/x") == null) { "redirect sources match whole paths" }
    // deep links (iOS NNDeepLink.route): the host is the first segment, the query kept, other schemes and dev's connect not
    val scheme = "nn-dev.nextnative.demo"
    for ((url, want) in listOf("nn-dev.nextnative.demo://product/77?ref=mail" to "/product/77?ref=mail",
        "NN-Dev.NextNative.Demo://tabs/inbox" to "/tabs/inbox", "nn-dev.nextnative.demo://" to "/", "nn-dev.nextnative.demo:///about" to "/about",
        "nn-dev.nextnative.demo://gallery/photos/1" to "/gallery/photos/1", "nn-dev.nextnative.demo://search?q=a%20b" to "/search?q=a%20b",
        "https://example.com/product/77" to null, "nn-other.app://product/77" to null, "nn-dev.nextnative.demo://a b" to null,
        // what java.net.URI refuses, percent-encoded as iOS's URL(string:) (NNLinkRules.uri); the fragment kept
        "nn-dev.nextnative.demo://p/a|b?q=1|2#f|g" to "/p/a%7Cb?q=1%7C2#f%7Cg", "nn-dev.nextnative.demo://p/7?q=50%#x#y" to "/p/7?q=50%25#x%23y")) {
        check(NNRoutes.deepLinkPath(url, scheme) == want) { "deep link $url: ${NNRoutes.deepLinkPath(url, scheme)}, expected $want" }
    }
    check(NNRoutes.deepLinkPath("nn-dev.nextnative.demo://connect?url=x", scheme) == "/connect?url=x") { "/connect is a route (no dev connect link: security-review F8)" }
    // conditional rewrites (the intercepting routes' `Next-Url` rules) are the server's: /about stays /about
    expect(demo, "/about", "/about", "/about")

    expect(app, "/shop", "/shop", emptyMap(), listOf("shop"))
    expect(app, "/shop/shoes", "/shop/[category]", mapOf("category" to "shoes"), listOf("shop", "shoes"))
    expect(app, "/shop/shoes/new", "/shop/[category]/new", mapOf("category" to "shoes"), listOf("shop", "shoes", "new"))
    expect(app, "/shop/shoes/boots", "/shop/[category]/[item]", mapOf("category" to "shoes", "item" to "boots"), listOf("shop", "shoes", "boots"))
    expect(app, "/de/settings", "/[locale]/settings", mapOf("locale" to "de"), listOf("de", "settings"))
    expect(app, "/photos/7", "/photos/[id]", mapOf("id" to "7"), listOf("photos", "7"))
    expect(app, "/files/a/b/c", "/files/[...path]", mapOf("path" to listOf("a", "b", "c")), listOf("files", "a/b/c"))
    expect(app, "/files", null)
    expect(app, "/help", "/help/[[...topic]]", emptyMap(), listOf("help"))
    expect(app, "/help/a/b", "/help/[[...topic]]", mapOf("topic" to listOf("a", "b")), listOf("help", "a/b"))
    expect(app, "/careers", "/careers", emptyMap(), listOf("(site)", "(nested)", "careers"))
    expect(app, "/team", "/team", emptyMap(), listOf("(site)", "team"))
    expect(app, "/de/profile", null)

    // the app's proxy (middleware) rewrites, learned from the server (x-nextjs-rewritten-path): an i18n prefix (Rallly's
    // `/polls` → `/en/polls`), the vectors of ios/Tests/Routing/main.swift
    val routing18n = NNJSON.asObject(NNJSON.parse("""{"pages":[{"page":"/[locale]","segments":["[locale]","(space)"]},{"page":"/[locale]/polls","segments":["[locale]","(space)","polls"]},
 {"page":"/[locale]/invite/[urlId]","segments":["[locale]","invite","[urlId]"]},{"page":"/[locale]/[...notFound]","segments":["[locale]","[...notFound]"]}],
 "redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]}}"""))
    val i18n = NNRoutes.create(routing18n)
    expect(i18n, "/polls", "/[locale]", mapOf("locale" to "polls"), listOf("polls", "(space)")) // before the server said anything
    i18n.learnProxyRewrite("/", "/en")
    expect(i18n, "/", "/[locale]", mapOf("locale" to "en"), listOf("en", "(space)"), "/en")
    expect(i18n, "/polls", "/[locale]/polls", mapOf("locale" to "en"), listOf("en", "(space)", "polls"), "/en/polls")
    expect(i18n, "/invite/abc?x=1", "/[locale]/invite/[urlId]", mapOf("locale" to "en", "urlId" to "abc"), listOf("en", "invite", "abc"))
    expect(i18n, "/en/polls", "/[locale]/polls", mapOf("locale" to "en"), listOf("en", "(space)", "polls"), "/en/polls") // already rewritten
    i18n.learnProxyRewrite("/x", "/en/special") // a rewrite that is no prefix: that path only
    expect(i18n, "/x", "/[locale]/[...notFound]", mapOf("locale" to "en", "notFound" to listOf("special")), listOf("en", "special"), "/en/special")
    expect(i18n, "/polls", "/[locale]/polls", mapOf("locale" to "en"), listOf("en", "(space)", "polls")) // the prefix stays
    i18n.learnProxyRewrite("/polls", "/(.)polls") // an interception route's rewrite is the server's, never learned
    expect(i18n, "/polls", "/[locale]/polls", mapOf("locale" to "en"), listOf("en", "(space)", "polls"), "/en/polls")
    // tables sharing their proxy rewrites (a bundle reloaded or adopted keeps what the server said)
    val shared = dev.nextnative.nav.NNProxyRewrites()
    NNRoutes.create(routing18n, shared).learnProxyRewrite("/", "/en-GB")
    expect(NNRoutes.create(routing18n, shared), "/polls", "/[locale]/polls", mapOf("locale" to "en-GB"), listOf("en-GB", "(space)", "polls"), "/en-GB/polls")
    expect(NNRoutes.create(routing18n), "/polls", "/[locale]", mapOf("locale" to "polls"), listOf("polls", "(space)")) // another app's table
    // a rewrite of `/` alone predicts nothing (an auth or marketing landing): with a root catch-all a learned prefix
    // would match every path
    fun routes(vararg pages: Pair<String, List<String>>) = NNRoutes.create(mapOf("pages" to pages.map { mapOf("page" to it.first, "segments" to it.second) }))
    val landing = routes("/" to emptyList(), "/about" to listOf("about"), "/settings" to listOf("settings"), "/home" to listOf("home"),
        "/dashboard/me" to listOf("dashboard", "me"), "/[...slug]" to listOf("[...slug]"))
    landing.learnProxyRewrite("/", "/home")
    // racketshop-followups (2): next-intl's `as-needed` prefix (`/` → `/de`) beside `[locale]/[page]`: `/en` is a locale
    // switch or a page `en` of `/de`; only the server knows, and the navigator waits for it (awaitsServer: depth 1)
    // instead of keeping /de's [locale] layout as `/de/en` (MAIN). The vectors of ios/Tests/Routing/main.swift.
    val cork = routes("/[locale]" to listOf("[locale]"), "/[locale]/schlaeger" to listOf("[locale]", "schlaeger"),
        "/[locale]/[page]" to listOf("[locale]", "[page]"), "/intern" to listOf("intern"))
    cork.learnProxyRewrite("/", "/de")
    expect(cork, "/en", "/[locale]", mapOf("locale" to "en"), listOf("en"), "/en")
    check(cork.awaitsServer("/en") && cork.awaitsServer("/ueber-uns?x=1")) { "a locale switch (or a CMS page): the server places it" }
    expect(cork, "/schlaeger", "/[locale]/schlaeger", mapOf("locale" to "de"), listOf("de", "schlaeger"), "/de/schlaeger")
    expect(cork, "/intern", "/intern", emptyMap(), listOf("intern"), "/intern")
    expect(cork, "/", "/[locale]", mapOf("locale" to "de"), listOf("de"), "/de")
    check(!cork.awaitsServer("/schlaeger") && !cork.awaitsServer("/intern") && !cork.awaitsServer("/") && !cork.awaitsServer("/en/schlaeger")) {
        "a prediction or a direct page through more literals, a learned path: no wait" }
    check(!cork.learnNoProxyRewrite("/en")) { "the server's /en without a rewrite keeps the prefix (it was not predicted)" }
    expect(cork, "/schlaeger", "/[locale]/schlaeger", mapOf("locale" to "de"), listOf("de", "schlaeger"), "/de/schlaeger")
    expect(landing, "/", "/home", emptyMap(), listOf("home"), "/home")
    expect(landing, "/about", "/about", emptyMap(), listOf("about"), "/about")
    expect(landing, "/blog/x", "/[...slug]", mapOf("slug" to listOf("blog", "x")), listOf("blog/x"))
    landing.learnProxyRewrite("/", "/dashboard/me")
    expect(landing, "/about", "/about", emptyMap(), listOf("about"))
    // a static page the proxy served as another page (edge-logged-in-2: Edge's `/`, the signed-in workspace, is the
    // landing without a session cookie): a link back to it waits for the server; an i18n prefix is no such choice
    check(landing.proxyChoseAnotherPage("/", "/home")) { "/ (a page of its own) served as /home: the proxy chose another page" }
    check(landing.proxyChoseAnotherPage("/?from=login", "/dashboard/me")) { "the query aside" }
    check(landing.proxyChoseAnotherPage("/about", "/blog/x")) { "served as the catch-all's page" }
    check(!landing.proxyChoseAnotherPage("/about", "/about/")) { "the same page" }
    check(!i18n.proxyChoseAnotherPage("/polls", "/en/polls")) { "an i18n prefix: /polls is no static page of the app" }
    check(!i18n.proxyChoseAnotherPage("/", "/en")) { "an i18n prefix at /" }
    // what the table learned from the server's last answer (a launch's streamed page keeps no flag of its own)
    check(landing.proxyChoseAnotherPage("/")) { "/ was answered as /dashboard/me: the proxy chose another page" }
    check(!landing.proxyChoseAnotherPage("/about")) { "/about: no rewrite learned" }
    // a prefix shown by two paths other than `/` (a multi-tenant proxy) predicts the rest
    val tenant = routes("/sites/[site]/about" to listOf("sites", "[site]", "about"), "/sites/[site]/pricing" to listOf("sites", "[site]", "pricing"),
        "/sites/[site]/blog" to listOf("sites", "[site]", "blog"))
    tenant.learnProxyRewrite("/about", "/sites/acme/about")
    expect(tenant, "/pricing", null) // one path is not a pattern yet
    tenant.learnProxyRewrite("/pricing", "/sites/acme/pricing")
    expect(tenant, "/blog", "/sites/[site]/blog", mapOf("site" to "acme"), listOf("sites", "acme", "blog"), "/sites/acme/blog")
    // a predicted path the server answers without a rewrite unlearns the prefix; a dynamic first segment teaches it again
    val relearn = NNRoutes.create(routing18n)
    relearn.learnProxyRewrite("/", "/en")
    check(!relearn.learnNoProxyRewrite("/en/polls")) { "a path already under the prefix was no prediction: nothing changes" }
    expect(relearn, "/polls", "/[locale]/polls", mapOf("locale" to "en"), listOf("en", "(space)", "polls"), "/en/polls")
    check(relearn.learnNoProxyRewrite("/polls")) { "a predicted path answered without a rewrite changes the table" }
    expect(relearn, "/polls", "/[locale]", mapOf("locale" to "polls"), listOf("polls", "(space)"))
    expect(relearn, "/", "/[locale]", mapOf("locale" to "en"), listOf("en", "(space)"), "/en") // what was learned for `/` stays
    check(!relearn.learnNoProxyRewrite("/invite/x/y")) { "without a prefix, an unknown path changes nothing" }
    relearn.learnProxyRewrite("/invite/abc", "/en-GB/invite/abc")
    expect(relearn, "/polls", "/[locale]/polls", mapOf("locale" to "en-GB"), listOf("en-GB", "(space)", "polls"))
    check(relearn.learnNoProxyRewrite("/invite/abc")) { "a learned path answered without a rewrite is forgotten" }

    // a page without a loading state shows its error in the layouts it shares with a bundled page (the 404 page's root
    // layout among equals: the Shop's Search and Account tabs offline)
    val bundled = listOf("/", "/_not-found", "/blog/first-steps")
    check(demo.errorShell("/about", bundled) == ("/_not-found" to 1)) { "error shell of /about: ${demo.errorShell("/about", bundled)}" }
    check(demo.errorShell("/nope", bundled) == ("/_not-found" to 1)) { "error shell of a path no page matches: ${demo.errorShell("/nope", bundled)}" }
    check(demo.errorShell("/blog/latest", bundled) == ("/blog/first-steps" to 2)) { "blog's layout is shared: ${demo.errorShell("/blog/latest", bundled)}" }
    check(demo.errorShell("/blog/routing", bundled) == ("/blog/first-steps" to 2)) { "a dynamic segment is not shared: ${demo.errorShell("/blog/routing", bundled)}" }
    check(demo.errorShell("/about", listOf("/")) == ("/" to 1)) { "without the 404 page: the launch route's root layout" }
    check(demo.errorShell("/about", emptyList()) == null) { "nothing bundled: no shell" }
    check(app.errorShell("/careers", listOf("/_not-found", "/team")) == ("/team" to 2)) { "a route group's layout is shared: ${app.errorShell("/careers", listOf("/_not-found", "/team"))}" }
    // in a 16.4 build payload (/about: root layout → about → page): the root layout stays, the page's content goes
    val about = Flight.parse(File(args[1]).readBytes(), null)
    fun texts(nodes: List<NNNode>): List<String> = nodes.flatMap { n ->
        when (n) {
            is NNNode.Text -> listOf(n.value)
            is NNNode.Element -> texts(n.children)
            is NNNode.Client -> texts(n.children)
            is NNNode.Suspense -> texts(n.children)
            is NNNode.Error -> listOfNotNull(n.message)
            else -> emptyList()
        }
    }
    fun tags(nodes: List<NNNode>): List<String> = nodes.flatMap { n ->
        when (n) {
            is NNNode.Element -> listOf(n.tag) + tags(n.children)
            is NNNode.Client -> tags(n.children)
            is NNNode.Suspense -> tags(n.children)
            else -> emptyList()
        }
    }
    check(texts(about.tree).contains("About next-native")) { "the capture's page text: ${texts(about.tree).take(5)}" }
    val error = NNRoutes.errorPayload("/about", "offline", about, 1, 24.0)
    val boundary = NNIntercepts.slotNode(error.tree, "children", 1) as? NNNode.Element
    check(boundary != null && texts(boundary.children) == listOf("Could not load /about", "offline", "Try again")) { "the error goes where the root layout's child segment goes: ${boundary?.let { texts(it.children) }}" }
    // one design on both twins (iOS NNSegments.errorPayload, ios/Tests/Routing): centred, the system font, the app's
    // colours, a "Try again" button NNNavigator.retry answers; dimmed and busy while retrying
    fun element(nodes: List<NNNode>, tag: String): NNNode.Element? {
        for (n in nodes) {
            if (n is NNNode.Element && n.tag == tag) return n
            val kids = when (n) { is NNNode.Element -> n.children; is NNNode.Client -> n.children; is NNNode.Suspense -> n.children; else -> emptyList() }
            element(kids, tag)?.let { return it }
        }
        return null
    }
    val block = element(boundary!!.children, "div")!!
    val blockStyle = (block.props["style"] as NNValue.Obj).members
    check(blockStyle["justifyContent"]?.string == "center" && blockStyle["alignItems"]?.string == "center" && blockStyle["textAlign"]?.string == "center" &&
        blockStyle["padding"]?.string == "48px 24px 24px" && blockStyle["fontFamily"]?.string == "system-ui" && !blockStyle.containsKey("color")) { "centred, below the status bar, the system font, inherited colour: $blockStyle" }
    val button = element(boundary.children, "a")!!
    check(button.props[NNRoutes.RETRY_ATTRIBUTE]?.string == "" && button.props["href"]?.string == "/about" && button.props["role"]?.string == "button") { "the retry button: ${button.props}" }
    val busy = element(NNRoutes.errorPayload("/about", "offline", about, 1, retrying = true).tree, "a")!!
    check(busy.props[NNRoutes.RETRY_ATTRIBUTE]?.string == "busy" && (busy.props["style"] as NNValue.Obj).members["opacity"]?.number == 0.4) { "retrying: busy, dimmed" }
    check(element(NNRoutes.errorPayload("/about", "not in the bundle", about, 1, retry = false).tree, "a") == null) { "no retry: no button" }
    check(!texts(error.tree).contains("About next-native")) { "the page's content is gone: ${texts(error.tree).take(8)}" }
    check(tags(error.tree).take(2) == tags(about.tree).take(2) && tags(error.tree).contains("body")) { "the root layout stays: ${tags(error.tree).take(6)}" }
    check(error.isComplete && error.metadata.viewport == about.metadata.viewport) { "the shell's metadata (its viewport) and complete" }
    check(NNRoutes.errorPayload("/about", "offline", about, 9).tree.firstOrNull() is NNNode.Element &&
        (NNRoutes.errorPayload("/about", "offline", about, 9).tree.first() as NNNode.Element).props["data-nn-error"]?.string == "/about") { "no segment at that depth: the error alone" }
    // launch-splash-hold: an error page without the app's layouts is the root alone, in the splash's colours (NNSplash.
    // errorColors), following the appearance; in the app's layouts it keeps theirs (iOS ios/Tests/Routing: the same)
    val splashColors = Pair<String?, String>("light-dark(rgb(13, 13, 13), rgb(13, 13, 13))", "light-dark(#fff, #fff)")
    val bareTree = NNRoutes.errorPayload("/", "slow", colors = splashColors).tree
    val bare = (element(bareTree, "html")!!.props["style"] as NNValue.Obj).members
    check(bare["colorScheme"]?.string == "light dark" && bare["backgroundColor"]?.string == splashColors.first && bare["color"]?.string == splashColors.second) { "a bare error page: the splash's colours: $bare" }
    check(bareTree.size == 1 && element(bareTree, "body") != null && element(bareTree, "div") != null) { "a bare error page: a document of its own (html > body > the block): the root's colours are the whole canvas's" }
    val plain = (element(NNRoutes.errorPayload("/", "slow", colors = Pair(null, "light-dark(#000, #fff)")).tree, "html")!!.props["style"] as NNValue.Obj).members
    check(plain["colorScheme"]?.string == "light dark" && !plain.containsKey("backgroundColor") && plain["color"]?.string == "light-dark(#000, #fff)") { "no splash colour: the appearance's canvas" }
    val shelled = NNIntercepts.slotNode(NNRoutes.errorPayload("/about", "offline", about, 1, colors = splashColors).tree, "children", 1) as NNNode.Element
    val shelledStyle = (element(shelled.children, "div")!!.props["style"] as NNValue.Obj).members
    check(!shelledStyle.containsKey("color") && !shelledStyle.containsKey("colorScheme")) { "in the app's layouts: their colours" }
    // (the launch's waiting state as the shell, NNNavigator.firstFrameShown: no segment there, the error alone after all)
    val waiting = NNRoutes.errorPayload("/", "offline", NNRoutes.waitingPayload("/"), 0, colors = splashColors)
    check(((waiting.tree.first() as NNNode.Element).props["style"] as NNValue.Obj).members["backgroundColor"]?.string == splashColors.first) { "the waiting state as shell: the splash's colours" }

    // the prefetch protocol: `_rsc` (Next's computeCacheBustingSearchParam, values from Node's crypto), the state tree
    // of a whole route, the segment request keys of a static prefetch
    val p = NNPrefetchProtocol
    check(p.cacheBustingParam("1", "/_tree", null, "/") == "5CB68i4pnAekjehf") { "_rsc of a route tree prefetch: ${p.cacheBustingParam("1", "/_tree", null, "/")}" }
    check(p.cacheBustingParam(null, null, null, "/gallery") == "-7HmiLf1uKv3h5eF") { "_rsc with Next-Url only" }
    check(p.cacheBustingParam("3", null, p.wholeRouteStateTree, "/") == "6tbQfdB7bah63aNl") { "_rsc of a runtime App Shell prefetch" }
    // a route request's (NNRouteRequest: the whole-route tree), as next start's 307 named it for /rewrite/source
    check(p.cacheBustingParam(null, null, p.wholeRouteStateTree, null) == "iA7DhgZkb_N1qr0V") { "_rsc of a whole-route request: ${p.cacheBustingParam(null, null, p.wholeRouteStateTree, null)}" }
    check(p.cacheBustingParam(null, null, null, null) == "" && p.cacheBustingParam("0", null, null, null) == "") { "no router headers: no hash" }
    check(p.wholeRouteStateTree == "%5B%22%22%2C%7B%22children%22%3A%5B%22__PAGE__%22%2C%7B%7D%5D%7D%2Cnull%2C%22refetch%22%5D") { "state tree: ${p.wholeRouteStateTree}" }
    fun node(segment: String, hints: Int, vararg slots: Pair<String, NNRouteTree>, type: String? = null) =
        NNRouteTree(segment, type, null, hints, slots.map { NNRouteTree.Slot(it.first, it.second) }.toMutableList())
    val inlined = p.INLINED_INTO_CHILD
    // every layout inlined into the page: one key, the page's
    val product = node("", inlined, "children" to node("product", inlined, "children" to node("id", inlined, "children" to node("__PAGE__", 0), type = "d")))
    check(p.segmentRequestKeys(product) == listOf("/product/\$d\$id/__PAGE__")) { "inlined layouts: ${p.segmentRequestKeys(product)}" }
    // a layout of its own, a route group and a parallel slot
    val grouped = node("", 0, "children" to node("(marketing)", inlined, "children" to node("__PAGE__", 0)), "modal" to node("__DEFAULT__", 0))
    check(p.segmentRequestKeys(grouped) == listOf("/_index", "/!KG1hcmtldGluZyk/__PAGE__", "/@modal/__DEFAULT__")) { "keys: ${p.segmentRequestKeys(grouped)}" }
    check(p.leaves(grouped).map { it.segment } == listOf("__PAGE__", "__DEFAULT__")) { "leaves" }
    // a learned tree fits the URL it answered (segment-cache-stage-3-prediction: Next's discoverKnownRoutePart): a
    // rendered param value that is not the URL's is a rewrite (optimistic-routing's /products/promo/x → sale)
    fun valued(name: String, value: String?, child: NNRouteTree) = NNRouteTree(name, "d", value, 0, mutableListOf(NNRouteTree.Slot("children", child)))
    val rendered = node("", 0, "children" to node("products", 0, "children" to valued("category", "sale", valued("id", "gadget", node("__PAGE__", 0)))))
    check(!p.fits(rendered, mapOf("category" to "promo", "id" to "gadget", "?" to ""))) { "a rewritten param value does not fit" }
    check(p.fits(rendered, mapOf("category" to "sale", "id" to "gadget", "?" to ""))) { "the URL's own values fit" }
    check(!p.fits(rendered, mapOf("slug" to "x", "?" to ""))) { "another route's params do not fit" }
    check(p.fits(node("", 0, "children" to valued("id", "gadget", node("__PAGE__", 0))), mapOf("category" to "sale", "id" to "gadget"), whole = false)) { "a segment's spine: its values only" }
    check(p.fits(product, mapOf("id" to "9", "?" to ""))) { "a prefetch's tree (no values) fits by its param names" }
    val docs = node("", 0, "children" to NNRouteTree("slug", "oc", "", 0, mutableListOf(NNRouteTree.Slot("children", node("__PAGE__", 0)))))
    check(p.fits(docs, mapOf("?" to ""))) { "an empty optional catch-all (no param in the route table's match) fits its \"\" value" }
    check(!p.fits(docs, mapOf("slug" to "a", "?" to ""))) { "an optional catch-all's value is compared" }
    // the tree holds Next's encodeURIComponent of the param, its client compares canonicalizeURLPart(urlPart) =
    // encodeURIComponent(decodeURIComponent(part)), per part of a catch-all (segment-cache-stage-3-prediction-skeptic §2.1:
    // @ : + , = &, raw non-ASCII, lowercase escapes did not fit; values as Next 16.4's server renders them, a malformed
    // escape kept as it is; iOS Routing suite: NNRouteTable.canonicalParam, the same vectors)
    for ((part, value) in listOf("1" to "1", "shirt-1" to "shirt-1", "a%20b" to "a%20b", "@alice" to "%40alice", "c++" to "c%2B%2B", "a:b" to "a%3Ab", "2024,05" to "2024%2C05", "x=y" to "x%3Dy", "a&b" to "a%26b", "é" to "%C3%A9", "caf%C3%A9" to "caf%C3%A9", "caf%c3%a9" to "caf%C3%A9", "%E6%97%A5%E6%9C%AC" to "%E6%97%A5%E6%9C%AC", "日本" to "%E6%97%A5%E6%9C%AC", "it's" to "it's", "a%21" to "a!", "@a/b,c" to "%40a/b%2Cc", "100%" to "100%", "%E6%97" to "%E6%97")) {
        check(p.canonicalParam(part) == value) { "canonical $part: ${p.canonicalParam(part)}, Next's $value" }
        check(p.fits(node("", 0, "children" to valued("id", value, node("__PAGE__", 0))), mapOf("id" to part, "?" to ""))) { "/np/$part fits its tree value $value" }
    }
    check(p.fits(node("", 0, "children" to NNRouteTree("slug", "c", "%40a/b%2Cc", 0, mutableListOf(NNRouteTree.Slot("children", node("__PAGE__", 0))))), mapOf("slug" to "@a/b,c", "?" to ""))) { "a catch-all canonicalized per part" }
    check(!p.fits(node("", 0, "children" to valued("id", "%40bob", node("__PAGE__", 0))), mapOf("id" to "@alice", "?" to ""))) { "another (encoded) value still does not fit" }
    // closed params (NNPrefetch: no tree predicted, no App Shell shared): the root hints of the segment-cache-protocol
    // skeptic's probe route /closed/[slug] (180306 = SubtreeHasClosedParams + 49234), its [slug] segment's
    // (114786 = IsClosedParam + 49250), and the same root without them (iOS Routing suite)
    // NEXT-16.4-ONLY: the from164 / isBefore165 checks here
    // (Next 16.4.6's numbers; trees keep 16.5's: NNPrefetchHint.from164, which FlightTreeBuilder applies to a 16.4 deployment)
    val h = NNPrefetchHint
    check(node("", h.from164(180306)).hasClosedParams && node("slug", h.from164(114786)).hasClosedParams) { "closed params: Next 16.4's hints 65536 / 131072" }
    check(!node("", h.from164(49234)).hasClosedParams && !node("slug", h.from164(49250)).hasClosedParams) { "no closed params without either hint (16.4)" }
    // Next 16.5 (PrefetchHint renumbered): ShouldAttemptStaticNavigation 65536 on every node of a static route,
    // IsClosedParam 131072, SubtreeHasClosedParams 262144 (iOS Routing suite, same vectors)
    check(!node("", 114770).hasClosedParams && !node("slug", 114786).hasClosedParams) { "16.5: ShouldAttemptStaticNavigation is not a closed param" }
    check(node("", 262144 or 114770).hasClosedParams && node("slug", 131072 or 49250).hasClosedParams) { "16.5: closed params 131072 / 262144" }
    check(h.from164(180306) == 49234 or 262144 && h.from164(114786) == 49250 or 131072 && h.from164(16386) == 16386) { "16.4 -> 16.5 numbering: ${h.from164(180306)}, ${h.from164(114786)}" }
    for ((version, before) in listOf("16.4" to true, "16.4.6" to true, "16.4.10" to true, "15.5.0" to true, "16.5.0" to false, "16.5.1-canary.3" to false, "16.6.0-canary.1" to false, "17.0.0" to false)) {
        check(h.isBefore165(version) == before) { "hint numbering of Next $version: ${if (before) "16.4" else "16.5"}" }
    }
    // a runtime prefetch from a segment down (NNPrefetch.Base): its request tree is the `children` chain, so the layouts
    // above that segment may have no other slot (app-router-conformance-23; iOS Routing suite)
    val slotted = node("", 0, "children" to node("a", 0, "children" to node("__PAGE__", 0), "modal" to node("__DEFAULT__", 0)))
    check(p.onChildrenChain(slotted, 0) && p.onChildrenChain(slotted, 1)) { "children chain: the root layout's only slot" }
    check(!p.onChildrenChain(slotted, 2)) { "children chain: a layout with @modal above the segment" }
    check(!p.onChildrenChain(node("", 0, "modal" to node("__DEFAULT__", 0)), 1)) { "children chain: a root without children" }
    // the levels a segment answer left out get their subtree hints from the levels below (iOS Routing suite)
    fun hinted(vararg h: Int): NNRouteTree = if (h.size == 1) node("", h[0]) else node("", h[0], "children" to hinted(*h.copyOfRange(1, h.size)))
    fun chain(t: NNRouteTree): List<Int> = listOf(t.hints) + t.slots.flatMap { chain(it.node) }
    check(chain(hinted(80, 112, 112, 98, 98, 162).withSubtreeHints) == listOf(82, 114, 114, 98, 98, 162)) { "subtree hints: partial prefetching" }
    check(chain(hinted(16, 0, 4 or 8192 or 131072).withSubtreeHints) == listOf(16 or 8 or 8192 or 262144, 8 or 8192 or 262144, 4 or 8192 or 131072)) { "subtree hints: loading, instant, closed params" }
    check(chain(hinted(65536, 65536).withSubtreeHints) == listOf(65536, 65536)) { "subtree hints: ShouldAttemptStaticNavigation is not propagated" }
    // the segment cache's sharing rule (NNClientCache.segmentServes; segment-cache-stage-2-per-segment-skeptic §2.1): a URL
    // with no route pattern (a rewrite, an intercepted modal, closed params) knows no param and must not take a segment
    // that read one (iOS Routing suite, same vectors)
    val np1 = mapOf("id" to "1", "?" to "")
    fun noPattern(route: String) = mapOf("\u0000url" to route)
    for ((v, what) in listOf(
        listOf(np1, mapOf("id" to "1", "?" to "x"), setOf("id"), true) to "a pattern URL with the same id (another query it did not read)",
        listOf(np1, mapOf("id" to "2", "?" to ""), setOf("id"), false) to "a pattern URL with another id",
        listOf(noPattern("/alias/1"), noPattern("/alias/2"), setOf("id"), false) to "a rewritten URL from another rewritten URL's segment that read id",
        listOf(np1, noPattern("/alias/1"), setOf("id"), false) to "a rewritten URL from a pattern URL's segment that read id",
        listOf(noPattern("/g/photos/1") + ("\u0000next" to "/g"), noPattern("/g/photos/2") + ("\u0000next" to "/g"), setOf("id"), false) to "an intercepted URL from another one's segment",
        listOf(noPattern("/ws/1"), noPattern("/ws/2"), emptySet<String>(), true) to "a segment that read no param serves any URL",
        listOf(np1, np1, null, true) to "a pending segment serves its own params",
        listOf(np1, mapOf("id" to "1", "?" to "x"), null, false) to "a pending segment only its own params")) {
        @Suppress("UNCHECKED_CAST")
        check(NNClientCache.segmentServes(v[0] as Map<String, String>, v[1] as Map<String, String>, v[2] as Set<String>?) == v[3]) { "segment cache: $what -> ${v[3]}" }
    }
    // what a static segment request may depend on, known before its answer (NNClientCache.ownParams; launch-prefetch-fanout):
    // its own path's params, never the query nor a param below a layout (iOS Routing suite, same vectors)
    for ((key, params, want) in listOf(
        Triple("/_index", mapOf("symbol" to "VWRL", "?" to ""), emptyMap()),
        Triple("/!KHRhYnMp", mapOf("symbol" to "VWRL", "?" to "a=1"), emptyMap()),
        Triple("/!KHRhYnMp/holdings/\$d\$symbol/__PAGE__", mapOf("symbol" to "VWRL", "?" to ""), mapOf("symbol" to "VWRL")),
        Triple("/\$d\$lang/blog", mapOf("lang" to "en", "slug" to "a/b", "?" to ""), mapOf("lang" to "en")),
        Triple("/\$d\$lang/blog/\$c\$slug/__PAGE__", mapOf("lang" to "en", "slug" to "a/b", "?" to "q"), mapOf("lang" to "en", "slug" to "a/b")),
        Triple("/conversation/__PAGE__/_head", mapOf("?" to "q=1"), emptyMap()),
        Triple("/conversation/__PAGE__", mapOf("\u0000url" to "/c?q=1", "\u0000next" to "/"), mapOf("\u0000url" to "/c?q=1", "\u0000next" to "/")))) {
        check(NNClientCache.ownParams(key, params) { it } == want) { "own params of $key: ${NNClientCache.ownParams(key, params) { it }}" }
    }
    // prefetch requests around Server Actions (nav/NNActionHold; vela-login-hang §5): none while an action runs, Next's
    // 300 ms cooldown after one that revalidated (restarted by the next), none after one that did not; a call that never
    // settles holds them 30 s at most (iOS Routing suite, same steps)
    run {
        var t = 1_000L
        val h = dev.nextnative.nav.NNActionHold { t }
        val steps = ArrayList<String>()
        fun step(label: String, want: Long) { val got = h.waitMs(); if (got != want) steps.add("$label: $got, want $want") }
        step("idle", 0)
        h.started(); t += 120; step("in flight", -1)
        h.settled(revalidated = true); step("revalidated, at once", 300)
        t += 50; h.started(); step("next action of the chain", -1)
        t += 400; h.settled(revalidated = true); t += 100; step("second settled 100 ms ago", 200)
        t += 200; step("after the cooldown", 0)
        h.started(); t += 80; h.settled(revalidated = false); step("an action that did not revalidate", 0)
        h.started(); t += 29_999; step("in flight 29.999 s", -1)
        t += 1; step("in flight 30 s: no longer held", 0)
        check(steps.isEmpty()) { "NNActionHold: ${steps.joinToString("; ")}" }
    }
    // a complete page's layouts as their segment's static response would hold them (NNRoutes.layoutPart), composed with
    // another route's page (Flight.compose): the route as its own segments' answers give it (iOS Routing suite)
    run {
        fun boundary(depth: Int, name: String?, children: List<NNNode>, slot: String = "children", template: Boolean = false) =
            NNNode.Element("nn-segment", null, listOfNotNull("slot" to NNValue.Str(slot), "depth" to NNValue.Number(depth.toDouble()), name?.let { "segment" to NNValue.Str(it) },
                if (template) "template" to NNValue.Bool(true) else null).toMap(), children)
        fun html(children: List<NNNode>) = listOf(NNNode.Element("html", null, emptyMap(), children))
        fun tree(page: List<NNNode>) = html(listOf(NNNode.Text("root"), boundary(1, "(tabs)", listOf(NNNode.Text("bar"), boundary(2, "__PAGE__", page)))))
        fun payload(tree: List<NNNode>) = NNRoutePayload(NNRoutePayload.Kind.NAVIGATION, "b", "/", tree, NNRouteMetadata(), NNRouteResources(), emptyList(), true)
        val home = payload(tree(listOf(NNNode.Text("home"))))
        val hole = listOf(NNNode.Pending("slot:children"))
        val part = NNRoutes.layoutPart(home, 1)
        check(part?.tree == html(listOf(NNNode.Text("root"), boundary(1, "(tabs)", listOf(NNNode.Text("bar"), boundary(2, null, hole)))))) { "layout part: the (tabs) layout with its slot left out" }
        check(NNRoutes.layoutPart(home, 0)?.tree == html(listOf(NNNode.Text("root"), boundary(1, null, hole)))) { "layout part: the root layout" }
        check(NNRoutes.layoutPart(home, 2) == null) { "layout part: a page is none" }
        val spine = payload(listOf(boundary(1, "(tabs)", listOf(boundary(2, "holdings", listOf(boundary(3, "__PAGE__", listOf(NNNode.Text("holdings")))))))))
        val composed = part?.let { Flight.compose(listOf(it, spine), listOf("/!KHRhYnMp", "/!KHRhYnMp/holdings/__PAGE__")) }
        check(composed?.tree == html(listOf(NNNode.Text("root"), boundary(1, "(tabs)", listOf(NNNode.Text("bar"), boundary(2, "holdings", listOf(boundary(3, "__PAGE__", listOf(NNNode.Text("holdings"))))))))) ) { "layout part: composed with another route's page" }
        check(NNRoutes.layoutPart(payload(tree(listOf(NNNode.Suspense(emptyList(), listOf(NNNode.Text("home")))))), 1) == null) { "layout part: none where a loading boundary may be" }
        check(NNRoutes.layoutPart(payload(tree(listOf(NNNode.Pending("x")))), 0) == null) { "layout part: none of a page with holes" }
        check(NNRoutes.layoutPart(payload(html(listOf(boundary(1, "a", emptyList(), slot = "modal"), boundary(1, "__PAGE__", listOf(NNNode.Text("p")))))), 0) == null) { "layout part: none with parallel slots" }
        check(NNRoutes.layoutPart(payload(html(listOf(boundary(1, "__PAGE__", listOf(NNNode.Text("p")), template = true)))), 0) == null) { "layout part: none around a template.tsx" }
    }
    // a route payload as Next 16.4's client takes one (fetch-server-response.js:129-139); the same vectors as iOS's DOM
    // suite (NNRouteStream.isPayload). corpus-navigation took any 200 of a static export's host, its SPA fallback's HTML too.
    for ((status, type, export, want) in listOf(
        listOf(200, "text/x-component", false, true), listOf(404, "text/x-component; charset=utf-8", false, true),
        listOf(200, "text/plain", false, false), listOf(200, "text/html", false, false), listOf(500, "text/x-component", false, false),
        listOf(200, "text/plain; charset=utf-8", true, true), listOf(200, "text/x-component", true, true),
        listOf(200, "text/html; charset=utf-8", true, false), listOf(200, null, true, false), listOf(404, "text/plain", true, false),
        // unauthorized() / forbidden() (next-errors-redirects): the payload carries the page Next shows
        listOf(401, "text/x-component", false, true), listOf(403, "text/x-component", false, true), listOf(401, "text/html", false, false))) {
        check(p.isPayload(status as Int, type as String?, export as Boolean) == want) { "isPayload($status, $type, export $export) != $want" }
    }
    // a 2xx that is no payload is a document (nav-non-page-answers; the same vectors as iOS's DOM suite, NNRouteStream.isDocument)
    for ((status, type, export, want) in listOf(
        listOf(200, "application/json", false, true), listOf(200, "application/pdf", false, true), listOf(200, "text/html; charset=utf-8", false, true),
        listOf(200, null, false, true), listOf(204, null, false, false), listOf(200, "text/x-component", false, false), listOf(404, "text/html", false, false),
        listOf(500, "text/html", false, false), listOf(307, null, false, false), listOf(200, "text/html", true, false), listOf(404, "text/x-component", false, false))) {
        check(p.isDocument(status as Int, type as String?, export as Boolean) == want) { "isDocument($status, $type, export $export) != $want" }
    }

    // Next's client cache (nav/NNClientCache.kt; ios/Tests/Routing/main.swift runs the same vectors)
    val aboutText = File(args[1]).readText()
    val visited = Flight.parse(aboutText.toByteArray(), null)
    check(visited.dynamicStaleTime == null) { "a response without d: no dynamic stale time" }
    // the root row's own `"d":"$undefined"` deletes a `d` written before it (JSON.parse: the last value), so `d` goes last
    val withD = aboutText.split("\n").joinToString("\n") { if (it.startsWith("0:{")) it.dropLast(1) + ",\"d\":10}" else it }
    check(Flight.parse(withD.toByteArray(), null).dynamicStaleTime == 10.0) { "d (unstable_dynamicStaleTime) decodes" }
    // NEXT-16.4-ONLY: this check
    // the hints read by the deployment's Next (NNBundle sets its module map's `nextVersion`: the manifest's `next`, else
    // 16.4): 114786 is IsClosedParam on 16.4, ShouldAttemptStaticNavigation on 16.5 (iOS Routing suite)
    val hinted114786 = aboutText.replaceFirst("\"s\":\"\",\"h\":528,", "\"s\":\"\",\"h\":114786,").toByteArray()
    for ((version, closed) in listOf("16.4" to true, "16.4.6" to true, "16.5.0" to false, null to false)) {
        val map = dev.nextnative.flight.NNModuleMap.paths(emptyMap()).also { it.nextVersion = version }
        val tree = Flight.parse(hinted114786, map).routeTree
        check(tree?.hasClosedParams == closed) { "route tree hints 114786 of a Next ${version ?: "(no deployment)"} map: closed ${tree?.hasClosedParams}" }
    }
    run {
        val full = dev.nextnative.nav.NNFullPrefetch<String>()
        full.remember("/a?x", 2, 10.0, 30.0, "response")
        check(full.take("/a?y", 11.0) { 2 } == null) { "full prefetch: exact URL only" }
        check(full.take("/a?x", 12.0) { 1 } == null) { "full prefetch: needs shared ancestors" }
        check(full.take("/a?x", 39.0) { 2 } == ("response" to 40.0)) { "full prefetch: original static deadline" }
        check(full.take("/a?x", 39.0) { 2 } == null) { "full prefetch: no resurrection after eviction" }
        full.remember("/a", 0, 10.0, 30.0, "old")
        check(full.take("/a", 40.0) { 0 } == null) { "full prefetch: expired" }
        full.remember("/a", 0, 50.0, 30.0, "new")
        full.clear()
        check(full.take("/a", 51.0) { 0 } == null) { "full prefetch: invalidation" }
    }
    val cache = NNClientCache()
    cache.store("/a", visited, 100.0, 104.0, null)
    check(cache.visit("/a", 104.0) == null) { "staleTimes.dynamic unset (0): a navigation's page is not reused" }
    cache.store("/a", visited, 100.0, 104.0, 30.0)
    check(cache.visit("/a", 129.9) != null) { "dynamic 30: reused until 30 s after the request" }
    check(cache.visit("/a", 130.0) == null) { "dynamic 30: stale at 30 s" }
    check(cache.visit("/a", 110.0) == null) { "an expired entry is dropped" }
    visited.dynamicStaleTime = 5.0
    cache.store("/a", visited, 100.0, 101.0, 30.0)
    check(cache.visit("/a", 104.9) != null && cache.visit("/a", 105.0) == null) { "d overrides staleTimes.dynamic" }
    visited.dynamicStaleTime = 0.0
    cache.store("/a", visited, 100.0, 101.0, 30.0)
    check(cache.visit("/a", 101.0) == null) { "d = 0: never reused" }
    visited.dynamicStaleTime = null
    cache.store("/a", visited, 100.0, 101.0, 30.0)
    cache.store("/a", visited, 100.0, 101.0, 0.0)
    check(cache.visit("/a", 101.0) == null) { "a newer response with no stale time replaces the entry" }
    cache.store("/s", visited.copy(isComplete = false), 100.0, 101.0, 30.0)
    check(cache.visit("/s", 101.0) == null) { "an incomplete response is not kept" }
    cache.store("/a", visited, 100.0, 101.0, 30.0)
    cache.clear()
    check(cache.isEmpty()) { "a revalidating action, refresh(), an HMR refresh: the whole cache goes" }
    for (i in 0 until NNClientCache.MAX_VISITS + 5) cache.store("/p$i", visited, 100.0 + i, 160.0, 300.0)
    check(cache.visit("/p0", 160.0) == null && cache.visit("/p${NNClientCache.MAX_VISITS + 4}", 160.0) != null) { "at most MAX_VISITS, the soonest stale go" }
    check(NNClientCache.staticStaleTime(null) == 300.0 && NNClientCache.staticStaleTime(10.0) == 30.0 && NNClientCache.staticStaleTime(600.0) == 600.0) { "staleTimes.static: default 300 s, at least 30 s" }
    check(NNClientCache.prefetchStaleTime(null, null) == 300.0 && NNClientCache.prefetchStaleTime(null, 120.0) == 120.0) { "a prefetch without staleTime: staleTimes.static" }
    check(NNClientCache.prefetchStaleTime(5.0, null) == 30.0 && NNClientCache.prefetchStaleTime(900.0, null) == 900.0) { "a prefetch's staleTime, at least 30 s" }
    // Only a middleware-only source can reuse a prefetch, and only for a local page outside middleware.
    val redirectTable = NNRoutes.of(mapOf("routing" to mapOf(
        "pages" to listOf("p", "again").map { mapOf("page" to "/$it", "segments" to listOf(it)) },
        "serverRules" to listOf("^/docs/(from|again)$", "^/from$"))))
    fun prefetchedRedirect(location: String, from: String = "/from?id=2", base: String = "/docs") =
        NNClientCache.prefetchRedirect(location, from, redirectTable, base)
    check(prefetchedRedirect("/docs/p", "/again") == null && prefetchedRedirect("/docs/p", "/unknown") == null) { "page or unknown source" }
    check(prefetchedRedirect("/docs/p?id=2&id=3") == "/p?id=2&id=3") { "redirect keeps query" }
    for (location in listOf("//host/p", "/docs//host", "https://other.test/", "/docs/../p", "/docs/%2e%2E/p", "/docs/\\host", "/outside", "/docs/p#h", "/docs/p?a=1&_rsc=x", "/docs/p?%5frsc=x", "/docs/missing", "/docs/again")) {
        check(prefetchedRedirect(location) == null) { "unsafe prefetch redirect: $location" }
    }
    check(prefetchedRedirect("//other.test/", base = "") == null) { "redirect origin" }
    // /both matches either way, so the source cannot mask a missed destination rule.
    val savedBase = NNBasePath.path
    val savedSlash = NNBasePath.trailingSlash
    try {
        NNBasePath.path = "/docs"
        NNBasePath.trailingSlash = true
        val rules = NNRoutes.of(mapOf("routing" to mapOf(
            "pages" to listOf("p", "safe").map { mapOf("page" to "/$it", "segments" to listOf(it)) },
            "serverRules" to listOf("^/docs/from$", "^/docs/both/?$", "^/docs/only/$", "^/docs/p/$"))))
        fun redirect(from: String, location: String) = NNClientCache.prefetchRedirect(location, from, rules, NNBasePath.path)
        check(redirect("/from", "/docs/p") == null) { "trailingSlash: /docs/p/ belongs to middleware" }
        check(redirect("/both", "/docs/p?q=1") == null) { "trailingSlash: check the destination server path" }
        check(redirect("/from", "/docs/safe") == null) { "trailingSlash: /docs/from/ is outside middleware" }
        check(redirect("/only?q=1", "/docs/safe?q=1") == "/safe?q=1") { "trailingSlash: allow a matching source and keep the query" }
    } finally {
        NNBasePath.path = savedBase
        NNBasePath.trailingSlash = savedSlash
    }
    // the URL a rewritten full prefetch is kept under (NNPrefetch; iOS Routing main.swift twin, app-router-conformance-17)
    check(NNClientCache.renderedURL("/a?x=1", null, null) == null) { "renderedURL: no rewrite" }
    // next.config `experimental.optimisticRouting: false` (the synthetic app's; the demo keeps Next's default; iOS Routing
    // main.swift twin, app-router-conformance-20)
    check(!app.optimisticRouting && demo.optimisticRouting) { "optimisticRouting from the route table" }
    check(NNClientCache.predicts(true, "/p/a", "/p/b?x=1", prefetch = true)) { "optimistic routes: any URL of the pattern" }
    check(!NNClientCache.predicts(false, "/p/a", "/p/a?x=2", prefetch = true)) { "no optimistic routes: a prefetch asks its own tree" }
    check(NNClientCache.predicts(false, "/p/a", "/p/a?x=2", prefetch = false)) { "no optimistic routes: a navigation, another search" }
    check(!NNClientCache.predicts(false, "/p/a", "/p/b", prefetch = false)) { "no optimistic routes: a navigation, another path" }
    // URLs whose answer the server decides (`routing.serverRules`; bundled-page-no-tree-request, iOS Routing main.swift twin)
    fun serverRules(vararg rules: String) = NNRoutes.of(mapOf("routing" to mapOf("pages" to emptyList<Any>(), "serverRules" to rules.toList())))
    val decided = serverRules("""^(?:\/(_next\/data\/[^/]{1,}))?\/items\/13(\.json|\.rsc|\.segments\/.+\.segment\.rsc)?[\/#\?]?$""",
        """^(?:\/(_next\/data\/[^/]{1,}))?\/en(?:\/((?:[^\/#\?]+?)(?:\/(?:[^\/#\?]+?))*))?(\.json|\.rsc|\.segments\/.+\.segment\.rsc)?[\/#\?]?$""",
        """^(?!\/_next)\/caf\u00e9(?:\/)?$""")
    for ((path, want) in listOf("/items/13" to true, "/items/13/" to true, "/items/130" to false, "/items/12" to false, "/en" to true, "/en/a/b" to true,
        "/english" to false, "/" to false, "/caf%C3%A9" to true, "/caf%E9" to false)) check(decided.serverDecides(path) == want) { "serverDecides($path) is $want" }
    check(NNRoutes.of(mapOf("routing" to mapOf("pages" to emptyList<Any>()))).let { it.serverDecides("/") && !it.serverDecides("/", unknown = false) }) { "serverDecides: an older compiler's table, not known: every URL" }
    check(!serverRules().serverDecides("/") && serverRules("^/.*$").serverDecides("/any") && serverRules("(").serverDecides("/any")) { "serverDecides: no rule, every URL, a regex refused" }
    check(!demo.serverDecides("/")) { "the demo has no proxy" }
    check(NNClientCache.renderedURL("/t?q=rewritesA", null, "q=r") == "/t?q=r") { "renderedURL: query rewritten" }
    check(NNClientCache.renderedURL("/t?q=alsoB", null, "q=r") == NNClientCache.renderedURL("/t?q=rewritesA", null, "q=r")) { "renderedURL: two URLs, one rendered" }
    check(NNClientCache.renderedURL("/greet", "/p", "g=hi") == "/p?g=hi") { "renderedURL: path and query" }
    check(NNClientCache.renderedURL("/no-greet?a=1", "/p", null) == "/p?a=1") { "renderedURL: path only keeps the URL's query" }
    check(NNClientCache.renderedURL("/x", "/p", "") == "/p") { "renderedURL: an empty rendered query" }
    // a page only a parallel slot has (`dash/@team/[case]`): the slot, its boundary's depth and Next's request tree with
    // `refetch` on the slot's first segment (app-router-conformance-24 §3.4; acr-25: iOS Routing twin, same strings), and
    // whether a navigation from the host's page may ask for that slot only and lay the answer over it (laysSlot; iOS
    // NNRouter.slotBase)
    run {
        val slotTable = NNRoutes.of(mapOf("routing" to NNJSON.parse("""{"pages":[{"page":"/dash","segments":["dash"]},{"page":"/dash/[case]","segments":["dash"],"slot":"team"},
            {"page":"/dash/[case]/more","segments":["dash"],"slot":"team"}]}""")))
        fun decoded(r: NNPrefetchProtocol.SlotRequest?) = r?.let { java.net.URLDecoder.decode(it.tree, "UTF-8") }
        val a = slotTable.match("/dash/x")?.let(NNPrefetchProtocol::slotRequest)
        check(a?.slot == "team" && a.depth == 2 && decoded(a) == """["",{"children":["dash",{"children":["__DEFAULT__",{}],"team":[["case","x","d",null],{"children":["__PAGE__",{}]},null,"refetch"]}]}]""") {
            "slotRequest: the slot's tree, refetch on its first segment (${decoded(a)})" }
        val b = slotTable.match("/dash/y/more")?.let(NNPrefetchProtocol::slotRequest)
        check(b?.depth == 2 && decoded(b) == """["",{"children":["dash",{"children":["__DEFAULT__",{}],"team":[["case","y","d",null],{"children":["more",{"children":["__PAGE__",{}]}]},null,"refetch"]}]}]""") {
            "slotRequest: segments below the slot's first (${decoded(b)})" }
        check(slotTable.match("/dash")?.let(NNPrefetchProtocol::slotRequest) == null) { "slotRequest: none for the host's own page" }
        fun seg(depth: Int, name: String, slot: String = "children", vararg children: NNNode) =
            NNNode.Element("nn-segment", null, mapOf("slot" to NNValue.Str(slot), "depth" to NNValue.Number(depth.toDouble()), "segment" to NNValue.Str(name)), children.toList())
        fun left(vararg depth2: NNNode, host: String = "dash") = NNRoutePayload(NNRoutePayload.Kind.NAVIGATION, "b", "/dash",
            listOf(NNNode.Element("html", null, emptyMap(), listOf(seg(1, host, "children", *depth2)))), NNRouteMetadata(), NNRouteResources(), emptyList(), true)
        val m = slotTable.match("/dash/x")!!
        val page = seg(2, "__PAGE__", "children", NNNode.Text("p"))
        check(NNRoutes.laysSlot(left(page, seg(2, "__DEFAULT__", "team")), m, "team", 2)) { "laysSlot: the host's one other slot is the page's" }
        check(!NNRoutes.laysSlot(left(page, seg(2, "__DEFAULT__", "team"), seg(2, "__DEFAULT__", "extra")), m, "team", 2)) { "laysSlot: not with another slot beside it" }
        check(!NNRoutes.laysSlot(left(page), m, "team", 2)) { "laysSlot: not without the slot in the page left" }
        check(!NNRoutes.laysSlot(left(page, seg(2, "__DEFAULT__", "team"), host = "other"), m, "team", 2)) { "laysSlot: not under another host layout" }
    }
    check(NNClientCache.headerStaleTime("60") == 60.0 && NNClientCache.headerStaleTime(null) == null && NNClientCache.headerStaleTime("x") == null) { "x-nextjs-stale-time" }
    // another URL of the path's payload as this URL's loading state (NNNavigator.loadingState: Next's search params
    // aliasing; the parse-time cut Flight.parseLoadingState gives on the same bytes; app-router-conformance-18, iOS Routing twin)
    val loadingPost = File(File(args[0]).parentFile, "../Flight/fixtures/loading-state.rsc").readBytes()
    val wholePost = Flight.parse(loadingPost, null)
    val cutPost = NNRoutes.loadingState(wholePost, 2)
    check(cutPost?.tree == Flight.parseLoadingState(loadingPost, null, 2).tree && cutPost?.isComplete == false) { "a cached payload cut at its loading.tsx = the parse-time loading state" }
    check(NNRoutes.loadingState(wholePost, 1) == null && NNRoutes.loadingState(wholePost, 3) == null) { "no loading boundary at that segment: no loading state" }
    // a loading.tsx no layout above it reads params for (`sharedLoading`): the cut another URL of the route showed is every
    // URL's loading state, its deployment's only; its layouts are server-rendered (the cookie user), so clear() (invalidate)
    // drops it (phone-feedback-scroll-loading + its fix; iOS Routing twin)
    check(demo.match("/blog/streaming")?.page?.sharedLoading == 2 && demo.match("/docs/x")?.page?.sharedLoading == null) { "sharedLoading decodes" }
    val loadings = NNClientCache()
    loadings.keepLoadingState("/blog/[slug]", cutPost!!, "d1")
    check(loadings.loadingState("/blog/[slug]", "d1")?.tree == cutPost.tree) { "the route's loading state" }
    check(loadings.loadingState("/blog/[slug]", "d2") == null && loadings.loadingState("/docs/[[...path]]", "d1") == null) { "never another deployment's, nor another route's" }
    loadings.clear()
    check(loadings.loadingState("/blog/[slug]", "d1") == null) { "invalidate drops the kept loading state (its layouts' data)" }
    // a navigation that asks only for the segments a prefetch lacks (NNNavigator.fetch, Next's createDynamicRequestTree):
    // segment-cache/basic's /partially-static/target-page, the whole route and the answer to a tree that refetches its page
    // (app-router-conformance-19, iOS Routing twin)
    val refetchWhole = Flight.parse(File(File(args[0]).parentFile, "refetch-whole.rsc").readBytes(), null)
    val refetchPage = Flight.parse(File(File(args[0]).parentFile, "refetch-page.rsc").readBytes(), null)
    fun holed(nodes: List<NNNode>, depth: Int, extra: Boolean = false): List<NNNode> = nodes.map { n ->
        when (n) {
            is NNNode.Element -> if (n.tag == "nn-segment" && n.props["depth"]?.number?.toInt() == depth && (n.props["slot"]?.string ?: "children") == "children")
                n.copy(children = if (extra) n.children + NNNode.Pending("x") else listOf(NNNode.Pending("x")))
                else n.copy(children = holed(n.children, depth, extra))
            is NNNode.Client -> n.copy(children = holed(n.children, depth, extra))
            is NNNode.Suspense -> n.copy(children = holed(n.children, depth, extra))
            else -> n
        }
    }
    val refetchBase = refetchWhole.copy(tree = holed(refetchWhole.tree, 3), isComplete = false)
    check(NNRoutes.topDepth(refetchPage.tree) == 3 && NNRoutes.topDepth(refetchWhole.tree) == null) { "the page's answer starts at its depth (3)" }
    check(NNRoutes.refetchDepth(refetchBase, 2, 3) == 3 && NNRoutes.refetchDepth(refetchBase, 1, 3) == 3) { "a prefetch with the layouts: the request starts at the page" }
    check(NNRoutes.refetchDepth(refetchBase, 3, 3) == null) { "the page swapped: from the swapped segment, as before" }
    val refetchLayoutHole = refetchBase.copy(tree = holed(refetchBase.tree, 1, extra = true))
    val dynamicPath = listOf("group", "[slug]")
    check(NNRoutes.fallbackDepth(refetchBase, dynamicPath) == 2 && NNRoutes.fallbackDepth(refetchLayoutHole, dynamicPath) == null) {
        "keep prerendered layouts only when the dynamic subtree covers all pending rows"
    }
    check(NNRoutes.refetchDepth(refetchLayoutHole, 1, 3) == null && NNRoutes.refetchDepth(refetchLayoutHole, 2, 3) == 3) { "a layout with a hole of its own is asked for" }
    // a segment navigation's prefetch is complete when the segment it swaps has no pending row, whatever a layout above
    // lacks (prefetch-static-shell's ensureStatic = "navigation"; app-router-conformance-22, iOS NNRouter.isComplete)
    fun seg(depth: Int, vararg children: NNNode) = NNNode.Element("nn-segment", null, mapOf("depth" to NNValue.Number(depth.toDouble()), "slot" to NNValue.Str("children"), "segment" to NNValue.Str("s$depth")), children.toList())
    val layoutHole = refetchWhole.copy(tree = listOf(NNNode.Element("html", null, emptyMap(), listOf(NNNode.Pending("head"), seg(1, NNNode.Pending("x"), seg(2, NNNode.Text("page")))))), isComplete = false)
    check(NNRoutes.isComplete(layoutHole, 2) && !NNRoutes.isComplete(layoutHole, 1) && !NNRoutes.isComplete(layoutHole, 0)) { "complete below a layout's hole, not at that layout nor the whole route" }
    check(!NNRoutes.isComplete(layoutHole.copy().also { it.isFallback = true }, 2) && !NNRoutes.isComplete(layoutHole, 3)) { "never a fallback shell; nothing at a depth it does not hold" }
    // racketshop C-194: what shows at once for a segment navigation places the segment it swaps, not as a hole outside
    // every Suspense boundary (the bundle's `/en` App Shell: a `[locale]` layout that reads the request); one inside a
    // boundary shows its fallback; the whole route (0) shows any shell (NNNavigator.load; iOS NNRouter.load)
    val localeHole = layoutHole.copy(tree = listOf(NNNode.Element("html", null, emptyMap(), listOf(seg(1, NNNode.Element("body", null, emptyMap(), listOf(NNNode.Pending("L2"))))))))
    val suspended = layoutHole.copy(tree = listOf(NNNode.Element("html", null, emptyMap(), listOf(seg(1, NNNode.Suspense(listOf(NNNode.Text("…")), listOf(NNNode.Pending("L2"))))))))
    check(!NNRoutes.placesSegment(localeHole, 1) && !NNRoutes.placesSegment(localeHole, 2) && NNRoutes.placesSegment(localeHole, 0)) { "a hole outside Suspense at the swapped segment (or no such segment): the page shown stays; the whole route shows" }
    check(NNRoutes.placesSegment(suspended, 1) && NNRoutes.placesSegment(layoutHole, 2) && !NNRoutes.placesSegment(layoutHole, 1)) { "a hole inside a boundary: its fallback shows; a layout's hole above the swapped segment does not count" }
    val refetchLaid = NNRoutes.graft(refetchPage, refetchBase, 3)
    check(refetchLaid?.tree == refetchWhole.tree && refetchLaid?.isComplete == refetchPage.isComplete && refetchLaid?.metadata == refetchPage.metadata) { "the page's answer laid over the prefetch = the whole route's answer" }
    check(NNRoutes.graft(refetchPage, refetchBase, 2) == null && NNRoutes.graft(refetchWhole, refetchBase, 4) == null) { "an answer that does not start at the requested segment is not laid over" }
    check(NNRoutes.graft(refetchWhole, refetchBase, 3) === refetchWhole) { "a whole route's answer (a fully static page's prerender) is shown as it came, not asked again" }
    val staticMatch = NNRoutes.Match(NNRoutes.Page("/partially-static/target-page", listOf("partially-static", "target-page"), null, null, 0), "/partially-static/target-page")
    check(java.net.URLDecoder.decode(NNPrefetchProtocol.routerStateTree(staticMatch, 3), "UTF-8") == """["",{"children":["partially-static",{"children":["target-page",{"children":["__PAGE__",{},null,"refetch"]}]}]}]""") { "the request tree refetches the page (Chrome's tree for this navigation, without its hints)" }
    val dynamicMatch = NNRoutes.Match(NNRoutes.Page("/blog/[slug]", listOf("blog", "[slug]"), null, null, 0), "/blog/x", mapOf("slug" to "x"))
    check(java.net.URLDecoder.decode(NNPrefetchProtocol.routerStateTree(dynamicMatch, 3), "UTF-8") == """["",{"children":["blog",{"children":[["slug","x","d",null],{"children":["__PAGE__",{},null,"refetch"]}]}]}]""") { "a dynamic segment in the request tree" }
    // app-router-conformance-19 fix (the skeptic's probe answers, iOS Routing twin): an answer that starts at the page has
    // no LayoutRouter above it; laid over the base it ends as the whole route's would. /plain/x/go (redirect() behind
    // loading.tsx) and /plain/x/boom (throws; boom/error.tsx) answered from the page (depth 4) and from `plain` (the base)
    fun acr19(name: String) = Flight.parse(File(File(args[0]).parentFile, "acr19-$name.rsc").readBytes(), null)
    fun acr19Any(nodes: List<NNNode>, p: (NNNode) -> Boolean): Boolean = nodes.any { n ->
        p(n) || when (n) {
            is NNNode.Element -> acr19Any(n.children, p) // (not inside a client component: error.tsx holds the row it caught)
            is NNNode.Suspense -> acr19Any(n.children, p) || acr19Any(n.fallback, p)
            else -> false
        }
    }
    val acr19Go = acr19("go-from-plain")
    val acr19Tpl = acr19("tpl-from-plain")
    val acr19GoLaid = NNRoutes.graft(acr19("go-page"), acr19Go, 4)
    check(acr19GoLaid != null && acr19Any(acr19GoLaid.tree) { it is NNNode.Redirect && it.url == "/plain/x/settings" } && !acr19Any(acr19GoLaid.tree) { it is NNNode.Error }) { "a page's redirect() laid over the base: a redirect node, as the whole route's answer (no error row)" }
    check(acr19GoLaid != null && NNIntercepts.slotNode(acr19GoLaid.tree, "children", 4) == NNIntercepts.slotNode(acr19Go.tree, "children", 4)) { "the laid page keeps its boundary and loading Suspense (= the answer from `plain`)" }
    fun acr19Rows(nodes: List<NNNode>): List<NNNode> = nodes.map { n -> // (an error row's id differs between two answers)
        when (n) {
            is NNNode.Error -> n.copy(chunk = "")
            is NNNode.Element -> n.copy(children = acr19Rows(n.children))
            is NNNode.Client -> n.copy(children = acr19Rows(n.children))
            is NNNode.Suspense -> n.copy(fallback = acr19Rows(n.fallback), children = acr19Rows(n.children))
            else -> n
        }
    }
    val acr19Boom = acr19("boom-from-plain")
    val acr19BoomLaid = NNRoutes.graft(acr19("boom-page"), acr19Boom, 4)
    check(acr19BoomLaid != null && acr19Rows(listOfNotNull(NNIntercepts.slotNode(acr19BoomLaid.tree, "children", 4))) == acr19Rows(listOfNotNull(NNIntercepts.slotNode(acr19Boom.tree, "children", 4)))
        && !acr19Any(acr19BoomLaid.tree) { it is NNNode.Error }) { "a page that throws, laid over the base: its error.tsx shows the error (= the answer from `plain`)" }
    val acr19NF = acr19("nf-from-plain")
    val acr19NFLaid = NNRoutes.graft(acr19("nf-page"), acr19Go, 4)
    check(acr19NFLaid != null && NNIntercepts.slotNode(acr19NFLaid.tree, "children", 3) == NNIntercepts.slotNode(acr19NF.tree, "children", 3)
        && NNHeadItem.robotsNoindex in acr19NFLaid.head && !acr19Any(acr19NFLaid.tree) { it is NNNode.Error }) { "a page's notFound() laid over the base: [team]'s not-found.tsx (= the answer from `plain`)" }
    check(NNRoutes.graft(acr19("nf-page"), acr19("go-page"), 4) == null) { "notFound() no boundary of the base catches: asked again" }
    check(acr19Any(acr19Tpl.tree) { it is NNNode.Element && it.tag == "div" && (it.props["className"] == NNValue.Str("tpl") || it.props["class"] == NNValue.Str("tpl")) }
        && NNIntercepts.slotNode(acr19Tpl.tree, "children", 4)?.let(NNRoutes::hasTemplate) == true
        && NNIntercepts.slotNode(acr19Go.tree, "children", 4)?.let(NNRoutes::hasTemplate) == false) { "a user template.tsx marks its boundary" }
    check(NNRoutes.refetchDepth(acr19Tpl, 1, 4) == 3 && NNRoutes.refetchDepth(acr19Go, 1, 4) == 4) { "a request never starts below a template.tsx (only the layout above renders it)" }
    check(NNRoutes.graft(acr19("go-page"), acr19Tpl, 4) == null && !NNRoutes.laysPage(acr19Tpl, 4) && NNRoutes.laysPage(acr19Go, 4)) { "an answer at a boundary with a template.tsx is not laid over; a link to the URL shown asks from above" }
    // a link to /par shown (a layout with @a and @b): Next refetches every slot's page, natively the whole route
    val acr19Par = acr19("par-whole")
    check(NNIntercepts.slotNode(acr19Par.tree, "children", 2) != null && !NNRoutes.laysPage(acr19Par, 2)) { "a route with parallel slots: a link to the URL shown asks for the whole route" }
    check(NNClientCache.configured(mapOf("staleTimes" to mapOf("dynamic" to 30, "static" to 180.0)), "dynamic") == 30.0 && NNClientCache.configured(emptyMap<String, Any?>(), "static") == null) { "the manifest's staleTimes" }

    // Next's back/forward cache (nav/NNBackForwardCache.kt; ios/Tests/Routing/main.swift runs the same vectors): Next 16.4's
    // test/e2e/app-dir/back-forward-cache, a page's content standing for its React state
    val evicted = ArrayList<String>()
    fun bfcache(cc: Boolean = true) = NNBackForwardCache<String>(cc).also { it.onEvict = { c -> evicted.add(c) } }
    var bf = bfcache()
    bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1") // back
    check(bf.keep("/page/2", "p2")) { "back/forward buttons: page 2 left by back is kept" }
    check(bf.take("/page/2?param=true") == "p2" && bf.take("/page/2") == null) { "forward (any search params): page 2's state, taken once" }
    bf = bfcache()
    for (n in 1..4) bf.shown("/page/$n")
    check(bf.isKept("/page/2") && bf.isKept("/page/3") && !bf.isKept("/page/1")) { "up to N: after pages 1-4 Next holds 4, 3, 2" }
    bf.shown("/page/2")
    check(!bf.isKept("/page/1")) { "a link back to page 1 after 2: page 1 starts again (Count: 0)" }
    bf = bfcache()
    bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1")
    bf.keep("/page/2", "p2")
    repeat(3) { bf.shown("/page/2"); bf.shown("/page/1") }
    check(bf.isKept("/page/2") && bf.take("/page/2") == "p2") { "back and forth between the same two pages: nothing evicted" }
    bf = bfcache(); evicted.clear()
    bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1")
    bf.keep("/page/2", "p2")
    bf.shown("/page/3"); bf.shown("/page/4")
    check(evicted == listOf("p2") && bf.kept.isEmpty()) { "a fourth page at the level evicts the kept page shown longest ago" }
    bf = bfcache(); evicted.clear()
    bf.shown("/docs/a"); bf.shown("/blog/x"); bf.shown("/docs/a")
    bf.keep("/blog/x", "x")
    bf.shown("/shop"); bf.shown("/about")
    check(evicted == listOf("x") && !bf.isKept("/blog/x")) { "a section dropped from the root level takes its pages' states with it" }
    bf.shown("/blog/x")
    check(bf.isKept("/blog/x") && !bf.isKept("/blog/y")) { "shown again: a new list for the section" }
    bf = bfcache()
    bf.shown("/page"); bf.shown("/page/2")
    check(bf.isKept("/page") && bf.isKept("/page/2")) { "a page and its child page are two segments of one level" }
    bf = bfcache(false)
    bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1")
    check(!bf.keep("/page/2", "p2") && bf.entries == 1) { "without cacheComponents Next keeps nothing (1 entry: the shown page)" }
    bf = bfcache(); evicted.clear()
    bf.shown("/a"); bf.shown("/b"); bf.shown("/a")
    bf.keep("/b", "b")
    bf.clear()
    check(evicted == listOf("b") && bf.take("/b") == null) { "a memory warning frees what is kept" }
    check(NNBackForwardCache.key("/page/2/?q=1#h") == "/page/2" && NNBackForwardCache.key("?q") == "/") { "keys: the path" }

    // routes have no trailing slash (iOS NNRouter.route), usePathname() keeps one under next.config trailingSlash, as
    // Next's in Chrome (tpcr-android-nav-semantics NAV-18; iOS: ios/Tests/Routing/main.swift, the pathname vectors)
    for ((route, want) in listOf("/about/" to "/about", "/" to "/", "/a/b/?q=1#h" to "/a/b?q=1#h", "/a//" to "/a", "/a/#x" to "/a#x", "/a?b=/c/" to "/a?b=/c/"))
        check(NNBasePath.withoutTrailingSlash(route) == want) { "route of $route: $want (${NNBasePath.withoutTrailingSlash(route)})" }
    // (a last segment with a dot gets none, Next's normalizePathTrailingSlash: tpcr-android-nav-semantics fix, `dotted`)
    for ((path, slash, want) in listOf(Triple("/about", true, "/about/"), Triple("/", true, "/"), Triple("/about", false, "/about"), Triple("/about/", true, "/about/"),
            Triple("/messages/4.2", true, "/messages/4.2"), Triple("/feed.xml", true, "/feed.xml"), Triple("/a.b/c", true, "/a.b/c/"), Triple("/x.", true, "/x./")))
        check(NNBasePath.pathname(path, slash) == want) { "usePathname() of $path, trailingSlash $slash: $want (${NNBasePath.pathname(path, slash)})" }
    // requests under trailingSlash ask the slashed URL at once, as Next's client (no 308 first), with or without basePath
    for ((route, base, want) in listOf(Triple("/about?_rsc=1", "", "/about/?_rsc=1"), Triple("/x?q=1#h", "/docs", "/docs/x/?q=1#h"), Triple("/m/4.2?_rsc=1", "", "/m/4.2?_rsc=1"),
            Triple("/", "", "/"), Triple("/?q", "", "/?q"), Triple("/about/", "", "/about/"), Triple("//cdn/x", "", "/cdn/x/")))
        check(NNBasePath.server(route, base, true) == want) { "trailingSlash, basePath $base: route $route -> $want (${NNBasePath.server(route, base, true)})" }
    // next.config basePath (nav/NNBasePath; iOS: ios/Tests/Routing/main.swift, the same vectors): route <-> server path
    for (href in listOf("javascript:", " \tJaVaScRiPt:noop", "\u0001j\na\rv\taScript\n:")) {
        check(NNBasePath.isJavaScriptURL(href)) { "blocks a script scheme before routing" }
    }
    for (href in listOf("", "java", "java script:", "/javascript:note", "/?next=javascript:", "javascriptx:", "https://example.org")) {
        check(!NNBasePath.isJavaScriptURL(href)) { "preserves ordinary destinations: $href" }
    }
    check(NNBasePath.server("/", "/docs", false) == "/docs") { "basePath /docs: route / -> server path /docs (${NNBasePath.server("/", "/docs", false)})" }
    check(NNBasePath.server("/", "/docs", true) == "/docs/") { "basePath /docs: route / -> server path /docs/ (${NNBasePath.server("/", "/docs", true)})" }
    check(NNBasePath.server("/x", "/docs", false) == "/docs/x") { "basePath /docs: route /x -> server path /docs/x (${NNBasePath.server("/x", "/docs", false)})" }
    check(NNBasePath.server("/x/", "/docs", false) == "/docs/x/") { "basePath /docs: route /x/ -> server path /docs/x/ (${NNBasePath.server("/x/", "/docs", false)})" }
    check(NNBasePath.server("/?q=1", "/docs", false) == "/docs?q=1") { "basePath /docs: route /?q=1 -> server path /docs?q=1 (${NNBasePath.server("/?q=1", "/docs", false)})" }
    check(NNBasePath.server("/?q=1", "/docs", true) == "/docs/?q=1") { "basePath /docs: route /?q=1 -> server path /docs/?q=1 (${NNBasePath.server("/?q=1", "/docs", true)})" }
    check(NNBasePath.server("/#h", "/docs", false) == "/docs#h") { "basePath /docs: route /#h -> server path /docs#h (${NNBasePath.server("/#h", "/docs", false)})" }
    check(NNBasePath.server("/x?q=1#h", "/docs", false) == "/docs/x?q=1#h") { "basePath /docs: route /x?q=1#h -> server path /docs/x?q=1#h (${NNBasePath.server("/x?q=1#h", "/docs", false)})" }
    check(NNBasePath.server("/x?_rsc=abc", "/docs", false) == "/docs/x?_rsc=abc") { "basePath /docs: route /x?_rsc=abc -> server path /docs/x?_rsc=abc (${NNBasePath.server("/x?_rsc=abc", "/docs", false)})" }
    check(NNBasePath.server("/index.txt", "/docs", false) == "/docs/index.txt") { "basePath /docs: route /index.txt -> server path /docs/index.txt (${NNBasePath.server("/index.txt", "/docs", false)})" }
    check(NNBasePath.server("x", "/docs", false) == "x") { "basePath /docs: route x -> server path x (${NNBasePath.server("x", "/docs", false)})" }
    check(NNBasePath.server("?q", "/docs", false) == "?q") { "basePath /docs: route ?q -> server path ?q (${NNBasePath.server("?q", "/docs", false)})" }
    check(NNBasePath.server("/x", "", false) == "/x") { "basePath : route /x -> server path /x (${NNBasePath.server("/x", "", false)})" }
    check(NNBasePath.server("/", "/a/b", false) == "/a/b") { "basePath /a/b: route / -> server path /a/b (${NNBasePath.server("/", "/a/b", false)})" }
    check(NNBasePath.route("/docs", "/docs") == "/") { "basePath /docs: server path /docs -> route / (${NNBasePath.route("/docs", "/docs")})" }
    check(NNBasePath.route("/docs/", "/docs") == "/") { "basePath /docs: server path /docs/ -> route / (${NNBasePath.route("/docs/", "/docs")})" }
    check(NNBasePath.route("/docs/x", "/docs") == "/x") { "basePath /docs: server path /docs/x -> route /x (${NNBasePath.route("/docs/x", "/docs")})" }
    check(NNBasePath.route("/docs/x/", "/docs") == "/x/") { "basePath /docs: server path /docs/x/ -> route /x/ (${NNBasePath.route("/docs/x/", "/docs")})" }
    check(NNBasePath.route("/docs?q=1", "/docs") == "/?q=1") { "basePath /docs: server path /docs?q=1 -> route /?q=1 (${NNBasePath.route("/docs?q=1", "/docs")})" }
    check(NNBasePath.route("/docs/?q=1", "/docs") == "/?q=1") { "basePath /docs: server path /docs/?q=1 -> route /?q=1 (${NNBasePath.route("/docs/?q=1", "/docs")})" }
    check(NNBasePath.route("/docs#h", "/docs") == "/#h") { "basePath /docs: server path /docs#h -> route /#h (${NNBasePath.route("/docs#h", "/docs")})" }
    check(NNBasePath.route("/docs/x?q=1#h", "/docs") == "/x?q=1#h") { "basePath /docs: server path /docs/x?q=1#h -> route /x?q=1#h (${NNBasePath.route("/docs/x?q=1#h", "/docs")})" }
    check(NNBasePath.route("/docsx", "/docs") == null) { "basePath /docs: server path /docsx -> route None (${NNBasePath.route("/docsx", "/docs")})" }
    check(NNBasePath.route("/x", "/docs") == null) { "basePath /docs: server path /x -> route None (${NNBasePath.route("/x", "/docs")})" }
    check(NNBasePath.route("/", "/docs") == null) { "basePath /docs: server path / -> route None (${NNBasePath.route("/", "/docs")})" }
    check(NNBasePath.route("/a/b/c", "/a/b") == "/c") { "basePath /a/b: server path /a/b/c -> route /c (${NNBasePath.route("/a/b/c", "/a/b")})" }
    check(NNBasePath.route("/a/bc", "/a/b") == null) { "basePath /a/b: server path /a/bc -> route None (${NNBasePath.route("/a/bc", "/a/b")})" }
    check(NNBasePath.route("/x", "") == "/x") { "basePath : server path /x -> route /x (${NNBasePath.route("/x", "")})" }
    check(NNBasePath.routeIfBelow("/x", "/docs") == "/x" && NNBasePath.routeIfBelow("/docs/x", "/docs") == "/x") { "x-action-redirect: below the basePath stripped, else as it is" }
    // a route never starts with `//` (security-fetch-and-links F2, the skeptic's repro: `/.//localhost:5346/x` and
    // `http://<app>//localhost:5346/x` fetched and rendered that server's page); repeated slashes collapse as Next's server
    // redirects them (iOS: ios/Tests/Routing/main.swift, the same vectors)
    check(NNBasePath.collapsed("//h/x") == "/h/x" && NNBasePath.collapsed("/\\h/x") == "/h/x" && NNBasePath.collapsed("/x") == "/x") { "collapsed: ${NNBasePath.collapsed("//h/x")}" }
    check(NNBasePath.collapsed("/a//b?u=http://x//y#h//z") == "/a/b?u=http://x//y#h//z") { "collapsed keeps the query and fragment: ${NNBasePath.collapsed("/a//b?u=http://x//y#h//z")}" }
    for ((href, want) in listOf("/.//h/x" to "/h/x", "/x/..//h/x" to "/h/x", "/.//h/x?q=//y" to "/h/x?q=//y", "/.//h/x#f" to "/h/x#f", "/.//h/x/" to "/h/x", "//h/x" to null, "/x" to "/x")) {
        check(NNBasePath.inApp(href, "/", "http://localhost:5345") == want) { "$href from / -> $want (${NNBasePath.inApp(href, "/", "http://localhost:5345")})" }
    }
    for ((url, base, want) in listOf(Triple("http://localhost:5345//localhost:5346/steal-abs", "", "/localhost:5346/steal-abs"), Triple("http://o.test/docs//h/x?q", "/docs", "/h/x?q"),
            Triple("http://o.test/x", "", "/x"))) {
        val app = Regex("^[a-z]+://[^/]+").find(url)!!.value
        val saved = NNBasePath.path
        NNBasePath.path = base
        val got = NNBasePath.inApp(url, "/", app)
        NNBasePath.path = saved
        check(got == want) { "$url (basePath $base) -> $want ($got)" }
    }
    // dot segments as Chrome / iOS resolve them (java.net.URL keeps them in a root-relative or absolute URL)
    for ((path, want) in listOf("/x/../y" to "/y", "/a/./b/" to "/a/b/", "/a/b/.." to "/a/", "/a/%2E%2e/b" to "/b", "/../x" to "/x", "/a/b//../c" to "/a/b/c", "/a/.x/..y" to "/a/.x/..y", "/x?q=/../y" to "/x?q=/../y")) {
        check(NNBasePath.withoutDotSegments(path) == want) { "dot segments: $path -> $want (${NNBasePath.withoutDotSegments(path)})" }
    }
    check(NNBasePath.inApp("http://localhost:5345/a/../b", "/", "http://localhost:5345") == "/b") { "an absolute URL's dot segments: ${NNBasePath.inApp("http://localhost:5345/a/../b", "/", "http://localhost:5345")}" }
    for (route in listOf("//localhost:5346/steal-abs", "//localhost:5346/x?_rsc", "/\\localhost:5346/x")) for (base in listOf("", "/docs")) {
        val url = java.net.URL(java.net.URL("http://localhost:5345"), NNBasePath.server(route, base))
        check(url.host == "localhost" && url.port == 5345) { "route $route (basePath $base) is fetched from the app's server: $url" }
    }

    if (failures.isEmpty()) println("routes: all checks passed") else {
        println("routes: ${failures.size} FAILURES")
        failures.forEach { println("  - $it") }
        exitProcess(1)
    }
}

// Modal routes on Android (nav/NNIntercepts.kt): the same interception cases as ios/Tests/Routing/main.swift over the
// shared route tables (ios/Tests/Routing/routing.json), and the tree a modal page shows (the page under it with the
// slot's content). Run by tests/run.sh.
import dev.nextnative.flight.Flight
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNIntercepts
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private fun check(ok: Boolean, message: () -> String) { if (!ok) failures.add(message()) }

private fun seg(depth: Int, segment: String, children: List<NNNode>, slot: String = "children") =
    NNNode.Element("nn-segment", null, mapOf("slot" to NNValue.Str(slot), "depth" to NNValue.Number(depth.toDouble()), "segment" to NNValue.Str(segment)), children)
private fun el(tag: String, vararg children: NNNode) = NNNode.Element(tag, null, emptyMap(), children.toList())
private fun payload(tree: List<NNNode>) = NNRoutePayload(NNRoutePayload.Kind.INITIAL, null, null, tree, NNRouteMetadata(), NNRouteResources(), emptyList(), true)

fun main(args: Array<String>) {
    val fixture = NNJSON.asObject(NNJSON.parse(File(args[0]).readBytes()))!!
    fun manifest(key: String) = mapOf("routing" to fixture[key])
    val app = manifest("synthetic")
    val demo = manifest("demo")
    fun dest(m: Map<String, Any?>, route: String, from: String) = NNIntercepts.intercept(m, route, from)?.let { "${it.destination} @${it.slot}@${it.depth}" }
    check(dest(app, "/photos/7", "/") == "/(.)photos/7 @modal@1") { "root (.)photos from /: ${dest(app, "/photos/7", "/")}" }
    check(dest(app, "/photos/7?x=1", "/shop/shoes") == "/(.)photos/7 @modal@1") { "from any page" }
    check(dest(app, "/photos", "/") == null) { "only the intercepted route's paths" }
    check(dest(app, "/team/ada", "/team") == "/team/(.)ada @panel@3") { "nested host: ${dest(app, "/team/ada", "/team")}" }
    check(dest(app, "/team/ada", "/") == null) { "a nested host from elsewhere" }
    check(dest(app, "/files/a/b", "/de/settings") == "/de/settings/(..)(..)files/a/b @modal@3") { "dynamic host: ${dest(app, "/files/a/b", "/de/settings")}" }
    check(dest(app, "/files/a", "/de") == null) { "not from outside the host" }
    // next-conformance-2: an interception directory outside a slot (`(site)/team/(..)files/[...path]`): only `inPlace`
    // finds it (the first matching rule decides, as the server), with the interception route's segments and the host
    val inPlace = NNIntercepts.intercept(app, "/files/a/b?q=1", "/team/ada", inPlace = true)
    check(inPlace?.let { "${it.destination} @${it.slot}@${it.depth} ${it.host} ${it.segments}" } ==
        "/team/(..)files/a/b @children@3 /team [Segment(name=(site), param=null, type=null), Segment(name=team, param=null, type=null), " +
        "Segment(name=(..)files, param=null, type=null), Segment(name=path, param=a/b, type=c)]") { "children interception: ${inPlace?.segments}" }
    check(dest(app, "/files/a/b", "/team/ada") == null) { "not a modal" }
    check(NNIntercepts.intercept(app, "/files/a/b", "/de/settings", inPlace = true) == null && NNIntercepts.intercept(app, "/files/a/b", "/", inPlace = true) == null) { "a slot's rule is not in place" }
    check(NNIntercepts.hookState(inPlace!!.segments!!) == (mapOf("path" to listOf("a", "b")) to listOf("(site)", "team", "(..)files", "a/b"))) { "hooks: ${NNIntercepts.hookState(inPlace.segments!!)}" }
    check(NNIntercepts.segments(listOf("(.)[id]", "[...rest]")) { null }.map { it.type } == listOf("di(.)", "c")) { "a param carrying the marker" }
    check(dest(demo, "/gallery/photos/2", "/gallery/about") == "/gallery/(.)photos/2 @modal@2") { "gallery photo" }
    check(dest(demo, "/gallery/photos/2", "/") == null) { "gallery photo from outside the gallery" }
    check(dest(demo, "/gallery/artists/ada", "/gallery/people") == "/gallery/people/(..)artists/ada @modal@3") { "artist from People" }
    // the modal's `Next-Url` (Next's computeChangedPath): its host layout's path, groups left out, params from the page
    fun host(m: Map<String, Any?>, route: String, from: String) = NNIntercepts.intercept(m, route, from)?.host
    check(host(demo, "/gallery/photos/2", "/gallery/people") == "/gallery") { "a photo over People: ${host(demo, "/gallery/photos/2", "/gallery/people")}" }
    check(host(demo, "/gallery/artists/ada", "/gallery/people/archive") == "/gallery/people") { "an artist from below People" }
    check(host(app, "/photos/7", "/shop/shoes") == "/") { "a root host" }
    check(host(app, "/team/ada", "/team/bob") == "/team") { "a route group in the host: ${host(app, "/team/ada", "/team/bob")}" }
    check(host(app, "/files/a", "/de/settings/x") == "/de/settings") { "a [locale] host: ${host(app, "/files/a", "/de/settings/x")}" }
    check(dest(demo, "/gallery/artists/grace", host(demo, "/gallery/photos/2", "/gallery/people")!!) == null) { "from the photo modal over People, an artist is a page" }
    // Next's group names drop non-word characters (`[user-id]` is `nxtPuserid`): the host path is still filled
    // next-conformance-11 (interception-dynamic-segment-middleware): an i18n proxy rewrites every path below `/en`; the
    // rule is written against the rewritten paths (`Next-Url` /[locale]) and Next's router sends the `Next-Url` it derives
    // from the server's tree (`/en` on `/`): `/foo/p/1` from `/` is intercepted (MAIN 342d6298: the full page)
    val localeModal = mapOf("routing" to mapOf("pages" to listOf(mapOf("page" to "/[locale]", "segments" to listOf("[locale]")),
        mapOf("page" to "/[locale]/[username]/p/[id]", "segments" to listOf("[locale]", "[username]", "p", "[id]"))),
        "intercepts" to listOf(mapOf("regex" to "^/(?<nxtPlocale>[^/]+?)/(?<nxtIusername>[^/]+?)/p/(?<nxtPid>[^/]+?)(?:/)?$",
            "nextUrl" to "/(?<nxtPlocale>[^/]+?)(?:/.*)?", "destination" to "/:nxtPlocale/(.):nxtIusername/p/:nxtPid",
            "page" to "/[locale]/(.)[username]/p/[id]", "slot" to "modal", "depth" to 2.0, "host" to "/[locale]"))))
    val localeRoutes = dev.nextnative.nav.NNRoutes.of(localeModal)
    localeRoutes.learnProxyRewrite("/", "/en")
    check(localeRoutes.proxyPath("/?x=1") == "/en" && localeRoutes.proxyPath("/en") == "/en" && localeRoutes.proxyPath("/foo/p/1") == "/en/foo/p/1") {
        "Next-Url after the proxy: ${localeRoutes.proxyPath("/")}, ${localeRoutes.proxyPath("/en")}" }
    check(dest(localeModal, "/foo/p/1", "/") == "/en/(.)foo/p/1 @modal@2") { "an i18n proxy's modal from /: ${dest(localeModal, "/foo/p/1", "/")}" }
    localeRoutes.learnNoProxyRewrite("/")
    // (interception-middleware-rewrite: the proxy answers `/` as `/en/`, a trailing slash: the same prefix)
    localeRoutes.learnProxyRewrite("/", "/en/")
    check(localeRoutes.proxyPath("/") == "/en" && dest(localeModal, "/foo/p/1", "/") == "/en/(.)foo/p/1 @modal@2") {
        "a rewrite to /en/: ${localeRoutes.proxyPath("/")}, ${dest(localeModal, "/foo/p/1", "/")}" }
    localeRoutes.learnNoProxyRewrite("/")
    localeRoutes.learnNoProxyRewrite("/zz/p/9") // (a predicted path proved wrong: the `/en` prefix learned from `/` goes too)
    check(localeRoutes.proxyPath("/x/p/2/") == "/x/p/2/") { "no prefix left: ${localeRoutes.proxyPath("/x/p/2/")}" }
    // (a trailingSlash: true app: `/about/` → `/en/about/` still teaches the prefix `/en`, MAIN's rule; the first
    // next-conformance-11 trim cut only the rewritten slash: no prefix, the modal from `/en/` lost: fix round)
    localeRoutes.learnProxyRewrite("/about/", "/en/about/")
    localeRoutes.learnProxyRewrite("/blog/", "/en/blog/") // (two paths showed it: the prefix is the proxy's)
    check(dest(localeModal, "/foo/p/1/", "/en/") != null && localeRoutes.proxyPath("/x/p/2/") == "/en/x/p/2/") {
        "a trailingSlash app's deep rewrite: ${dest(localeModal, "/foo/p/1/", "/en/")}, ${localeRoutes.proxyPath("/x/p/2/")}" }
    localeRoutes.learnNoProxyRewrite("/about/"); localeRoutes.learnNoProxyRewrite("/blog/"); localeRoutes.learnNoProxyRewrite("/x/p/2/")
    localeRoutes.learnNoProxyRewrite("/") // (the app's shared table: nothing left for the cases below)
    val dashed = mapOf("routing" to mapOf("intercepts" to listOf(mapOf("regex" to "^/files/(?<nxtPpath>.+?)(?:/)?$",
        "nextUrl" to "/u/(?<nxtPuserid>[^/]+?)(?:/.*)?", "destination" to "/u/:nxtPuserid/(..)(..)files/:nxtPpath+",
        "page" to "/u/[user-id]/(..)(..)files/[...path]", "slot" to "modal", "depth" to 3, "host" to "/u/[user-id]"))))
    check(host(dashed, "/files/a", "/u/ada/x") == "/u/ada") { "a [user-id] host: ${host(dashed, "/files/a", "/u/ada/x")}" }
    // next-conformance-2: `_` in a param (`nxtPfoo_id`) is no Java group name: renamed reversibly before compiling (the
    // rule was dropped: parallel-routes-and-interception-nested-dynamic-routes)
    val underscored = mapOf("routing" to mapOf("intercepts" to listOf(mapOf("regex" to "^/baz_id/(?<nxtPbaz_id>[^/]+?)(?:/)?$",
        "nextUrl" to "/(?<nxtPfoo_id>[^/]+?)/(?<nxtPbar_id>[^/]+?)(?:/.*)?", "destination" to "/:nxtPfoo_id/:nxtPbar_id/(...)baz_id/:nxtPbaz_id",
        "page" to "/[foo_id]/[bar_id]/(...)baz_id/[baz_id]", "slot" to "modal", "depth" to 3, "host" to "/[foo_id]/[bar_id]"))))
    check(dest(underscored, "/baz_id/1", "/1/2") == "/1/2/(...)baz_id/1 @modal@3" && host(underscored, "/baz_id/1", "/1/2") == "/1/2") { "params with `_`: ${dest(underscored, "/baz_id/1", "/1/2")}" }
    check(NNIntercepts.safeGroup("nxtPfoo_id") == "nxtPfooZUid" && NNIntercepts.safeGroup("aZ_") == "aZZZU" && NNIntercepts.safeGroup("a$") == "aZX24Z") { "safe group names" }
    // a deployment built before the slim (host directories instead of depth and the host's path) still reads; a rule of a
    // shape this runtime does not know is dropped, the others kept
    val mixed = mapOf("routing" to mapOf("intercepts" to listOf(
        mapOf("regex" to "^/x$", "nextUrl" to "/.*", "destination" to "/(.)x", "page" to "/(.)x", "slot" to "modal", "depth" to "one"),
        mapOf("regex" to "^/gallery/photos/(?<nxtPid>[^/]+?)(?:/)?$", "nextUrl" to "/gallery(?:/.*)?", "destination" to "/gallery/(.)photos/:nxtPid",
            "keys" to listOf("nxtPid"), "page" to "/gallery/(.)photos/[id]", "slot" to "modal", "host" to listOf("(site)", "gallery"),
            "segments" to listOf("(.)photos", "[id]")))))
    check(dest(mixed, "/gallery/photos/2", "/gallery") == "/gallery/(.)photos/2 @modal@3" && host(mixed, "/gallery/photos/2", "/gallery") == "/gallery") {
        "a pre-slim rule: ${dest(mixed, "/gallery/photos/2", "/gallery")} ${host(mixed, "/gallery/photos/2", "/gallery")}" }
    check(NNIntercepts.intercept(mapOf("routing" to mapOf("pages" to emptyList<Any>())), "/x", "/") == null) { "no intercepts" }
    check(NNIntercepts.isInterceptionPath("/(.)photos/1") && !NNIntercepts.isInterceptionPath("/(shop)/x")) { "interception paths" }

    // the page under (the gallery) with the interception route's slot content put in
    fun page(vararg boundaries: NNNode) = listOf(el("html", el("body", seg(1, "gallery", listOf(el("div", *boundaries))))))
    val under = payload(page(seg(2, "__PAGE__", listOf(NNNode.Text("grid"))), seg(2, "__DEFAULT__", emptyList(), "modal")))
    val modal = seg(2, "(__SLOT__)", listOf(seg(3, "(.)photos", listOf(NNNode.Text("photo 1")))), "modal")
    val intercepted = payload(page(seg(2, "__DEFAULT__", emptyList()), modal))
    check(NNIntercepts.slotNode(intercepted.tree, "modal", 2) == modal) { "the slot's boundary" }
    check(NNIntercepts.slotNode(under.tree, "modal", 1) == null) { "no slot at another depth" }
    val shown = NNIntercepts.withSlot(under, intercepted, "modal", 2)
    val expected = page(seg(2, "__PAGE__", listOf(NNNode.Text("grid"))), modal)
    check(shown?.tree == expected) { "the page under with the slot's content: ${shown?.tree}" }
    check(NNIntercepts.withSlot(under, under, "modal", 2)?.tree == under.tree) { "a default slot replaces a default slot" }
    check(NNIntercepts.withSlot(under, payload(listOf(el("html"))), "modal", 2) == null) { "no slot content: none" }
    // a slot entry (NNNavigator.pushSlot, NNScreen.shown): a host with other named slots keeps what they show (the answer
    // has their defaults: Next's retain marker), and the entry's later answer, laid over what shows, changes the slot only
    fun slots(modalSlot: NNNode, other: String) = page(seg(2, other, listOf(NNNode.Text("content")), "content"),
        seg(2, other, listOf(NNNode.Text("secondary")), "secondary"), modalSlot)
    val host = payload(slots(seg(2, "__DEFAULT__", emptyList(), "modal"), "__PAGE__"))
    val first = NNIntercepts.withSlot(host, payload(slots(modal, "__DEFAULT__")), "modal", 2)
    check(first?.tree == slots(modal, "__PAGE__")) { "a slot entry keeps the host's other slots: ${first?.tree}" }
    val modal2 = seg(2, "(__SLOT__)", listOf(seg(3, "(.)photos", listOf(NNNode.Text("photo 2")))), "modal")
    val second = first?.let { NNIntercepts.withSlot(it, payload(slots(modal2, "__DEFAULT__")), "modal", 2) }
    check(second?.tree == slots(modal2, "__PAGE__")) { "its next answer replaces the slot only: ${second?.tree}" }
    // what a modal screen needs from an answer: the slot showing the intercepting route; the server's full page of the URL
    // (it no longer intercepts it) has the slot's default or no such slot: shown as it is (NNScreen.shown, iOS NNRouter.render)
    val grouped = page(seg(2, "(__SLOT__)", listOf(seg(3, "(site)", listOf(NNNode.Suspense(emptyList(), listOf(seg(4, "(..)artists", emptyList())))))), "modal"))
    check(NNIntercepts.showsInterception(intercepted.tree, "modal", 2) && NNIntercepts.showsInterception(grouped, "modal", 2)) {
        "a modal route's answer shows its intercepting route (also below a route group and a Suspense)" }
    check(!NNIntercepts.showsInterception(under.tree, "modal", 2) && !NNIntercepts.showsInterception(intercepted.tree, "modal", 3)
        && !NNIntercepts.showsInterception(page(seg(2, "(__SLOT__)", emptyList(), "modal")), "modal", 2)) {
        "the URL's full page (the slot's default, no such slot) and an empty slot do not" }

    // a document element's nn-segment props (dom/NNSheets: a parallel slot showing one is a route sheet)
    fun props(vararg kv: Pair<String, String>) = kv.associate { (k, v) -> k to dev.nextnative.model.NNValue.Str(v) }
    check(NNIntercepts.isInterceptionSegment(props("segment" to "(.)photos")) && NNIntercepts.isInterceptionSegment(props("segment" to "(..)(..)files"))
        && NNIntercepts.isInterceptionSegment(props("segment" to "(...)about")) && NNIntercepts.isInterceptionSegment(props("segment" to "[id]", "type" to "di(.)"))) {
        "intercepting segments by name and by dynamic type" }
    check(!NNIntercepts.isInterceptionSegment(props("segment" to "__DEFAULT__")) && !NNIntercepts.isInterceptionSegment(props("segment" to "(site)"))
        && !NNIntercepts.isInterceptionSegment(props("segment" to "[...catchAll]", "type" to "c")) && !NNIntercepts.isInterceptionSegment(props())) {
        "a default, a route group, a catch-all and no segment are not" }

    // parallel slots that navigate on their own (corpus-gaps-2; the cases of ios/Tests/Routing/main.swift's
    // NNSegments.keepingDefaults checks): the defaults keep what the slots showed under the same host
    val slots = dev.nextnative.nav.NNRoutes.of(app)
    check(slots.slotHosts == setOf("dash") && dev.nextnative.nav.NNRoutes.of(demo).slotHosts == null) { "slot hosts: ${slots.slotHosts}" }
    check(slots.match("/dash/members")?.page?.let { "${it.page} ${it.segments} ${it.slot}" } == "/dash/members [dash] team") { "a slot page is a route" }
    fun h2(s: String) = el("h2", NNNode.Text(s))
    fun dash(nodes: List<NNNode>, param: String? = null) = NNNode.Element("nn-segment", null,
        mapOf("slot" to NNValue.Str("children"), "depth" to NNValue.Number(1.0), "segment" to NNValue.Str(if (param == null) "dash" else "id")) +
            (if (param == null) emptyMap() else mapOf("param" to NNValue.Str(param), "type" to NNValue.Str("d"))), nodes)
    val overview = seg(2, "__PAGE__", listOf(h2("Overview")))
    val teamList = seg(2, "(__SLOT__)", listOf(seg(3, "__PAGE__", listOf(h2("Team list")))), slot = "team")
    val stats = seg(2, "(__SLOT__)", listOf(seg(3, "__PAGE__", listOf(h2("Stats")))), slot = "stats")
    val members = seg(2, "(__SLOT__)", listOf(seg(3, "members", listOf(seg(4, "__PAGE__", listOf(h2("Team members")))))), slot = "team")
    val defChildren = seg(2, "__DEFAULT__", listOf(h2("Default children")))
    val defStats = seg(2, "__DEFAULT__", listOf(h2("Default stats")), slot = "stats")
    fun html(vararg n: NNNode): List<NNNode> = listOf(el("html", el("body", *n)))
    val oldDash = html(dash(listOf(overview, teamList, stats)))
    fun keep(new: List<NNNode>, old: List<NNNode>) = NNIntercepts.keepingDefaults(new, old)
    check(keep(html(dash(listOf(defChildren, members, defStats))), oldDash) == html(dash(listOf(overview, members, stats)))) { "the defaults keep children and @stats" }
    check(keep(listOf(dash(listOf(defChildren, members, defStats))), oldDash) == listOf(dash(listOf(overview, members, stats)))) { "a response at the host" }
    check(keep(listOf(NNNode.Text("\n"), defChildren), oldDash) == listOf(NNNode.Text("\n"), overview)) { "a response below the host" }
    val visitors = seg(2, "(__SLOT__)", listOf(seg(3, "visitors", listOf(seg(4, "__PAGE__", listOf(h2("Visitors")))))), slot = "stats")
    check(keep(html(dash(listOf(defChildren, seg(2, "__DEFAULT__", listOf(h2("Default team")), slot = "team"), visitors))), html(dash(listOf(overview, members, stats)))) ==
        html(dash(listOf(overview, members, visitors)))) { "members, then visitors: members stays" }
    val otherHost = html(dash(listOf(defChildren, members, defStats), param = "b"))
    check(keep(otherHost, html(dash(listOf(overview, teamList, stats), param = "a"))) == otherHost) { "another param of the host: the defaults show" }
    val allDefaults = html(dash(listOf(defChildren, teamList, defStats)))
    check(keep(allDefaults, html(dash(listOf(defChildren, teamList, defStats)))) === allDefaults) { "a default where a default showed stays (the same list)" }
    check(keep(oldDash, allDefaults) === oldDash) { "pages replace what slots showed" }
    // a 'use client' root layout's slots are its props (FlightTreeBuilder clientSegment; next-conformance-4): /login then
    // /reset keeps @nav's login page, @auth shows reset; useSelectedLayoutSegments(slot) reads them there
    val layoutRef = NNClientRef("9", "[project]/app/layout.tsx", "default", null)
    fun clientRoot(nav: NNNode, auth: NNNode) = listOf<NNNode>(NNNode.Client(layoutRef, null,
        mapOf("\$nnDepth" to NNValue.Number(0.0), "auth" to NNValue.Nodes(listOf(auth)), "nav" to NNValue.Nodes(listOf(nav))), listOf(seg(1, "__DEFAULT__", listOf(h2("Default"))))))
    val navLogin = seg(1, "(__SLOT__)", listOf(seg(2, "login", listOf(seg(3, "__PAGE__", listOf(h2("Nav login")))))), slot = "nav")
    val authLogin = seg(1, "(__SLOT__)", listOf(seg(2, "login", listOf(seg(3, "__PAGE__", listOf(h2("Auth login")))))), slot = "auth")
    val authReset = seg(1, "(__SLOT__)", listOf(seg(2, "reset", listOf(seg(3, "__PAGE__", listOf(h2("Auth reset")))))), slot = "auth")
    val navDefault = seg(1, "__DEFAULT__", listOf(h2("Nav default")), slot = "nav")
    val keptNav = keep(clientRoot(navDefault, authReset), clientRoot(navLogin, authLogin))
    check(keptNav == clientRoot(navLogin, authReset)) { "a client layout's slot props: the default keeps what @nav showed: $keptNav" }
    check(NNIntercepts.slotSegments(keptNav, 0, "nav") == listOf("(__SLOT__)", "login") && NNIntercepts.slotSegments(keptNav, 0, "auth") == listOf("(__SLOT__)", "reset")) {
        "useSelectedLayoutSegments(slot) of a client layout's slot props: ${NNIntercepts.slotSegments(keptNav, 0, "nav")}"
    }

    // modal-refresh: next/navigation's useSelectedLayoutSegments(slot) from a screen's tree (iOS NNScreenController.
    // slotSegments, as Next 16.4.3 returns them in Chrome): photo 3's modal from the root layout, the slot's default,
    // /dash's @team at /dash/settings; a slot inside another segment is not the root layout's
    val photo = NNNode.Element("nn-segment", null, mapOf("slot" to NNValue.Str("children"), "depth" to NNValue.Number(3.0), "segment" to NNValue.Str("id"),
        "param" to NNValue.Str("3"), "type" to NNValue.Str("d")), listOf(seg(4, "__PAGE__", emptyList())))
    val gallery = html(seg(1, "__PAGE__", emptyList()), seg(1, "(__SLOT__)", listOf(seg(2, "(.)photos", listOf(photo))), "modal"))
    val team = seg(2, "(__SLOT__)", listOf(seg(3, "settings", listOf(seg(4, "__PAGE__", emptyList())))), "team")
    val dashTree = html(seg(1, "dash", listOf(el("div", seg(2, "settings", listOf(seg(3, "__PAGE__", emptyList()))), team))), seg(1, "__DEFAULT__", emptyList(), "modal"))
    val got = listOf(NNIntercepts.slotSegments(gallery, 0, "modal"), NNIntercepts.slotSegments(dashTree, 0, "modal"), NNIntercepts.slotSegments(dashTree, 1, "team"),
        NNIntercepts.slotSegments(dashTree, 0, "team"), NNIntercepts.slotSegments(gallery, 1, "modal"))
    check(got == listOf(listOf("(__SLOT__)", "(.)photos", "3"), listOf("__DEFAULT__"), listOf("(__SLOT__)", "settings"), emptyList(), emptyList())) {
        "slot segments as Next's getSelectedLayoutSegmentPath (modal, default, @team, none at the root, none below): $got" }

    // next-parallel-slots (iOS: ios/Tests/Routing/main.swift): a slot's notFound() at `/` (Next's parallel-routes-not-found):
    // no LayoutRouter catches it, the HTTPAccessFallbackBoundary Next puts around a root layout with `children` and
    // another slot does: the root layout around the root not-found replaces the page
    val slotNotFound = Flight.parse(File(File(args[0]).parentFile, "slot-not-found.rsc").readBytes(), null).tree
    fun texts(nodes: List<NNNode>): String = nodes.joinToString("") { n ->
        when (n) { is NNNode.Text -> n.value; is NNNode.Element -> texts(n.children); is NNNode.Client -> texts(n.children); is NNNode.Suspense -> texts(n.children); else -> "" }
    }
    val notFoundText = texts(slotNotFound)
    check(notFoundText.contains("This page could not be found.") && !notFoundText.contains("@children rendered")) { "a slot's notFound() renders the root not-found in place of the page: $notFoundText" }
    // useParams() reports what every parallel slot shows (Next's getSelectedParams): `/vercel/sub/folder` with
    // `[teamID]/@slot/[...catchAll]`; the `children` chain's params are the route table's
    fun dyn(depth: Int, name: String, param: String, type: String, slot: String = "children", children: List<NNNode> = emptyList()) =
        NNNode.Element("nn-segment", null, mapOf("slot" to NNValue.Str(slot), "depth" to NNValue.Number(depth.toDouble()), "segment" to NNValue.Str(name),
            "param" to NNValue.Str(param), "type" to NNValue.Str(type)), children)
    val teamTree = html(dyn(1, "teamID", "vercel", "d", children = listOf(
        el("div", dyn(2, "catchAll", "sub/folder", "c", "slot", listOf(seg(3, "__PAGE__", emptyList())))),
        seg(2, "sub", listOf(seg(3, "folder", listOf(seg(4, "__PAGE__", emptyList()))))),
        dyn(2, "rest", "", "oc", "other"),
        seg(2, "x", listOf(NNNode.Suspense(emptyList(), listOf(dyn(3, "id", "7", "d")))), "modal"))))
    val slotParams = NNIntercepts.slotParams(teamTree)
    check(slotParams == mapOf("catchAll" to listOf("sub", "folder"), "id" to "7")) {
        "slot params: a catch-all split, a param below a slot's static segment, an empty optional catch-all skipped, not the children chain's: $slotParams" }

    // a slot entry's sheet taken down (NNNavigator.routeSheetDismissed / slotRunStart): back past the run of entries
    // showing that slot's modal, pushState / fragment entries in and above it counted (android-interception-slot-swap fix)
    val photoI = NNIntercepts.Interception("/(.)photos/1", "/(.)photos/[id]", "modal", 1, "/")
    val panelI = NNIntercepts.Interception("/team/(.)ada", "/team/(.)[id]", "panel", 3, "/team")
    fun runStart(index: Int, segments: Set<Int>, slots: Map<Int, NNIntercepts.Interception>) = NNIntercepts.slotRunStart(index, segments) { slots[it] }
    check(runStart(1, setOf(1), mapOf(1 to photoI)) == 0) { "a slot entry: the page's entry below" }
    check(runStart(2, setOf(1), mapOf(1 to photoI)) == 0) { "a pushState entry above a slot entry: the page's entry below the run (was null: the page kept)" }
    check(runStart(3, setOf(1, 3), mapOf(1 to photoI, 3 to photoI)) == 0) { "the next photo after a pushState entry: one run" }
    check(runStart(2, setOf(2), mapOf(2 to photoI)) == 1) { "a pushState entry below the slot entry: back to it, not past it" }
    check(runStart(3, setOf(1, 3), mapOf(1 to panelI, 3 to photoI)) == 2) { "another slot's run below: back to the pushState entry above it" }
    check(runStart(2, setOf(1), mapOf(2 to photoI)) == null) { "a slot entry no entry shows (a segment entry under the pushState entry): none" }
    check(runStart(0, emptySet(), emptyMap()) == null) { "the page's own entry: none" }
    check(NNIntercepts.contentEntry(4, setOf(1, 3)) == 3 && NNIntercepts.contentEntry(2, setOf(1, 3)) == 1 && NNIntercepts.contentEntry(5, emptySet()) == 0) { "content entries" }

    if (failures.isEmpty()) println("intercepts: all checks passed") else {
        println("intercepts: ${failures.size} FAILURES")
        failures.forEach { println("  - $it") }
        exitProcess(1)
    }
}

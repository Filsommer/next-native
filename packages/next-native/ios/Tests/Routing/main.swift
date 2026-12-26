// NNRouteTable on macOS: the demo's route table (release) and test-fixtures/routing's (dev), from routing.json
// (src/compiler/test/routing.test.ts keeps it current). Expected values are what Next 16.4 reports on the web
// (headless Chrome).

import Foundation

var failures: [String] = []
func check(_ ok: Bool, _ message: @autoclosure () -> String) { if !ok { failures.append(message()) } }

do {
    var wait = NNDevWait()
    let path = "/messages/1"
    let messages = "/messages/[id]", posts = "/posts/[id]"
    func choice(_ pending: String?, page: String = messages, button: Bool = true, compiling: String? = nil, first: String? = nil, cache: Bool = false) -> NNDevWait.Indicator {
        wait.indicator(button: button, compiling: compiling, first: first, pending: pending, page: page, staticShell: cache)
    }
    check(choice(path, first: "/messages/1?x") == .pill("/messages/1"), "first visit")
    check(choice(path) == .spinner, "unknown render")
    wait.observe(path, page: messages, isStatic: true)
    wait.observe(path, page: messages, isStatic: nil)
    check(choice(path) == .ring, "repeat visit waiting for rows")
    check(choice("/messages/2") == .ring, "new ID after a static sibling")
    check(choice("/posts/1", page: posts) == .spinner, "another pattern has no answers")
    wait.observe("/posts/1", page: posts, isStatic: false)
    check(choice("/posts/2", page: posts) == .spinner, "new ID after a per-request sibling")
    check(choice("/messages/2") == .ring, "per-request result stays in its own pattern")
    wait.observe("/messages/2", page: messages, isStatic: false)
    check(choice("/messages/2") == .spinner, "own answer corrects a static guess")
    check(choice(path + "?tab=1") == .ring, "known static ID after a per-request sibling")
    wait.observe(path, page: messages, isStatic: true)
    check(choice("/messages/2") == .spinner, "known per-request ID after a static sibling")
    check(choice("/messages/3") == .spinner, "new ID with mixed siblings")
    wait.observe("/messages/3", page: messages, isStatic: true)
    check(choice("/messages/3") == .ring, "own answer corrects a per-request guess")
    check(choice(path, compiling: "/messages/2") == .pill("/messages/2"), "compile takes priority")
    check(choice(path, button: false) == .spinner, "hidden button")
    check(choice(path, button: false, first: "/messages/1") == .spinner, "hidden pill")
    check(choice(nil) == .spinner, "no pending navigation")
    check(choice("/other", page: "/other", cache: true) == .ring, "static shell")
    wait.observe(path, page: messages, isStatic: false)
    check(choice(path) == .spinner, "per request")
    wait = NNDevWait()
    check(choice("/messages/3") == .spinner, "code changes clear the path")
    wait.observe(path, page: messages, isStatic: true)
    check(choice("/messages/2") == .ring, "code changes clear per-request history")
    let base = NNBasePath.app
    defer { NNBasePath.app = base }
    NNBasePath.app = ("/docs", true)
    let answers = ["/docs/messages/1/": true, "/docs/messages/2/": false]
    wait.observe(answers) { _ in messages }
    wait.observe(answers) { _ in fatalError("unchanged answers should not need route matching") }
    wait.observe([path: true]) { _ in messages }
    check(choice("/messages/2?x") == .spinner && choice("/messages/3") == .spinner, "omitted per-request sibling")
    wait.observe(["/docs/messages/2/": true]) { _ in messages }
    check(choice("/messages/2") == .ring && choice("/messages/3") == .spinner, "changed exact answer keeps mixed history")
}

let fixture = URL(fileURLWithPath: CommandLine.arguments[1])
let tabFixture = URL(fileURLWithPath: CommandLine.arguments.count > 2 ? CommandLine.arguments[2]
    : fixture.deletingLastPathComponent().appendingPathComponent("tab-match.json").path)
let json = try! JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as! [String: Any]
func table(_ key: String) -> NNRouteTable {
    NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: JSONSerialization.data(withJSONObject: json[key]!)))
}

typealias P = NNRouteTable.Param

/// `route` matches `page` with these params and segments (and, after a rewrite, `path`).
func expect(_ t: NNRouteTable, _ route: String, _ page: String?, _ params: [String: P] = [:], _ segments: [String] = [], path: String? = nil) {
    let m = t.match(route)
    check(m?.page.page == page, "\(route): page \(m?.page.page ?? "nil"), expected \(page ?? "nil")")
    guard let m, page != nil else { return }
    check(m.params == params, "\(route): params \(m.params), expected \(params)")
    check(m.segments == segments, "\(route): segments \(m.segments), expected \(segments)")
    if let path { check(m.path == path, "\(route): matched path \(m.path), expected \(path)") }
}

let demo = table("demo")
expect(demo, "/", "/")
expect(demo, "/blog", "/blog", [:], ["blog"])
expect(demo, "/blog/routing", "/blog/[slug]", ["slug": .one("routing")], ["blog", "routing"])
expect(demo, "/blog/error-demo", "/blog/error-demo", [:], ["blog", "error-demo"])
expect(demo, "/blog/routing?x=1", "/blog/[slug]", ["slug": .one("routing")], ["blog", "routing"])
expect(demo, "/docs", "/docs/[[...path]]", [:], ["docs"])
expect(demo, "/docs/routing/a%20b%C3%A9?tab=x&tab=y", "/docs/[[...path]]", ["path": .many(["routing", "a%20b%C3%A9"])], ["docs", "routing/a%20b%C3%A9"])
expect(demo, "/pricing", "/pricing", [:], ["(marketing)", "pricing"])
expect(demo, "/pricing/enterprise", "/pricing/[plan]", ["plan": .one("enterprise")], ["(marketing)", "pricing", "enterprise"])
// Cache Components forbids `dynamicParams` (the demo's plan page calls notFound()): the table decodes it for other apps.
check(demo.match("/pricing/pro")?.page.dynamicParams == nil, "/pricing/[plan] has no dynamicParams under Cache Components")
let closed = try! JSONDecoder().decode(NNRouting.self, from: Data(#"{"pages":[{"page":"/p/[id]","segments":["p","[id]"],"dynamicParams":false}],"redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]}}"#.utf8))
check(NNRouteTable(closed).match("/p/1")?.page.dynamicParams == false, "dynamicParams = false decodes")
// the demo's guestbook calls revalidatePath: the server can render any of its pages anew, so a complete embedded copy is
// refetched after it shows even when its deployment answers (nda-baked-revalidation)
check(demo.match("/")?.page.revalidate == true && demo.match("/blog/islands")?.page.revalidate == true, "revalidate decodes (the demo calls revalidatePath)")
check(NNRouteTable(closed).match("/p/1")?.page.revalidate == nil, "no revalidate: the deployment that built the copy answering is enough")
check(demo.match("/blog/streaming")?.page.loadingState.map { "\($0.from) \($0.depth)" } == "/blog/first-steps 2", "loading state of /blog/[slug]")
expect(demo, "/handbook/routing", "/docs/[[...path]]", ["path": .many(["routing"])], ["docs", "routing"], path: "/docs/routing")
expect(demo, "/handbook", "/docs/[[...path]]", [:], ["docs"], path: "/docs")
expect(demo, "/nope", nil)
expect(demo, "/blog/a/b", nil)
check(demo.redirect("/posts/islands?x=1").map { "\($0.location) \($0.status)" } == "/blog/islands?x=1 308", "next.config redirect keeps the query")
check(demo.redirect("/posts") == nil && demo.redirect("/blog/posts/x") == nil, "redirect sources match whole paths")

let app = table("synthetic")
expect(app, "/shop", "/shop", [:], ["shop"])
expect(app, "/shop/shoes", "/shop/[category]", ["category": .one("shoes")], ["shop", "shoes"])
expect(app, "/shop/shoes/new", "/shop/[category]/new", ["category": .one("shoes")], ["shop", "shoes", "new"])
expect(app, "/shop/shoes/boots", "/shop/[category]/[item]", ["category": .one("shoes"), "item": .one("boots")], ["shop", "shoes", "boots"])
expect(app, "/de/settings", "/[locale]/settings", ["locale": .one("de")], ["de", "settings"])
expect(app, "/photos/7", "/photos/[id]", ["id": .one("7")], ["photos", "7"])
expect(app, "/files/a/b/c", "/files/[...path]", ["path": .many(["a", "b", "c"])], ["files", "a/b/c"])
expect(app, "/files", nil)
expect(app, "/help", "/help/[[...topic]]", [:], ["help"])
expect(app, "/help/a/b", "/help/[[...topic]]", ["topic": .many(["a", "b"])], ["help", "a/b"])
expect(app, "/careers", "/careers", [:], ["(site)", "(nested)", "careers"])
expect(app, "/team", "/team", [:], ["(site)", "team"])
expect(app, "/de/profile", nil)

// MARK: - Route segments (NNSegments.swift, SPEC §10.4): which segment a navigation swaps, and the request's state tree

func path(_ t: NNRouteTable, _ route: String) -> NNSegmentPath { NNSegmentPath(route: route, table: t) ?? .notFound }
let post = path(demo, "/blog/routing")
check(post.segments == [NNSegment(name: "blog"), NNSegment(name: "slug", param: "routing", type: "d"), NNSegment(name: "__PAGE__")],
      "segments of /blog/routing: \(post.segments)")
check(path(demo, "/docs/routing/a").segments[1] == NNSegment(name: "path", param: "routing/a", type: "oc"), "optional catch-all joined")
check(path(demo, "/docs").segments[1] == NNSegment(name: "path", param: "", type: "oc"), "empty optional catch-all")
check(path(demo, "/pricing").segments.map(\.name) == ["(marketing)", "pricing", "__PAGE__"], "route groups are segments")
check(path(demo, "/nope") == .notFound, "a route without a page is the not-found page")
// the first segment the routes do not share; the page with other search params; nothing for the same route
check(path(demo, "/blog/islands").divergence(from: post) == 2, "post → post swaps the [slug] segment")
check(path(demo, "/blog").divergence(from: post) == 2, "post → blog index swaps below blog")
check(path(demo, "/about").divergence(from: post) == 1, "post → /about swaps the root layout's child")
check(path(demo, "/pricing").divergence(from: path(demo, "/pricing/pro")) == 3, "pricing plan → pricing swaps below pricing")
check(path(demo, "/blog/routing?x=1").divergence(from: post) == 3, "search params: the page")
check(path(demo, "/blog/routing").divergence(from: post) == nil, "same route: nothing")
check(path(app, "/shop/shoes/boots").divergence(from: path(app, "/shop/shoes/new")) == 3, "static before dynamic sibling")
check(NNSegmentPath.notFound.divergence(from: post) == 1, "404 swaps the root layout's child")
// Next's FlightRouterState with the refetch marker (prepareFlightRouterStateForRequest's encoding)
func decoded(_ s: String) -> String { s.removingPercentEncoding ?? s }
check(decoded(post.routerStateTree(refetchAt: 2)) == #"["",{"children":["blog",{"children":[["slug","routing","d",null],{"children":["__PAGE__",{}]},null,"refetch"]}]}]"#,
      "state tree refetching [slug]: \(decoded(post.routerStateTree(refetchAt: 2)))")
check(decoded(path(demo, "/docs/routing/a").routerStateTree(refetchAt: 3)).hasSuffix(#"["__PAGE__",{},null,"refetch"]}]}]}]"#), "state tree refetching the page")
check(post.routerStateTree(refetchAt: 1).hasPrefix("%5B%22%22%2C%7B%22children%22"), "state tree is encodeURIComponent'ed")
// boundaries in a payload tree: the one at a depth on the children chain, through markup, islands and Suspense
func marker(_ depth: Int, _ segment: String, _ children: [NNNode], slot: String = "children") -> NNNode {
    .element(tag: "nn-segment", key: nil, props: ["slot": .string(slot), "depth": .number(Double(depth)), "segment": .string(segment)], children: children)
}
let ref = NNClientRef(id: "1", modulePath: "[project]/app/providers.tsx", exportName: "default", builtin: nil)
let page = marker(2, "__PAGE__", [.text("post")])
let tree: [NNNode] = [.element(tag: "html", key: nil, props: [:], children: [.element(tag: "body", key: nil, props: [:], children: [
    .client(ref, key: nil, props: [:], children: [marker(1, "blog", [marker(2, "modal", [.text("x")], slot: "modal"),
                                                                    .suspense(fallback: [], children: [page])])]),
])])]
check(NNSegments.marker(in: tree, depth: 2) == page, "boundary at depth 2 below an island and a Suspense, not the parallel slot")
check(NNSegments.path(of: tree) == [NNSegment(name: "blog"), NNSegment(name: "__PAGE__")], "segments of a payload tree")
check(NNSegments.marker(in: tree, depth: 3) == nil, "no boundary deeper than the page")
check(NNSegments.pendingCount([marker(1, "x", [.pending(chunk: "a"), .suspense(fallback: [.pending(chunk: "b")], children: [])])]) == 2, "pending rows")
// a stream snapshot over a static shell that is one hole (ppr-partial-hydration's root <Suspense> without a fallback)
// filling it with content whose own slow boundary waits: one hole for one, more shown (skew-lab-decisions fix; before:
// fewer holes only, shown once complete); one that loses the shell's content does not show. Android FlightTests' twin.
do {
    func el(_ tag: String, _ c: NNNode...) -> NNNode { .element(tag: tag, key: nil, props: [:], children: c) }
    let emptyShell: [NNNode] = [.suspense(fallback: [], children: [.pending(chunk: "1")])]
    let filled: [NNNode] = [.suspense(fallback: [], children: [el("html", el("body", el("main", el("h1", .text("shell")),
        .suspense(fallback: [el("div", .text("Loading..."))], children: [.pending(chunk: "2")]))))])]
    check(NNSegments.fillsMore(filled, than: emptyShell), "snapshot: fills a one-hole shell with a waiting boundary of its own")
    let shell: [NNNode] = [el("main", el("h1", .text("cached")), .suspense(fallback: [.text("…")], children: [.pending(chunk: "1")]))]
    let lost: [NNNode] = [.suspense(fallback: [], children: [.pending(chunk: "1")]), .suspense(fallback: [], children: [.pending(chunk: "2")])]
    check(!NNSegments.fillsMore(lost, than: shell), "snapshot: not over a shell whose content it lacks")
}
// a `$@` promise a client component gets whose row has not come is a hole (a cacheComponents shell's cookies() promise:
// Next's segment-cache/prefetch-partial-rsc), a settled one is not; nested in plain values too
let pendingPromise: NNValue = .object(["status": .string("pending"), "$nnPromise": .string("b")])
let settledPromise: NNValue = .object(["status": .string("fulfilled"), "value": .object(["name": .string("Guest")]), "$nnPromise": .string("7")])
check(NNSegments.pendingCount([marker(1, "learn", [.client(ref, key: nil, props: ["userPromise": pendingPromise], children: [])])]) == 1
      && NNSegments.pendingCount([.client(ref, key: nil, props: ["data": .array([.object(["p": pendingPromise])])], children: [])]) == 1
      && NNSegments.pendingCount([.client(ref, key: nil, props: ["userPromise": settledPromise], children: [])]) == 0,
      "a pending promise prop is a hole, a settled one is not")
// segment-only payloads (navigation responses) fill their own segment and the ones below it only
func payload(_ tree: [NNNode]) -> NNRoutePayload {
    NNRoutePayload(kind: .unknown, buildId: nil, canonicalUrl: nil, tree: tree, metadata: NNRouteMetadata(), resources: NNRouteResources(),
                   clientModules: [], isComplete: true)
}
let response = payload([.text("\n"), marker(2, "__PAGE__", [.text("post")])])
check(NNSegments.topDepth(response.tree) == 2, "a navigation response starts at its segment's depth")
check(NNSegments.topDepth(tree) == nil, "a whole route's payload has no top depth")
check(NNSegments.content(response, depth: 2) == [page], "a response fills its own segment")
check(NNSegments.content(response, depth: 1) == nil, "a response cannot fill the segment above it")
check(NNSegments.content(response, depth: 0) == nil, "a response cannot fill the whole tree")
check(NNSegments.content(payload(tree), depth: 2) == [page], "a whole route fills any of its segments")
check(NNSegments.content(payload(tree), depth: 0) == tree, "a whole route fills the whole tree")
let other = [NNNode.element(tag: "html", key: nil, props: [:], children: [])]
check(NNSegments.content(payload(other), depth: 3) == other, "a whole route without that boundary: its whole tree")
// the root layout below a segment (no app/layout: app/[locale]/layout.tsx renders <html>): a whole route, not a response
let localeRoot: [NNNode] = [marker(1, "locale", [.client(ref, key: nil, props: [:], children: [
    .element(tag: "html", key: nil, props: [:], children: [.element(tag: "body", key: nil, props: [:], children: [marker(2, "__PAGE__", [.text("home")])])]),
])])]
check(NNSegments.topDepth(localeRoot) == nil, "a payload starting with the root layout's <html> below a segment is a whole route")
check(NNSegments.content(payload(localeRoot), depth: 0) == localeRoot, "it fills the whole tree")
check(NNSegments.topDepth([marker(1, "locale", [.element(tag: "div", key: nil, props: [:], children: [])])]) == 1,
      "a depth-1 response without <html> stays a response")

// a Next 16.3 navigation response: the FlightDataPath's [segment, parallelRouteKey] pairs say where it goes
// (as next dev answers a refetch of (auth) below [locale]: `"f":[["children",["locale","en-GB","d",…],"children","(auth)",…`)
let nav163 = #"0:{"b":"b1","f":[["children",["locale","en","d"],"children","(auth)",["(auth)",{"children":["__PAGE__",{}]}],[["$","main",null,{"children":"v"}],{},null,false],null,false]]}"# + "\n"
let navTree = try! Flight.parse(Data(nav163.utf8), moduleMap: nil).tree
check(NNSegments.topDepth(navTree) == 2, "16.3 navigation response for the segment below [locale]: depth 2, got \(String(describing: NNSegments.topDepth(navTree)))")
if case .element(_, _, let props, _)? = navTree.first { check(props["segment"]?.string == "(auth)", "its boundary names the segment") }
let navRoot163 = #"0:{"b":"b1","f":[["children","about",["about",{"children":["__PAGE__",{}]}],[["$","p",null,{"children":"a"}],{},null,false],null,false]]}"# + "\n"
check(NNSegments.topDepth(try! Flight.parse(Data(navRoot163.utf8), moduleMap: nil).tree) == 1, "a 16.3 refetch of the root layout's child: depth 1")
let full163 = #"0:{"b":"b1","f":[["",["",{}],[["$","html",null,{"children":"x"}],{},null,false],null,false]]}"# + "\n"
check(NNSegments.topDepth(try! Flight.parse(Data(full163.utf8), moduleMap: nil).tree) == nil, "a 16.3 root render stays a whole route")

// notFound() below every layout a navigation response holds (Rallly's /calendar from /: the response starts below
// [locale], whose layout has the not-found.tsx): the error stays uncaught in the response, and NNRouter loads the whole
// route instead, whose layouts carry their fallbacks; a whole route renders the fallback (Flight captures: blog-missing)
let nav404 = #"0:{"b":"b1","f":[["children",["locale","en","d"],"children","(space)",["(space)",{"children":["__PAGE__",{}]}],[["$","main",null,{"children":"$L1"}],{},null,false],null,false]]}"# + "\n"
    + #"1:E{"digest":"NEXT_HTTP_ERROR_FALLBACK;404","message":"NEXT_HTTP_ERROR_FALLBACK;404"}"# + "\n"
let nav404Digest = FlightTreeBuilder.routerErrorDigest(in: try! Flight.parse(Data(nav404.utf8), moduleMap: nil).tree)
check(nav404Digest == "NEXT_HTTP_ERROR_FALLBACK;404", "a navigation response's uncaught notFound(): \(nav404Digest ?? "none")")
check(FlightTreeBuilder.routerErrorDigest(in: navTree) == nil, "a navigation response without one: none")

// the app's proxy (middleware) rewrites, learned from the server (x-nextjs-rewritten-path): an i18n prefix
let i18n = NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
{"pages":[{"page":"/[locale]","segments":["[locale]","(space)"]},{"page":"/[locale]/polls","segments":["[locale]","(space)","polls"]},
 {"page":"/[locale]/invite/[urlId]","segments":["[locale]","invite","[urlId]"]},{"page":"/[locale]/[...notFound]","segments":["[locale]","[...notFound]"]}],
 "redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]}}
"""#.utf8)))
expect(i18n, "/polls", "/[locale]", ["locale": .one("polls")], ["polls", "(space)"]) // before the server said anything
i18n.learnProxyRewrite(path: "/", to: "/en")
expect(i18n, "/", "/[locale]", ["locale": .one("en")], ["en", "(space)"], path: "/en")
expect(i18n, "/polls", "/[locale]/polls", ["locale": .one("en")], ["en", "(space)", "polls"], path: "/en/polls")
expect(i18n, "/invite/abc?x=1", "/[locale]/invite/[urlId]", ["locale": .one("en"), "urlId": .one("abc")], ["en", "invite", "abc"])
expect(i18n, "/en/polls", "/[locale]/polls", ["locale": .one("en")], ["en", "(space)", "polls"], path: "/en/polls") // already rewritten
check(path(i18n, "/polls").divergence(from: path(i18n, "/")) == 3, "/ → /polls swaps below (space), keeping the [locale] root layout")
i18n.learnProxyRewrite(path: "/x", to: "/en/special") // a rewrite that is no prefix: that path only
expect(i18n, "/x", "/[locale]/[...notFound]", ["locale": .one("en"), "notFound": .many(["special"])], ["en", "special"], path: "/en/special")
expect(i18n, "/polls", "/[locale]/polls", ["locale": .one("en")], ["en", "(space)", "polls"]) // the prefix stays
// a bundle reloaded (dev) or updated keeps what the server said: tables of the same app share their proxy rewrites
let routing18n = i18n.routing
let shared = NNProxyRewrites()
NNRouteTable(routing18n, proxy: shared).learnProxyRewrite(path: "/", to: "/en-GB")
expect(NNRouteTable(routing18n, proxy: shared), "/polls", "/[locale]/polls", ["locale": .one("en-GB")], ["en-GB", "(space)", "polls"], path: "/en-GB/polls")
expect(NNRouteTable(routing18n), "/polls", "/[locale]", ["locale": .one("polls")], ["polls", "(space)"]) // another app's table

// a rewrite of `/` alone predicts nothing (an auth or marketing landing `/` → `/home`): with a root catch-all, a
// learned prefix would match every path (`/about` as `/[...slug]` with slug [home, about])
func routes(_ pages: [(String, [String])]) -> NNRouteTable {
    NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: JSONSerialization.data(withJSONObject:
        ["pages": pages.map { ["page": $0.0, "segments": $0.1] }, "redirects": [], "rewrites": ["beforeFiles": [], "afterFiles": [], "fallback": []]])))
}
let landing = routes([("/", []), ("/about", ["about"]), ("/settings", ["settings"]), ("/home", ["home"]), ("/dashboard/me", ["dashboard", "me"]),
                      ("/[...slug]", ["[...slug]"])])
landing.learnProxyRewrite(path: "/", to: "/home")
expect(landing, "/", "/home", [:], ["home"], path: "/home") // that path is learned
expect(landing, "/about", "/about", [:], ["about"], path: "/about")
expect(landing, "/settings", "/settings", [:], ["settings"])
expect(landing, "/blog/x", "/[...slug]", ["slug": .many(["blog", "x"])], ["blog/x"])
landing.learnProxyRewrite(path: "/", to: "/dashboard/me")
expect(landing, "/about", "/about", [:], ["about"])
// racketshop-followups (2): next-intl's `as-needed` prefix (`/` → `/de`) beside `[locale]/[page]`: `/en` is a locale
// switch or a page `en` of `/de`; only the server knows, and the router waits for it (awaitsServer: no segments) instead of
// keeping /de's [locale] layout as `/de/en` (MAIN). A prediction through more literal segments (`/schlaeger`) is the
// proxy's; a direct match through more (`/intern`, outside its matcher) is the page.
let cork = routes([("/[locale]", ["[locale]"]), ("/[locale]/schlaeger", ["[locale]", "schlaeger"]), ("/[locale]/[page]", ["[locale]", "[page]"]),
                   ("/intern", ["intern"])])
cork.learnProxyRewrite(path: "/", to: "/de")
expect(cork, "/en", "/[locale]", ["locale": .one("en")], ["en"], path: "/en")
check(cork.awaitsServer("/en") && cork.awaitsServer("/ueber-uns?x=1"), "a locale switch (or a CMS page): the server places it")
expect(cork, "/schlaeger", "/[locale]/schlaeger", ["locale": .one("de")], ["de", "schlaeger"], path: "/de/schlaeger")
expect(cork, "/intern", "/intern", [:], ["intern"], path: "/intern")
expect(cork, "/", "/[locale]", ["locale": .one("de")], ["de"], path: "/de")
check(!cork.awaitsServer("/schlaeger") && !cork.awaitsServer("/intern") && !cork.awaitsServer("/") && !cork.awaitsServer("/en/schlaeger"),
      "a prediction or a direct page through more literals, a learned path: no wait")
check(!cork.learnNoProxyRewrite(path: "/en"), "the server's /en without a rewrite keeps the prefix (it was not predicted)")
expect(cork, "/schlaeger", "/[locale]/schlaeger", ["locale": .one("de")], ["de", "schlaeger"], path: "/de/schlaeger")

// a static page the proxy served as another page (edge-logged-in-2: Edge's `/`, the signed-in workspace, is the landing
// for a request without a session cookie): what showed depends on the request, so a link back to it waits for the server
check(landing.proxyChoseAnotherPage(path: "/", rewritten: "/home"), "/ (a page of its own) served as /home: the proxy chose another page")
check(landing.proxyChoseAnotherPage(path: "/?from=login", rewritten: "/dashboard/me"), "the query aside")
check(landing.proxyChoseAnotherPage(path: "/about", rewritten: "/blog/x"), "served as the catch-all's page")
check(!landing.proxyChoseAnotherPage(path: "/about", rewritten: "/about/"), "the same page")
check(!i18n.proxyChoseAnotherPage(path: "/polls", rewritten: "/en/polls"), "an i18n prefix: /polls is no static page of the app")
check(!i18n.proxyChoseAnotherPage(path: "/", rewritten: "/en"), "an i18n prefix at /")
// a prefix shown by two paths other than `/` (a multi-tenant proxy: every path → /sites/acme/…) predicts the rest
let tenant = routes([("/sites/[site]/about", ["sites", "[site]", "about"]), ("/sites/[site]/pricing", ["sites", "[site]", "pricing"]),
                     ("/sites/[site]/blog", ["sites", "[site]", "blog"])])
tenant.learnProxyRewrite(path: "/about", to: "/sites/acme/about")
expect(tenant, "/pricing", nil) // one path is not a pattern yet
tenant.learnProxyRewrite(path: "/pricing", to: "/sites/acme/pricing")
expect(tenant, "/blog", "/sites/[site]/blog", ["site": .one("acme")], ["sites", "acme", "blog"], path: "/sites/acme/blog")
// a predicted path the server answers without a rewrite unlearns the prefix; a dynamic first segment ([locale]) teaches
// it again from one response, `/` included
let relearn = NNRouteTable(routing18n)
relearn.learnProxyRewrite(path: "/", to: "/en")
expect(relearn, "/polls", "/[locale]/polls", ["locale": .one("en")], ["en", "(space)", "polls"], path: "/en/polls")
check(!relearn.learnNoProxyRewrite(path: "/en/polls"), "a path already under the prefix was no prediction: nothing changes")
expect(relearn, "/polls", "/[locale]/polls", ["locale": .one("en")], ["en", "(space)", "polls"], path: "/en/polls")
check(relearn.learnNoProxyRewrite(path: "/polls"), "a predicted path answered without a rewrite changes the table")
expect(relearn, "/polls", "/[locale]", ["locale": .one("polls")], ["polls", "(space)"])
expect(relearn, "/", "/[locale]", ["locale": .one("en")], ["en", "(space)"], path: "/en") // what was learned for `/` stays
check(!relearn.learnNoProxyRewrite(path: "/invite/x/y"), "without a prefix, an unknown path changes nothing")
relearn.learnProxyRewrite(path: "/invite/abc", to: "/en-GB/invite/abc")
expect(relearn, "/polls", "/[locale]/polls", ["locale": .one("en-GB")], ["en-GB", "(space)", "polls"])
check(relearn.learnNoProxyRewrite(path: "/invite/abc"), "a learned path answered without a rewrite is forgotten")

// MARK: - Modal routes: intercepting routes as Next's `Next-Url` rewrites match them

typealias I = NNRouteTable.Interception
check(app.hasIntercepts && demo.hasIntercepts, "intercepts decoded")
// the demo's gallery: a nested host's (.) and a People host's (..), from below each host only
check(demo.intercept("/gallery/photos/2", nextUrl: "/gallery/about") == I(destination: "/gallery/(.)photos/2", page: "/gallery/(.)photos/[id]", slot: "modal", depth: 2),
      "gallery photo from /gallery/about")
check(demo.intercept("/gallery/photos/2", nextUrl: "/") == nil, "a gallery photo from outside the gallery: the full page")
check(demo.intercept("/gallery/artists/ada", nextUrl: "/gallery/people")?.destination == "/gallery/people/(..)artists/ada"
      && demo.intercept("/gallery/artists/ada", nextUrl: "/gallery/people")?.depth == 3, "artist from People")
check(demo.intercept("/gallery/artists/ada", nextUrl: "/gallery") == nil, "artist from the gallery: the full page")
// a root `(.)` intercepts from every page (`Next-Url` /.*)
check(app.intercept("/photos/7", nextUrl: "/") == I(destination: "/(.)photos/7", page: "/(.)photos/[id]", slot: "modal", depth: 1),
      "root (.)photos from /: \(String(describing: app.intercept("/photos/7", nextUrl: "/")))")
check(app.intercept("/photos/7?x=1", nextUrl: "/shop/shoes")?.destination == "/(.)photos/7", "from any page, query aside")
check(app.intercept("/photos", nextUrl: "/") == nil && app.intercept("/photos/7/8", nextUrl: "/") == nil, "only the intercepted route's paths")
// a nested host (route groups counted in its depth) intercepts from below it only
check(app.intercept("/team/ada", nextUrl: "/team") == I(destination: "/team/(.)ada", page: "/team/(.)[member]", slot: "panel", depth: 3),
      "(site)/team/@panel/(.)[member] from /team: \(String(describing: app.intercept("/team/ada", nextUrl: "/team")))")
check(app.intercept("/team/ada", nextUrl: "/team/bob")?.destination == "/team/(.)ada", "from below the host")
check(app.intercept("/team/ada", nextUrl: "/") == nil && app.intercept("/team/ada", nextUrl: "/teams") == nil, "not from elsewhere")
// a dynamic host: `Next-Url`'s named group fills the destination; a catch-all's values joined
check(app.intercept("/files/a/b", nextUrl: "/de/settings")?.destination == "/de/settings/(..)(..)files/a/b", "(..)(..) from a [locale] host: \(String(describing: app.intercept("/files/a/b", nextUrl: "/de/settings")))")
check(app.intercept("/files/a", nextUrl: "/de/settings")?.depth == 3, "the [locale]/settings host's slot")
check(app.intercept("/files/a", nextUrl: "/de") == nil, "not from outside the host")
// next-conformance-2: an interception directory outside a slot (`(site)/team/(..)files/[...path]`): a `children` rule
// with the interception route's segments (route group, marker, catch-all with the link's params, the page), its
// depth the marker's; from outside its host the root `files/[...path]` page; a slot's rule has none
let inPlace = app.intercept("/files/a/b?q=1", nextUrl: "/team/ada")
check(inPlace?.slot == "children" && inPlace?.depth == 3 && inPlace?.destination == "/team/(..)files/a/b"
      && inPlace?.segments == NNSegmentPath(segments: [NNSegment(name: "(site)"), NNSegment(name: "team"), NNSegment(name: "(..)files"),
                                                       NNSegment(name: "path", param: "a/b", type: "c"), NNSegment(name: "__PAGE__")], search: "q=1"),
      "children interception from /team/ada: \(String(describing: inPlace))")
check(inPlace?.segments?.path(upTo: 2) == "/team", "its Next-Url after it: the host's path")
check(app.intercept("/files/a/b", nextUrl: "/de/settings")?.segments == nil && app.intercept("/files/a/b", nextUrl: "/") == nil,
      "a slot's rule has no segments; from outside the host none")
check(NNRouteTable.interceptionSegments(["(.)[id]", "[...rest]"], groups: [], search: "")?.segments.map { $0.type ?? "-" } == ["di(.)", "c", "-"],
      "a param carrying the marker: Next's `di(.)` type")
// the server's interception rewrite is never learned as the proxy's (a deep link to /photos/7 is the full page)
check(NNRouteTable.isInterceptionPath("/(.)photos/7") && NNRouteTable.isInterceptionPath("/feed/(..)users/ada?x")
      && NNRouteTable.isInterceptionPath("/a/(..)(..)b") && NNRouteTable.isInterceptionPath("/(...)x") && !NNRouteTable.isInterceptionPath("/(shop)/x"),
      "interception paths")
// a modal entry's `Next-Url` is its host layout's path (Next's computeChangedPath stops at the interception segment):
// route groups and empty optional catch-alls left out, params filled
check(path(demo, "/gallery/people").path(upTo: 1) == "/gallery" && path(demo, "/gallery/people").path(upTo: 2) == "/gallery/people"
      && path(demo, "/gallery/people").path(upTo: 0) == "/", "host paths in the demo")
check(path(app, "/team").path(upTo: 2) == "/team" && path(app, "/team").path(upTo: 1) == "/", "a route group in the host: \(path(app, "/team").path(upTo: 2))")
check(path(app, "/de/settings").path(upTo: 2) == "/de/settings", "a [locale] host: \(path(app, "/de/settings").path(upTo: 2))")
// from a photo modal opened over People (`Next-Url` /gallery, its host's): another photo is intercepted, an artist is not
let photoHost = path(demo, "/gallery/people").path(upTo: 1)
check(demo.intercept("/gallery/photos/3", nextUrl: photoHost) != nil && demo.intercept("/gallery/artists/grace", nextUrl: photoHost) == nil,
      "Next-Url of a photo modal over People")
// next-conformance-11 (interception-dynamic-segment-middleware): an i18n proxy rewrites every path below `/en`; the
// interception rule is written against the rewritten paths (`Next-Url` /[locale]). Next's router sends the `Next-Url`
// it derives from the server's tree (`/en` on `/`), so `/foo/p/1` from `/` is intercepted. MAIN 342d6298: `/`, the full page.
let localeModal = NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
{"pages":[{"page":"/[locale]","segments":["[locale]"]},{"page":"/[locale]/[username]/p/[id]","segments":["[locale]","[username]","p","[id]"]}],
 "redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]},"intercepts":[
 {"regex":"^/(?<nxtPlocale>[^/]+?)/(?<nxtIusername>[^/]+?)/p/(?<nxtPid>[^/]+?)(?:/)?$","nextUrl":"/(?<nxtPlocale>[^/]+?)(?:/.*)?",
  "destination":"/:nxtPlocale/(.):nxtIusername/p/:nxtPid","page":"/[locale]/(.)[username]/p/[id]","slot":"modal","depth":2,"host":"/[locale]"}]}
"""#.utf8)))
localeModal.learnProxyRewrite(path: "/", to: "/en")
check(localeModal.proxyPath("/?x=1") == "/en" && localeModal.proxyPath("/en") == "/en" && localeModal.proxyPath("/foo/p/1") == "/en/foo/p/1",
      "Next-Url after the proxy: \(localeModal.proxyPath("/")), \(localeModal.proxyPath("/en"))")
check(localeModal.intercept("/foo/p/1", nextUrl: "/")?.destination == "/en/(.)foo/p/1",
      "an i18n proxy's modal from /: \(String(describing: localeModal.intercept("/foo/p/1", nextUrl: "/")))")
// (interception-middleware-rewrite: the proxy answers `/` as `/en/`, a trailing slash: the same prefix)
let slashModal = NNRouteTable(localeModal.routing)
slashModal.learnProxyRewrite(path: "/", to: "/en/")
check(slashModal.proxyPath("/") == "/en" && slashModal.intercept("/foo/p/1", nextUrl: "/")?.destination == "/en/(.)foo/p/1",
      "a rewrite to /en/: \(slashModal.proxyPath("/")), \(String(describing: slashModal.intercept("/foo/p/1", nextUrl: "/")))")
// (a trailingSlash: true app: `/about/` → `/en/about/` still teaches the prefix `/en`, MAIN's rule; the first
// next-conformance-11 trim cut only the rewritten slash: no prefix, the modal from `/en/` lost: fix round)
let trailingModal = NNRouteTable(localeModal.routing)
trailingModal.learnProxyRewrite(path: "/about/", to: "/en/about/")
trailingModal.learnProxyRewrite(path: "/blog/", to: "/en/blog/") // (two paths showed it: the prefix is the proxy's)
check(trailingModal.intercept("/foo/p/1/", nextUrl: "/en/") != nil && trailingModal.proxyPath("/x/p/2/") == "/en/x/p/2/",
      "a trailingSlash app's deep rewrite: \(String(describing: trailingModal.intercept("/foo/p/1/", nextUrl: "/en/"))), \(trailingModal.proxyPath("/x/p/2/"))")
// a deployment built before the slim (host directories, segments and keys instead of depth and the host's path) still
// reads; a rule of a shape this runtime does not know is dropped, never the manifest (else that deployment is never adopted)
let mixed = try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
{"pages":[{"page":"/gallery/photos/[id]","segments":["gallery","photos","[id]"]}],"intercepts":[
 {"regex":"^/gallery/photos/(?<nxtPid>[^/]+?)(?:/)?$","nextUrl":"/gallery(?:/.*)?","destination":"/gallery/(.)photos/:nxtPid","keys":["nxtPid"],
  "page":"/gallery/(.)photos/[id]","slot":"modal","host":["gallery"],"segments":["(.)photos","[id]"]},
 {"regex":"^/x$","nextUrl":"/.*","destination":"/(.)x","page":"/(.)x","slot":"modal","depth":"one"},
 {"regex":"^/y/(?<nxtPid>[^/]+?)$","nextUrl":"/.*","destination":"/(.)y/:nxtPid","page":"/(.)y/[id]","slot":"modal","depth":1,"host":"/","since":"later"}]}
"""#.utf8))
let mixedTable = NNRouteTable(mixed)
check(mixed.intercepts?.count == 2, "an unreadable rule dropped, the others kept: \(mixed.intercepts?.count ?? -1)")
check(mixedTable.intercept("/gallery/photos/2", nextUrl: "/gallery") == I(destination: "/gallery/(.)photos/2", page: "/gallery/(.)photos/[id]", slot: "modal", depth: 2),
      "a pre-slim rule: depth from its host directories")
check(mixedTable.intercept("/y/3", nextUrl: "/a")?.destination == "/(.)y/3", "unknown members ignored")
// next-conformance-2: Next names groups after the params (`[foo_id]` → `nxtPfoo_id`); ICU refuses `_` in a group name,
// which dropped the rule (parallel-routes-and-interception-nested-dynamic-routes): renamed reversibly before compiling
let underscored = NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
{"pages":[],"intercepts":[{"regex":"^/baz_id/(?<nxtPbaz_id>[^/]+?)(?:/)?$","nextUrl":"/(?<nxtPfoo_id>[^/]+?)/(?<nxtPbar_id>[^/]+?)(?:/.*)?",
 "destination":"/:nxtPfoo_id/:nxtPbar_id/(...)baz_id/:nxtPbaz_id","page":"/[foo_id]/[bar_id]/(...)baz_id/[baz_id]","slot":"modal","depth":3,"host":"/[foo_id]/[bar_id]"}]}
"""#.utf8)))
check(underscored.intercept("/baz_id/1", nextUrl: "/1/2")?.destination == "/1/2/(...)baz_id/1",
      "params with `_`: \(String(describing: underscored.intercept("/baz_id/1", nextUrl: "/1/2")))")
check(NNRouteTable.safeGroup("nxtPfoo_id") == "nxtPfooZUid" && NNRouteTable.safeGroup("aZ_") == "aZZZU" && NNRouteTable.safeGroup("a$") == "aZX24Z",
      "safe group names")
let modalApp = table("synthetic")
modalApp.learnProxyRewrite(path: "/photos/7", to: "/(.)photos/7")
expect(modalApp, "/photos/7", "/photos/[id]", ["id": .one("7")], ["photos", "7"], path: "/photos/7")
// a slot's boundary in a payload (the interception route's prerender): the host's other slot is `__DEFAULT__`
let interceptionTree: [NNNode] = [.element(tag: "html", key: nil, props: [:], children: [.element(tag: "body", key: nil, props: [:], children: [
    marker(1, "__DEFAULT__", []),
    marker(1, "(__SLOT__)", [marker(2, "(.)photos", [
        .element(tag: "nn-segment", key: nil, props: ["slot": .string("children"), "depth": .number(3), "segment": .string("id"), "param": .string("1"), "type": .string("d")],
                 children: [marker(4, "__PAGE__", [.text("photo 1")])])])], slot: "modal"),
])])]
let slotNode = NNSegments.marker(in: interceptionTree, depth: 1, slot: "modal")
check(slotNode.map { if case .element(_, _, let p, _) = $0 { return p["segment"]?.string == "(__SLOT__)" }; return false } == true, "the slot's boundary")
check(NNSegments.marker(in: interceptionTree, depth: 1).map { if case .element(_, _, let p, _) = $0 { return p["segment"]?.string == "__DEFAULT__" }; return false } == true,
      "the children chain is the host's __DEFAULT__")
check(NNSegments.marker(in: interceptionTree, depth: 2) == nil, "the children chain does not continue into the slot")
check(NNSegments.content(payload(interceptionTree), depth: 1, slot: "modal") == slotNode.map { [$0] }, "a slot's content is its boundary")
check(NNSegments.content(payload([marker(1, "x", [])]), depth: 1, slot: "modal") == nil, "never the whole tree for a slot")
check(NNSegments.slots(in: interceptionTree).map { "\($0.slot)@\($0.depth)" } == ["modal@1"], "slots of a tree")
check(NNSegments.slots(in: tree, above: 1).isEmpty && NNSegments.slots(in: tree, above: 2).map { "\($0.slot)@\($0.depth)" } == ["modal@2"],
      "slots above a swapped segment: only those whose layout stays")
check(NNSegments.isInterception(["segment": .string("id"), "type": .string("di(.)")]) && NNSegments.isInterception(["segment": .string("(..)users")])
      && !NNSegments.isInterception(["segment": .string("(shop)")]) && !NNSegments.isInterception(["segment": .string("(__SLOT__)")]), "interception segments")
// what a modal route's entry needs from an answer: its slot showing the intercepting route; the server's full page of the
// URL (it no longer intercepts it) has the slot's default, or no such slot (the ota-modal skeptic's SK10a/b)
let fullPageTree: [NNNode] = [.element(tag: "html", key: nil, props: [:], children: [.element(tag: "body", key: nil, props: [:], children: [
    marker(1, "photos", [marker(2, "1", [marker(3, "__PAGE__", [.text("photo page 1")])])]),
    marker(1, "__DEFAULT__", [], slot: "modal"),
])])]
let groupedTree: [NNNode] = [marker(1, "(__SLOT__)", [marker(2, "(site)", [.suspense(fallback: [], children: [marker(3, "(..)artists", [])])])], slot: "modal")]
check(NNSegments.showsInterception(payload(interceptionTree), depth: 1, slot: "modal") && NNSegments.showsInterception(payload(groupedTree), depth: 1, slot: "modal"),
      "a modal route's answer shows its intercepting route in its slot (also below a route group and a Suspense)")
check(!NNSegments.showsInterception(payload(fullPageTree), depth: 1, slot: "modal") && !NNSegments.showsInterception(payload(fullPageTree), depth: 2, slot: "modal")
      && !NNSegments.showsInterception(payload(interceptionTree), depth: 1, slot: "panel")
      && !NNSegments.showsInterception(payload([marker(1, "(__SLOT__)", [], slot: "modal")]), depth: 1, slot: "modal"),
      "the URL's full page (the slot's default, no such slot) and the slot's empty loading boundary do not")

// MARK: - next-native/tab-bar: which tab a route belongs to (NNTabMatch.swift, the same cases as src/tab-bar/match.ts)

let tabCases = try! JSONSerialization.jsonObject(with: Data(contentsOf: tabFixture)) as! [String: Any]
let bars = (tabCases["bars"] as! [String: [[String: Any]]]).mapValues { tabs in
    tabs.map { t -> (href: String, match: [String]?) in
        (t["href"] as! String, (t["match"] as? String).map { [$0] } ?? t["match"] as? [String])
    }
}
var tabChecks = 0
for case let row as [Any] in tabCases["current"] as! [Any] {
    let (bar, route) = (row[0] as! String, row[1] as! String)
    let expected = row[2] as? Int
    let got = NNTabMatch.current(route, among: bars[bar]!)
    check(got == expected, "tab of \(route) in \(bar): \(got.map(String.init) ?? "none"), expected \(expected.map(String.init) ?? "none")")
    if let resolved = NNBasePath.resolve(route, from: "/start") {
        check(NNTabMatch.current(resolved, among: bars[bar]!) == expected, "resolved tab of \(route) as \(resolved) in \(bar)")
    } else { check(false, "cannot resolve tab route \(route)") }
    tabChecks += 1
}
check(tabChecks >= 20, "tab-match cases read: \(tabChecks)")
check(NNTabMatch.specificity("/tabs/inbox", href: "/tabs", match: nil) == 5 && NNTabMatch.specificity("/tabs/inbox", href: "/tabs/inbox", match: nil) == 11,
      "specificity: the length of the matching prefix")
check(NNTabMatch.matches("/category/audio", href: "/", match: ["/category"]) && !NNTabMatch.matches("/search", href: "/", match: nil), "matches")

// island links (NNWebIslands): the path stays percent-encoded, as Android's encodedPath/encodedQuery/encodedFragment
for (link, expected) in [("nn-web://app/blog/a%20b%3Fc", "/blog/a%20b%3Fc"), ("nn-web://app/caf%C3%A9?x=%E2%9C%93&y=a%26b#f%20g", "/caf%C3%A9?x=%E2%9C%93&y=a%26b#f%20g"),
                         ("nn-web://app", "/"), ("nn-web://app/?q=1", "/?q=1"), ("nn-web://app/docs/a%2Fb", "/docs/a%2Fb")] {
    let got = NNRouteTable.appPath(URL(string: link)!)
    check(got == expected, "island link \(link): \(got), expected \(expected)")
}
check(demo.match(NNRouteTable.appPath(URL(string: "nn-web://app/blog/a%20b%3Fc")!))?.params == ["slug": .one("a%20b%3Fc")], "island link /blog/a%20b%3Fc: one slug")

// parallel slots that navigate on their own (corpus-gaps-2, app-router-playground G10): a page only `@team` has is a
// route whose `children` chain ends at the host's default; the host's segment is what a navigation below it swaps
expect(app, "/dash/members", "/dash/members", [:], ["dash"])
expect(app, "/dash/members/7", "/dash/members/[id]", ["id": .one("7")], ["dash"])
check(path(app, "/dash/members").segments.map(\.name) == ["dash", "__DEFAULT__"], "a slot page's chain ends at the host's __DEFAULT__")
check(path(app, "/dash/members").divergence(from: path(app, "/dash")) == 2, "dash → members: below dash")
check(app.hasSlots && app.hostsSlots(["dash"]) && !app.hostsSlots([String]()) && !app.hostsSlots(["shop"]), "dash hosts navigable slots")
check(!demo.hasSlots && !demo.hostsSlots(["gallery"]), "modal slots are not navigable slots")
check(app.slotPageMatches("/dash/members", host: ["dash"]) && !app.slotPageMatches("/dash/members", host: [String]()) && !app.slotPageMatches("/shop/shoes", host: ["dash"]),
      "a slot page of the host matches the route (next-parallel-slots: an outer slot host swaps only then)")
func text(_ s: String) -> NNNode { .element(tag: "h2", key: nil, props: [:], children: [.text(s)]) }
func dash(_ nodes: [NNNode], param: String? = nil) -> NNNode {
    var props: NNObject = ["slot": .string("children"), "depth": .number(1), "segment": .string(param == nil ? "dash" : "id")]
    if let param { props["param"] = .string(param); props["type"] = .string("d") }
    return .element(tag: "nn-segment", key: nil, props: props, children: nodes)
}
let overview = marker(2, "__PAGE__", [text("Overview")]), teamList = marker(2, "(__SLOT__)", [marker(3, "__PAGE__", [text("Team list")])], slot: "team")
let stats = marker(2, "(__SLOT__)", [marker(3, "__PAGE__", [text("Stats")])], slot: "stats")
let members = marker(2, "(__SLOT__)", [marker(3, "members", [marker(4, "__PAGE__", [text("Team members")])])], slot: "team")
let defaults = (children: marker(2, "__DEFAULT__", [text("Default children")]), stats: marker(2, "__DEFAULT__", [text("Default stats")], slot: "stats"))
let html = { (n: [NNNode]) -> [NNNode] in [.element(tag: "html", key: nil, props: [:], children: [.element(tag: "body", key: nil, props: [:], children: n)])] }
let oldDash = html([dash([overview, teamList, stats])])
check(NNSegments.keepingDefaults(html([dash([defaults.children, members, defaults.stats])]), from: oldDash) == html([dash([overview, members, stats])]),
      "the defaults keep what children and @stats showed; @team shows its new page")
check(NNSegments.keepingDefaults([dash([defaults.children, members, defaults.stats])], from: oldDash) == [dash([overview, members, stats])],
      "a response starting at the host's segment keeps them too")
check(NNSegments.keepingDefaults([.text("\n"), marker(2, "__DEFAULT__", [text("Default children")])], from: oldDash) == [.text("\n"), overview],
      "a response starting below the host: its top boundary counts from the children chain")
let visitors = marker(2, "(__SLOT__)", [marker(3, "visitors", [marker(4, "__PAGE__", [text("Visitors")])])], slot: "stats")
check(NNSegments.keepingDefaults(html([dash([defaults.children, marker(2, "__DEFAULT__", [text("Default team")], slot: "team"), visitors])]),
                                 from: html([dash([overview, members, stats])])) == html([dash([overview, members, visitors])]), "members, then visitors: members stays")
let otherHost = NNSegments.keepingDefaults(html([dash([defaults.children, members, defaults.stats], param: "b")]), from: html([dash([overview, teamList, stats], param: "a")]))
check(otherHost == html([dash([defaults.children, members, defaults.stats], param: "b")]), "another param of the host: the defaults show")
let allDefaults = html([dash([defaults.children, teamList, defaults.stats])])
check(NNSegments.keepingDefaults(allDefaults, from: html([dash([defaults.children, teamList, defaults.stats])])) == allDefaults, "a default where a default showed stays")
check(NNSegments.keepingDefaults(oldDash, from: allDefaults) == oldDash, "pages replace what slots showed")
// a 'use client' root layout's slots are its props (FlightTreeBuilder clientSegment; next-conformance-4,
// parallel-routes-use-selected-layout-segment): /login then /reset keeps @nav's login page, @auth shows reset
let layoutRef = NNClientRef(id: "9", modulePath: "[project]/app/layout.tsx", exportName: "default", builtin: nil)
func clientRoot(nav: NNNode, auth: NNNode) -> [NNNode] {
    [.client(layoutRef, key: nil, props: ["$nnDepth": .number(0), "auth": .nodes([auth]), "nav": .nodes([nav])], children: [marker(1, "__DEFAULT__", [text("Default")])])]
}
let navLogin = marker(1, "(__SLOT__)", [marker(2, "login", [marker(3, "__PAGE__", [text("Nav login")])])], slot: "nav")
let authLogin = marker(1, "(__SLOT__)", [marker(2, "login", [marker(3, "__PAGE__", [text("Auth login")])])], slot: "auth")
let authReset = marker(1, "(__SLOT__)", [marker(2, "reset", [marker(3, "__PAGE__", [text("Auth reset")])])], slot: "auth")
let navDefault = marker(1, "__DEFAULT__", [text("Nav default")], slot: "nav")
check(NNSegments.keepingDefaults(clientRoot(nav: navDefault, auth: authReset), from: clientRoot(nav: navLogin, auth: authLogin)) == clientRoot(nav: navLogin, auth: authReset),
      "a client layout's slot props: the default keeps what @nav showed, @auth shows its new page")

// MARK: - Parallel slots (next-parallel-slots; Kotlin: InterceptsTests.kt)

// a slot's notFound() (`@slot/default.tsx` at `/`, Next's parallel-routes-not-found): no LayoutRouter catches it, the
// HTTPAccessFallbackBoundary Next puts around a root layout with `children` and another slot does: the root layout
// around the root not-found replaces the page (Chrome: "This page could not be found.", no `@children` content)
let slotNotFoundURL = URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent().appendingPathComponent("slot-not-found.rsc")
let slotNotFound = try! Flight.parse(Data(contentsOf: slotNotFoundURL), moduleMap: nil).tree
func texts(_ nodes: [NNNode]) -> String {
    nodes.map { node -> String in
        switch node {
        case .text(let s): return s
        case .element(_, _, _, let c), .client(_, _, _, let c), .suspense(_, let c): return texts(c)
        default: return ""
        }
    }.joined()
}
check(texts(slotNotFound).contains("This page could not be found.") && !texts(slotNotFound).contains("@children rendered"),
      "a slot's notFound() renders the root not-found in place of the page: \(texts(slotNotFound))")
check(FlightTreeBuilder.routerErrorDigest(in: slotNotFound) == nil, "the slot's notFound() is caught")

// useParams() reports what every parallel slot shows (Next's getSelectedParams): `/vercel/sub/folder` with
// `[teamID]/@slot/[...catchAll]` (Next's parallel-route-navigations); the `children` chain's params are the route table's
func seg(_ depth: Int, _ name: String, param: String? = nil, type: String? = nil, slot: String = "children", _ children: [NNNode] = []) -> NNNode {
    var props: NNObject = ["slot": .string(slot), "depth": .number(Double(depth)), "segment": .string(name)]
    if let param { props["param"] = .string(param) }
    if let type { props["type"] = .string(type) }
    return .element(tag: "nn-segment", key: nil, props: props, children: children)
}
let teamTree: [NNNode] = [.element(tag: "html", key: nil, props: [:], children: [seg(1, "teamID", param: "vercel", type: "d", [
    .element(tag: "div", key: nil, props: [:], children: [seg(2, "catchAll", param: "sub/folder", type: "c", slot: "slot", [seg(3, "__PAGE__")])]),
    seg(2, "sub", [seg(3, "folder", [seg(4, "__PAGE__")])]),
    seg(2, "rest", param: "", type: "oc", slot: "other"),
    seg(2, "x", slot: "modal", [.suspense(fallback: [], children: [seg(3, "id", param: "7", type: "d")])]),
])])]
let slotParams = NNSegments.slotParams(in: teamTree)
check(slotParams.keys.sorted() == ["catchAll", "id"] && slotParams["catchAll"] as? [String] == ["sub", "folder"] && slotParams["id"] as? String == "7",
      "slot params: a catch-all split, a param below a slot's static segment, an empty optional catch-all skipped, not the children chain's: \(slotParams)")

// MARK: - Next's client cache (NNClientCache.swift; nav/NNClientCache.kt runs the same vectors in RoutesTests.kt)

// NEXT-16.4-ONLY: a 16.5 about.rsc
let aboutURL = URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent().appendingPathComponent("../Flight/captures/next-16.4/build/about.rsc")
let aboutText = try! String(contentsOf: aboutURL, encoding: .utf8)
var visited = try! Flight.parse(Data(aboutText.utf8), moduleMap: nil)
check(visited.dynamicStaleTime == nil, "a response without d: no dynamic stale time")
// the root row's own `"d":"$undefined"` deletes a `d` written before it (JSON.parse: the last value), so `d` goes last
let withD = aboutText.split(separator: "\n", omittingEmptySubsequences: false).map { $0.hasPrefix("0:{") ? $0.dropLast() + #","d":10}"# : $0 }.joined(separator: "\n")
check(try! Flight.parse(Data(withD.utf8), moduleMap: nil).dynamicStaleTime == 10,
      "d (unstable_dynamicStaleTime) decodes")
do {
    let full = NNFullPrefetch<String>()
    full.remember("/a?x", depth: 2, requestedAt: 10, lifetime: 30, value: "response")
    check(full.take("/a?y", now: 11, reach: 2) == nil, "full prefetch: exact URL only")
    check(full.take("/a?x", now: 12, reach: 1) == nil, "full prefetch: needs shared ancestors")
    let hit = full.take("/a?x", now: 39, reach: 2)
    check(hit?.value == "response" && hit?.expires == 40, "full prefetch: original static deadline, no extension")
    check(full.take("/a?x", now: 39, reach: 2) == nil, "full prefetch: no resurrection after eviction")
    full.remember("/a", depth: 0, requestedAt: 10, lifetime: 30, value: "old")
    check(full.take("/a", now: 40, reach: 0) == nil, "full prefetch: expired")
    full.remember("/a", depth: 0, requestedAt: 50, lifetime: 30, value: "new")
    full.clear()
    check(full.take("/a", now: 51, reach: 0) == nil, "full prefetch: invalidation")
}
let cache = NNClientCache()
cache.store("/a", visited, bytes: nil, depth: 1, requestedAt: 100, now: 104, dynamic: nil)
check(cache.visit("/a", now: 104) == nil, "staleTimes.dynamic unset (0): a navigation's page is not reused")
cache.store("/a", visited, bytes: nil, depth: 1, requestedAt: 100, now: 104, dynamic: 30)
check(cache.visit("/a", now: 129.9)?.depth == 1, "dynamic 30: reused until 30 s after the request")
check(cache.visit("/a", now: 130) == nil, "dynamic 30: stale at 30 s")
check(cache.visit("/a", now: 110) == nil, "an expired entry is dropped")
visited.dynamicStaleTime = 5
cache.store("/a", visited, bytes: nil, depth: 0, requestedAt: 100, now: 101, dynamic: 30)
check(cache.visit("/a", now: 104.9) != nil && cache.visit("/a", now: 105) == nil, "d overrides staleTimes.dynamic")
visited.dynamicStaleTime = 0
cache.store("/a", visited, bytes: nil, depth: 0, requestedAt: 100, now: 101, dynamic: 30)
check(cache.visit("/a", now: 101) == nil, "d = 0: never reused")
visited.dynamicStaleTime = nil
cache.store("/a", visited, bytes: nil, depth: 0, requestedAt: 100, now: 101, dynamic: 30)
cache.store("/a", visited, bytes: nil, depth: 0, requestedAt: 100, now: 101, dynamic: 0)
check(cache.visit("/a", now: 101) == nil, "a newer response with no stale time replaces the entry")
var streaming = visited
streaming.isComplete = false
cache.store("/s", streaming, bytes: nil, depth: 0, requestedAt: 100, now: 101, dynamic: 30)
check(cache.visit("/s", now: 101) == nil, "an incomplete response is not kept")
cache.store("/a", visited, bytes: nil, depth: 0, requestedAt: 100, now: 101, dynamic: 30)
cache.clear()
check(cache.isEmpty, "a revalidating action, refresh(), an HMR refresh: the whole cache goes")
// a history traversal (forward) shows what the entry showed at any age, also where a navigation asks again (staleTimes.dynamic
// 0): force-stale "back/forward navigations do not make requests" (app-router-conformance-28 M); not a page still pending
// or a fallback shell
do {
    let dynamicPage = payload([.text("\n"), marker(1, "dynamic", [marker(2, "__PAGE__", [.text("Dynamic page content")])])])
    check(cache.visit("/dynamic", now: 101) == nil && NNClientCache.traversalServes(dynamicPage, depth: 1), "traversal: a dynamic page's answer, no request")
    check(NNClientCache.traversalServes(dynamicPage, depth: 2), "traversal: at the page's own segment too")
    let pending = payload([.text("\n"), marker(1, "dynamic", [.suspense(fallback: [.text("Loading...")], children: [.pending(chunk: "3")])])])
    check(!NNClientCache.traversalServes(pending, depth: 1), "traversal: a page still streaming is asked again")
    check(!NNClientCache.traversalServes(dynamicPage, depth: 3), "traversal: nothing at the entry's segment")
    var fallback = dynamicPage
    fallback.isFallback = true
    check(!NNClientCache.traversalServes(fallback, depth: 1), "traversal: not an ISR fallback shell")
    var whole = visited
    whole.isPartial = true
    check(NNClientCache.traversalServes(visited, depth: 0) && !NNClientCache.traversalServes(whole, depth: 0), "traversal: a whole route's complete answer")
}
for i in 0..<(NNClientCache.maxVisits + 5) { cache.store("/p\(i)", visited, bytes: nil, depth: 0, requestedAt: 100 + Double(i), now: 160, dynamic: 300) }
check(cache.visit("/p0", now: 160) == nil && cache.visit("/p\(NNClientCache.maxVisits + 4)", now: 160) != nil, "at most maxVisits, the soonest stale go")
check(NNClientCache.staticStaleTime(nil) == 300 && NNClientCache.staticStaleTime(10) == 30 && NNClientCache.staticStaleTime(600) == 600,
      "staleTimes.static: default 300 s, at least 30 s")
check(NNClientCache.prefetchStaleTime(nil, static: nil) == 300 && NNClientCache.prefetchStaleTime(nil, static: 120) == 120,
      "a prefetch without staleTime: staleTimes.static")
check(NNClientCache.prefetchStaleTime(5, static: nil) == 30 && NNClientCache.prefetchStaleTime(900, static: nil) == 900, "a prefetch's staleTime, at least 30 s")
// Only a middleware-only source can reuse a prefetch, and only for a local page outside middleware.
let redirectTable = NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
{"pages":[{"page":"/p","segments":["p"]},{"page":"/again","segments":["again"]}],"serverRules":["^/docs/(from|again)$","^/from$"]}
"""#.utf8)))
func prefetchedRedirect(_ location: String, from: String = "/from?id=2", base: String = "/docs") -> String? {
    NNClientCache.prefetchRedirect(location, from: from, table: redirectTable, base: base)
}
check(prefetchedRedirect("/docs/p", from: "/again") == nil && prefetchedRedirect("/docs/p", from: "/unknown") == nil, "page or unknown source")
check(prefetchedRedirect("/docs/p?id=2&id=3") == "/p?id=2&id=3", "redirect keeps query")
for location in ["//host/p", "/docs//host", "https://other.test/", "/docs/../p", "/docs/%2e%2E/p", "/docs/\\host", "/outside", "/docs/p#h", "/docs/p?a=1&_rsc=x", "/docs/p?%5frsc=x", "/docs/missing", "/docs/again"] {
    check(prefetchedRedirect(location) == nil, "unsafe prefetch redirect: \(location)")
}
check(prefetchedRedirect("//other.test/", base: "") == nil, "redirect origin")
// Check each side independently. /both matches either way, so the source cannot mask a missed destination rule.
do {
    let saved = NNBasePath.app
    defer { NNBasePath.app = saved }
    NNBasePath.app = ("/docs", true)
    let rules = NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
    {"pages":[{"page":"/p","segments":["p"]},{"page":"/safe","segments":["safe"]}],
     "serverRules":["^/docs/from$","^/docs/both/?$","^/docs/only/$","^/docs/p/$"]}
    """#.utf8)))
    func redirect(_ from: String, _ location: String) -> String? {
        NNClientCache.prefetchRedirect(location, from: from, table: rules, base: NNBasePath.app.path)
    }
    check(redirect("/from", "/docs/p") == nil, "trailingSlash: /docs/p/ belongs to middleware")
    check(redirect("/both", "/docs/p?q=1") == nil, "trailingSlash: check the destination server path")
    check(redirect("/from", "/docs/safe") == nil, "trailingSlash: /docs/from/ is outside middleware")
    check(redirect("/only?q=1", "/docs/safe?q=1") == "/safe?q=1", "trailingSlash: allow a matching source and keep the query")
}
// the URL a rewritten full prefetch is kept under (NNPrefetcher: two URLs the proxy rewrites to one page and query share
// one answer, as Next keys them by getRenderedPathname / getRenderedSearch; app-router-conformance-17, RoutesTests twin)
check(NNClientCache.renderedURL("/a?x=1", rewrittenPath: nil, rewrittenQuery: nil) == nil, "renderedURL: no rewrite")
// next.config `experimental.optimisticRouting: false` (the synthetic app's; the demo keeps Next's default): a route tree
// another URL of the pattern taught is not this URL's prefetch's, and a navigation's only for another search of its path
// (segment-cache/search-params' fixture; app-router-conformance-20, RoutesTests twin)
check(!app.optimisticRouting && demo.optimisticRouting, "optimisticRouting from the route table")
check(NNClientCache.predicts(optimisticRouting: true, taughtBy: "/p/a", route: "/p/b?x=1", prefetch: true), "optimistic routes: any URL of the pattern")
check(!NNClientCache.predicts(optimisticRouting: false, taughtBy: "/p/a", route: "/p/a?x=2", prefetch: true), "no optimistic routes: a prefetch asks its own tree")
check(NNClientCache.predicts(optimisticRouting: false, taughtBy: "/p/a", route: "/p/a?x=2", prefetch: false), "no optimistic routes: a navigation, another search")
check(!NNClientCache.predicts(optimisticRouting: false, taughtBy: "/p/a", route: "/p/b", prefetch: false), "no optimistic routes: a navigation, another path")
// URLs whose answer the server decides (`routing.serverRules`: next build's regexes of a proxy's `/items/13`, `/en/:path*` and a
// conditional rule; bundled-page-no-tree-request, RoutesTests twin); a regex neither engine takes matches every URL
func serverRules(_ rules: [String]?) -> NNRouteTable {
    NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: JSONSerialization.data(withJSONObject: rules.map { ["pages": [Any](), "serverRules": $0] } ?? ["pages": [Any]()])))
}
let decided = serverRules([#"^(?:\/(_next\/data\/[^/]{1,}))?\/items\/13(\.json|\.rsc|\.segments\/.+\.segment\.rsc)?[\/#\?]?$"#,
                           #"^(?:\/(_next\/data\/[^/]{1,}))?\/en(?:\/((?:[^\/#\?]+?)(?:\/(?:[^\/#\?]+?))*))?(\.json|\.rsc|\.segments\/.+\.segment\.rsc)?[\/#\?]?$"#,
                           #"^(?!\/_next)\/caf\u00e9(?:\/)?$"#])
for (path, want) in [("/items/13", true), ("/items/13/", true), ("/items/130", false), ("/items/12", false), ("/en", true), ("/en/a/b", true), ("/english", false),
                     ("/", false), ("/caf%C3%A9", true), ("/caf%E9", false)] {
    check(decided.serverDecides(path) == want, "serverDecides(\(path)) is \(want)")
}
check(serverRules(nil).serverDecides("/") && !serverRules(nil).serverDecides("/", unknown: false), "serverDecides: an older compiler's table, not known: every URL")
check(!serverRules([]).serverDecides("/") && serverRules(["^/.*$"]).serverDecides("/any") && serverRules(["("]).serverDecides("/any"), "serverDecides: no rule, every URL, a regex refused")
check(!demo.serverDecides("/"), "the demo has no proxy")
check(NNClientCache.renderedURL("/t?q=rewritesA", rewrittenPath: nil, rewrittenQuery: "q=r") == "/t?q=r", "renderedURL: query rewritten")
check(NNClientCache.renderedURL("/t?q=alsoB", rewrittenPath: nil, rewrittenQuery: "q=r") == NNClientCache.renderedURL("/t?q=rewritesA", rewrittenPath: nil, rewrittenQuery: "q=r"), "renderedURL: two URLs, one rendered")
check(NNClientCache.renderedURL("/greet", rewrittenPath: "/p", rewrittenQuery: "g=hi") == "/p?g=hi", "renderedURL: path and query")
check(NNClientCache.renderedURL("/no-greet?a=1", rewrittenPath: "/p", rewrittenQuery: nil) == "/p?a=1", "renderedURL: path only keeps the URL's query")
check(NNClientCache.renderedURL("/x", rewrittenPath: "/p", rewrittenQuery: "") == "/p", "renderedURL: an empty rendered query")
// a page only a parallel slot has (`dash/@team/[case]`): the slot, its boundary's depth and Next's request tree with
// `refetch` on the slot's first segment (app-router-conformance-24 §3.4; acr-25: RoutesTests twin, same strings)
let slotTable = NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: Data(#"""
{"pages":[{"page":"/dash","segments":["dash"]},{"page":"/dash/[case]","segments":["dash"],"slot":"team"},
{"page":"/dash/[case]/more","segments":["dash"],"slot":"team"}]}
"""#.utf8)))
let slotA = NNSegmentPath.slotRequest("/dash/x", table: slotTable)
check(slotA?.slot == "team" && slotA?.depth == 2 && slotA?.tree.removingPercentEncoding
      == #"["",{"children":["dash",{"children":["__DEFAULT__",{}],"team":[["case","x","d",null],{"children":["__PAGE__",{}]},null,"refetch"]}]}]"#,
      "slotRequest: the slot's tree, refetch on its first segment (\(slotA?.tree.removingPercentEncoding ?? "nil"))")
let slotB = NNSegmentPath.slotRequest("/dash/y/more", table: slotTable)
check(slotB?.depth == 2 && slotB?.tree.removingPercentEncoding
      == #"["",{"children":["dash",{"children":["__DEFAULT__",{}],"team":[["case","y","d",null],{"children":["more",{"children":["__PAGE__",{}]}]},null,"refetch"]}]}]"#,
      "slotRequest: segments below the slot's first (\(slotB?.tree.removingPercentEncoding ?? "nil"))")
check(NNSegmentPath.slotRequest("/dash", table: slotTable) == nil, "slotRequest: none for the host's own page")
check(NNClientCache.headerStaleTime("60") == 60 && NNClientCache.headerStaleTime(nil) == nil && NNClientCache.headerStaleTime("x") == nil,
      "x-nextjs-stale-time")
// another URL of the path's payload as this URL's loading state (NNRouter.load: Next's search params aliasing; the
// parse-time cut Flight.parseLoadingState gives on the same bytes; app-router-conformance-18, RoutesTests twin)
let loadingPost = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent().appendingPathComponent("../Flight/fixtures/loading-state.rsc"))
let wholePost = try! Flight.parse(loadingPost, moduleMap: nil)
// A refetch starts below the layout that supplied loading.tsx. Keep its fallback while
// the incoming segment waits, without bringing back any of the previous page's content.
do {
    let fallback = NNSegments.retainedLoading(in: wholePost, at: 3) ?? []
    check(!fallback.isEmpty, "retain the layout loading boundary from the full Flight payload")
    let hole: [NNNode] = [.pending(chunk: "next")]
    var segment = wholePost
    segment.tree = [marker(3, "new", hole)]
    segment.isComplete = false
    let covered = NNSegments.covering(segment, at: 3, with: fallback)
    check(covered.tree == [marker(3, "new", [.suspense(fallback: fallback, children: hole)])] &&
          !NNSegments.hasPendingOutsideSuspense(covered.tree) && !covered.isComplete,
          "the new segment and its pending row stay intact inside the retained boundary")
    check(NNSegments.covering(covered, at: 3, with: [.text("other")]).tree == covered.tree &&
          NNSegments.covering(segment, at: 2, with: fallback).tree == segment.tree &&
          NNSegments.covering(wholePost, at: 3, with: fallback).tree == wholePost.tree,
          "leave nested loading states, different depths and whole routes alone")
    let boundary = NNNode.suspense(fallback: fallback, children: hole)
    for child in [
        marker(3, "old", [boundary], slot: "modal"),
        marker(3, "old", [.suspense(fallback: hole, children: [])]),
        marker(3, "old", [.element(tag: "article", key: nil, props: [:], children: [boundary])]),
        .element(tag: "nn-segment", key: nil, props: ["depth": .number(3), "template": .bool(true)], children: [boundary])
    ] {
        var old = wholePost
        old.tree = [marker(2, "layout", [child])]
        check(NNSegments.retainedLoading(in: old, at: 3) == nil,
              "a parallel slot, pending fallback, inner boundary or template cannot supply loading.tsx")
    }
}
let cutPost = NNSegments.loadingState(wholePost, depth: 2)
check(cutPost?.tree == (try! Flight.parseLoadingState(loadingPost, moduleMap: nil, depth: 2)).tree && cutPost?.isComplete == false,
      "a cached payload cut at its loading.tsx = the parse-time loading state")
check(NNSegments.loadingState(wholePost, depth: 1) == nil && NNSegments.loadingState(wholePost, depth: 3) == nil,
      "no loading boundary at that segment: no loading state")
// a page that could not be loaded (SPEC §4.1, offline-screens-parity): its error page in the layouts it shares with a
// bundled page (the 404 page's root layout among equals), one design on both twins (RoutesTests twin)
let bundledRoutes = ["/", "/_not-found", "/blog/first-steps"]
func shell(_ t: NNRouteTable, _ r: String, _ b: [String]) -> String { t.errorShell(r, bundled: b).map { "\($0.route) \($0.depth)" } ?? "nil" }
check(shell(demo, "/about", bundledRoutes) == "/_not-found 1", "error shell of /about: \(shell(demo, "/about", bundledRoutes))")
check(shell(demo, "/nope", bundledRoutes) == "/_not-found 1", "error shell of a path no page matches")
check(shell(demo, "/blog/latest", bundledRoutes) == "/blog/first-steps 2", "blog's layout is shared: \(shell(demo, "/blog/latest", bundledRoutes))")
check(shell(demo, "/blog/routing", bundledRoutes) == "/blog/first-steps 2", "a dynamic segment is not shared")
check(shell(demo, "/about", ["/"]) == "/ 1" && shell(demo, "/about", []) == "nil", "without the 404 page: the launch route's; nothing bundled: none")
check(shell(app, "/careers", ["/_not-found", "/team"]) == "/team 2", "a route group's layout is shared: \(shell(app, "/careers", ["/_not-found", "/team"]))")
func texts(_ nodes: [NNNode]) -> [String] {
    nodes.flatMap { n -> [String] in
        switch n {
        case .text(let t): return [t]
        case .element(_, _, _, let c), .client(_, _, _, let c): return texts(c)
        case .suspense(_, let c): return texts(c)
        default: return []
        }
    }
}
func element(_ nodes: [NNNode], _ tag: String) -> (props: NNObject, children: [NNNode])? {
    for n in nodes {
        if case .element(let t, _, let props, let c) = n, t == tag { return (props, c) }
        switch n {
        case .element(_, _, _, let c), .client(_, _, _, let c), .suspense(_, let c): if let e = element(c, tag) { return e }
        default: continue
        }
    }
    return nil
}
let errorPage = NNSegments.errorPayload(route: "/post", message: "offline", shell: wholePost, depth: 1, top: 24)
let errorBoundary = NNSegments.marker(in: errorPage.tree, depth: 1)
check(errorBoundary.map { texts([$0]) } == ["Could not load /post", "offline", "Try again"], "the error goes where the root layout's child segment goes: \(errorBoundary.map { texts([$0]) } ?? [])")
check(errorPage.isComplete && errorPage.metadata == wholePost.metadata, "the shell's metadata, complete")
let errorBlock = element(errorPage.tree, "div")?.props["style"]?.object
check(errorBlock?["justifyContent"]?.string == "center" && errorBlock?["alignItems"]?.string == "center" && errorBlock?["padding"]?.string == "48px 24px 24px"
      && errorBlock?["fontFamily"]?.string == "system-ui" && errorBlock?["color"] == nil, "centred, below the status bar, the system font, inherited colour: \(String(describing: errorBlock))")
let retryButton = element(errorPage.tree, "a")?.props
check(retryButton?[NNSegments.retryAttribute]?.string == "" && retryButton?["href"]?.string == "/post" && retryButton?["role"]?.string == "button", "the retry button")
let busyButton = element(NNSegments.errorPayload(route: "/post", message: "offline", shell: wholePost, depth: 1, retrying: true).tree, "a")?.props
check(busyButton?[NNSegments.retryAttribute]?.string == "busy" && busyButton?["style"]?.object?["opacity"]?.number == 0.4, "retrying: busy, dimmed")
check(element(NNSegments.errorPayload(route: "/post", message: "x", retry: false).tree, "a") == nil, "no retry: no button")
check(element(NNSegments.errorPayload(route: "/post", message: "offline", shell: wholePost, depth: 9).tree, "div")?.props["data-nn-error"]?.string == "/post"
      && NNSegments.errorPayload(route: "/post", message: "offline", shell: wholePost, depth: 9).tree.count == 1, "no segment at that depth: the error alone")
// launch-splash-hold: an error page without the app's layouts (a cold launch of a route the bundle lacks) is the root
// alone: the splash's colours (NNSplash.errorColors), following the appearance, never the white canvas; in the app's
// layouts it keeps their colours (Android RoutesTests: the same)
let splashColors: (background: String?, color: String) = ("light-dark(rgb(13, 13, 13), rgb(13, 13, 13))", "light-dark(#fff, #fff)")
let bareTree = NNSegments.errorPayload(route: "/", message: "slow", colors: splashColors).tree
let bareStyle = element(bareTree, "html")?.props["style"]?.object
check(bareStyle?["colorScheme"]?.string == "light dark" && bareStyle?["backgroundColor"]?.string == splashColors.background
      && bareStyle?["color"]?.string == splashColors.color, "a bare error page: the splash's colours: \(String(describing: bareStyle))")
check(bareTree.count == 1 && element(bareTree, "html") != nil && element(bareTree, "body") != nil && element(bareTree, "div") != nil,
      "a bare error page: a document of its own (html > body > the block): the root's colours are the whole canvas's")
let plainStyle = element(NNSegments.errorPayload(route: "/", message: "slow", colors: (nil, "light-dark(#000, #fff)")).tree, "html")?.props["style"]?.object
check(plainStyle?["colorScheme"]?.string == "light dark" && plainStyle?["backgroundColor"] == nil && plainStyle?["color"]?.string == "light-dark(#000, #fff)",
      "no splash colour: the appearance's canvas, its text")
let shelledStyle = NNSegments.marker(in: NNSegments.errorPayload(route: "/post", message: "offline", shell: wholePost, depth: 1, colors: splashColors).tree, depth: 1)
    .flatMap { element([$0], "div")?.props["style"]?.object }
check(shelledStyle != nil && shelledStyle?["color"] == nil && shelledStyle?["colorScheme"] == nil, "in the app's layouts: their colours")
let noSlotStyle = element(NNSegments.errorPayload(route: "/post", message: "offline", shell: wholePost, depth: 9, colors: splashColors).tree, "html")?.props["style"]?.object
check(noSlotStyle?["backgroundColor"]?.string == splashColors.background, "a shell without its segment (alone after all): the splash's colours")
// a loading.tsx no layout above it reads params for (`sharedLoading`): the cut another URL of the route showed is every
// URL's loading state, its deployment's only; its layouts are server-rendered (the cookie user), so clear() (invalidate)
// drops it (phone-feedback-scroll-loading + its fix; RoutesTests twin)
check(demo.match("/blog/streaming")?.page.sharedLoading == 2 && demo.match("/docs/x")?.page.sharedLoading == nil, "sharedLoading decodes")
let loadings = NNClientCache()
loadings.keepLoadingState("/blog/[slug]", cutPost!, deployment: "d1")
check(loadings.loadingState("/blog/[slug]", deployment: "d1")?.tree == cutPost?.tree, "the route's loading state")
check(loadings.loadingState("/blog/[slug]", deployment: "d2") == nil && loadings.loadingState("/docs/[[...path]]", deployment: "d1") == nil,
      "never another deployment's, nor another route's")
loadings.clear()
check(loadings.loadingState("/blog/[slug]", deployment: "d1") == nil, "invalidate drops the kept loading state (its layouts' data)")
// a navigation that asks only for the segments a prefetch lacks (NNRouter.refresh, Next's createDynamicRequestTree):
// captures of segment-cache/basic's /partially-static/target-page (next start, Next 16.4.6): the whole route, and the
// answer to a tree that refetches its page (no "Static layout" in it); app-router-conformance-19, RoutesTests twin
let refetchDir = URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent()
let refetchWhole = try! Flight.parse(try! Data(contentsOf: refetchDir.appendingPathComponent("refetch-whole.rsc")), moduleMap: nil)
let refetchPage = try! Flight.parse(try! Data(contentsOf: refetchDir.appendingPathComponent("refetch-page.rsc")), moduleMap: nil)
func refetchHoled(_ nodes: [NNNode], at depth: Int, extra: Bool = false) -> [NNNode] { // a prefetch: what is at `depth` pending
    nodes.map { n in
        switch n {
        case .element(let tag, let key, let props, let children):
            if tag == NNSegments.tag, props["depth"]?.number.map({ Int($0) }) == depth, (props["slot"]?.string ?? "children") == "children" {
                return extra ? .element(tag: tag, key: key, props: props, children: children + [.pending(chunk: "x")])
                    : .element(tag: tag, key: key, props: props, children: [.pending(chunk: "x")])
            }
            return .element(tag: tag, key: key, props: props, children: refetchHoled(children, at: depth, extra: extra))
        case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: refetchHoled(children, at: depth, extra: extra))
        case .suspense(let fallback, let children): return .suspense(fallback: fallback, children: refetchHoled(children, at: depth, extra: extra))
        default: return n
        }
    }
}
var refetchBase = refetchWhole
refetchBase.tree = refetchHoled(refetchWhole.tree, at: 3)
refetchBase.isComplete = false
check(NNSegments.topDepth(refetchPage.tree) == 3 && NNSegments.topDepth(refetchWhole.tree) == nil, "the page's answer starts at its depth (3)")
check(NNSegments.refetchDepth(refetchBase, from: 2, page: 3) == 3 && NNSegments.refetchDepth(refetchBase, from: 1, page: 3) == 3,
      "a prefetch with the layouts: the request starts at the page")
check(NNSegments.refetchDepth(refetchBase, from: 3, page: 3) == nil, "the page swapped: from the swapped segment, as before")
var refetchLayoutHole = refetchBase
refetchLayoutHole.tree = refetchHoled(refetchBase.tree, at: 1, extra: true)
check(NNSegments.refetchDepth(refetchLayoutHole, from: 1, page: 3) == nil && NNSegments.refetchDepth(refetchLayoutHole, from: 2, page: 3) == 3,
      "a layout with a hole of its own is asked for")
let refetchLaid = NNSegments.graft(refetchPage, into: refetchBase, depth: 3)
check(refetchLaid?.tree == refetchWhole.tree && refetchLaid?.isComplete == refetchPage.isComplete && refetchLaid?.metadata == refetchPage.metadata,
      "the page's answer laid over the prefetch = the whole route's answer")
check(NNSegments.graft(refetchPage, into: refetchBase, depth: 2) == nil && NNSegments.graft(refetchWhole, into: refetchBase, depth: 4) == nil,
      "an answer that does not start at the requested segment is not laid over")
check(NNSegments.graft(refetchWhole, into: refetchBase, depth: 3)?.tree == refetchWhole.tree,
      "a whole route's answer (a fully static page's prerender) is shown as it came, not asked again")
check(NNSegmentPath(segments: [NNSegment(name: "partially-static"), NNSegment(name: "target-page"), NNSegment(name: "__PAGE__")])
        .routerStateTree(refetchAt: 3).removingPercentEncoding == #"["",{"children":["partially-static",{"children":["target-page",{"children":["__PAGE__",{},null,"refetch"]}]}]}]"#,
      "the request tree refetches the page (Chrome's tree for this navigation, without its hints)")
check(NNSegmentPath(segments: [NNSegment(name: "blog"), NNSegment(name: "slug", param: "x", type: "d"), NNSegment(name: "__PAGE__")])
        .routerStateTree(refetchAt: 3).removingPercentEncoding == #"["",{"children":["blog",{"children":[["slug","x","d",null],{"children":["__PAGE__",{},null,"refetch"]}]}]}]"#,
      "a dynamic segment in the request tree")
// app-router-conformance-19 fix (the skeptic's probe answers, RoutesTests twin): an answer that starts at the page has no
// LayoutRouter above it; laid over the base it ends as the whole route's would. /plain/x/go (redirect() behind
// loading.tsx) and /plain/x/boom (throws; boom/error.tsx) answered from the page (depth 4) and from `plain` (the base)
func acr19(_ name: String) -> NNRoutePayload { try! Flight.parse(try! Data(contentsOf: refetchDir.appendingPathComponent("acr19-\(name).rsc")), moduleMap: nil) }
func acr19Any(_ nodes: [NNNode], _ p: (NNNode) -> Bool) -> Bool { // (not inside a client component: error.tsx holds the row it caught)
    nodes.contains { n in
        if p(n) { return true }
        switch n {
        case .element(_, _, _, let c): return acr19Any(c, p)
        case .suspense(let f, let c): return acr19Any(c, p) || acr19Any(f, p)
        default: return false
        }
    }
}
let acr19Go = acr19("go-from-plain"), acr19Tpl = acr19("tpl-from-plain")
let acr19GoLaid = NNSegments.graft(acr19("go-page"), into: acr19Go, depth: 4)
check(acr19GoLaid.map { l in acr19Any(l.tree) { if case .redirect(url: "/plain/x/settings", _, _) = $0 { return true }; return false } } == true
        && acr19GoLaid.map { l in acr19Any(l.tree) { if case .error = $0 { return true }; return false } } == false,
      "a page's redirect() laid over the base: a redirect node, as the whole route's answer (no error row)")
check(acr19GoLaid.flatMap { NNSegments.marker(in: $0.tree, depth: 4) } == NNSegments.marker(in: acr19Go.tree, depth: 4),
      "the laid page keeps its boundary and loading Suspense (= the answer from `plain`)")
func acr19Rows(_ nodes: [NNNode]) -> [NNNode] { // (an error row's id differs between two answers)
    nodes.map { n in
        switch n {
        case .error(_, let d, let m): return .error(chunk: "", digest: d, message: m)
        case .element(let t, let k, let p, let c): return .element(tag: t, key: k, props: p, children: acr19Rows(c))
        case .client(let r, let k, let p, let c): return .client(r, key: k, props: p, children: acr19Rows(c))
        case .suspense(let f, let c): return .suspense(fallback: acr19Rows(f), children: acr19Rows(c))
        default: return n
        }
    }
}
let acr19Boom = acr19("boom-from-plain"), acr19BoomLaid = NNSegments.graft(acr19("boom-page"), into: acr19Boom, depth: 4)
check(acr19BoomLaid.map { acr19Rows([NNSegments.marker(in: $0.tree, depth: 4)!]) } == acr19Rows([NNSegments.marker(in: acr19Boom.tree, depth: 4)!])
        && acr19BoomLaid.map { l in acr19Any(l.tree) { if case .error = $0 { return true }; return false } } == false,
      "a page that throws, laid over the base: its error.tsx shows the error (= the answer from `plain`)")
let acr19NF = acr19("nf-from-plain"), acr19NFLaid = NNSegments.graft(acr19("nf-page"), into: acr19Go, depth: 4)
check(acr19NFLaid.flatMap { NNSegments.marker(in: $0.tree, depth: 3) } == NNSegments.marker(in: acr19NF.tree, depth: 3)
        && acr19NFLaid?.head.contains(.robotsNoindex) == true && acr19NFLaid.map { l in acr19Any(l.tree) { if case .error = $0 { return true }; return false } } == false,
      "a page's notFound() laid over the base: [team]'s not-found.tsx (= the answer from `plain`)")
check(NNSegments.graft(acr19("nf-page"), into: acr19("go-page"), depth: 4) == nil, "notFound() no boundary of the base catches: asked again")
check(acr19Any(acr19Tpl.tree) { if case .element("div", _, let p, _) = $0 { return p["className"] == .string("tpl") || p["class"] == .string("tpl") }; return false }
        && NNSegments.marker(in: acr19Tpl.tree, depth: 4).map(NNSegments.hasTemplate) == true
        && NNSegments.marker(in: acr19Go.tree, depth: 4).map(NNSegments.hasTemplate) == false, "a user template.tsx marks its boundary")
check(NNSegments.refetchDepth(acr19Tpl, from: 1, page: 4) == 3 && NNSegments.refetchDepth(acr19Go, from: 1, page: 4) == 4,
      "a request never starts below a template.tsx (only the layout above renders it)")
check(NNSegments.graft(acr19("go-page"), into: acr19Tpl, depth: 4) == nil && !NNSegments.laysPage(acr19Tpl, depth: 4) && NNSegments.laysPage(acr19Go, depth: 4),
      "an answer at a boundary with a template.tsx is not laid over; a link to the URL shown asks from above")
// a link to /par shown (a layout with @a and @b): Next refetches every slot's page, natively the whole route
let acr19Par = acr19("par-whole")
check(NNSegments.marker(in: acr19Par.tree, depth: 2) != nil && !NNSegments.laysPage(acr19Par, depth: 2),
      "a route with parallel slots: a link to the URL shown asks for the whole route")

// MARK: - Next's back/forward cache (NNBackForwardCache.swift; nav/NNBackForwardCache.kt runs the same vectors in RoutesTests.kt):
// Next 16.4's test/e2e/app-dir/back-forward-cache, a page's content standing for its React state
var evicted: [String] = []
func bfcache(_ cacheComponents: Bool = true) -> NNBackForwardCache<String> {
    let c = NNBackForwardCache<String>(cacheComponents: cacheComponents)
    c.onEvict = { evicted.append($0) }
    return c
}
var bf = bfcache()
bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1") // back
check(bf.keep("/page/2", "p2"), "back/forward buttons: page 2 left by back is kept")
check(bf.take("/page/2?param=true") == "p2" && bf.take("/page/2") == nil, "forward (any search params): page 2's state, taken once")
bf = bfcache()
for n in [1, 2, 3, 4] { bf.shown("/page/\(n)") }
check(bf.isKept("/page/2") && bf.isKept("/page/3") && !bf.isKept("/page/1"), "up to N: after pages 1-4 Next holds 4, 3, 2")
bf.shown("/page/2")
check(!bf.isKept("/page/1"), "a link back to page 1 after 2: page 1 starts again (Count: 0)")
bf = bfcache()
bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1")
_ = bf.keep("/page/2", "p2")
for _ in 0..<3 { bf.shown("/page/2"); bf.shown("/page/1") }
check(bf.isKept("/page/2") && bf.take("/page/2") == "p2", "back and forth between the same two pages: nothing evicted")
bf = bfcache()
evicted = []
bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1")
_ = bf.keep("/page/2", "p2")
bf.shown("/page/3"); bf.shown("/page/4")
check(evicted == ["p2"] && bf.kept.isEmpty, "a fourth page at the level evicts the kept page shown longest ago")
bf = bfcache()
evicted = []
bf.shown("/docs/a"); bf.shown("/blog/x"); bf.shown("/docs/a")
_ = bf.keep("/blog/x", "x")
bf.shown("/shop"); bf.shown("/about")
check(evicted == ["x"] && !bf.isKept("/blog/x"), "a section dropped from the root level takes its pages' states with it")
bf.shown("/blog/x")
check(bf.isKept("/blog/x") && !bf.isKept("/blog/y"), "shown again: a new list for the section")
bf = bfcache()
bf.shown("/page"); bf.shown("/page/2")
check(bf.isKept("/page") && bf.isKept("/page/2"), "a page and its child page are two segments of one level")
bf = bfcache(false)
bf.shown("/page/1"); bf.shown("/page/2"); bf.shown("/page/1")
check(!bf.keep("/page/2", "p2") && bf.entries == 1, "without cacheComponents Next keeps nothing (1 entry: the shown page)")
bf = bfcache()
evicted = []
bf.shown("/a"); bf.shown("/b"); bf.shown("/a")
_ = bf.keep("/b", "b")
bf.clear()
check(evicted == ["b"] && bf.take("/b") == nil, "a memory warning frees what is kept")
check(NNBackForwardCache<String>.key("/page/2/?q=1#h") == "/page/2" && NNBackForwardCache<String>.key("?q") == "/", "keys: the path")

// usePathname() keeps a trailing slash under next.config trailingSlash, as Next's in Chrome; routes have none
// (tpcr-android-nav-semantics NAV-18; Android: RoutesTests.kt, the same vectors)
// (a last segment with a dot gets none, Next's normalizePathTrailingSlash: tpcr-android-nav-semantics fix, `dotted`)
for (path, slash, want) in [("/about", true, "/about/"), ("/", true, "/"), ("/about", false, "/about"), ("/about/", true, "/about/"),
                            ("/messages/4.2", true, "/messages/4.2"), ("/feed.xml", true, "/feed.xml"), ("/a.b/c", true, "/a.b/c/"), ("/x.", true, "/x./")] {
    check(NNBasePath.pathname(path, trailingSlash: slash) == want, "usePathname() of \(path), trailingSlash \(slash): \(want) (\(NNBasePath.pathname(path, trailingSlash: slash)))")
}
// requests under trailingSlash ask the slashed URL at once, as Next's client (no 308 first), with or without basePath
for (route, base, want) in [("/about?_rsc=1", "", "/about/?_rsc=1"), ("/x?q=1#h", "/docs", "/docs/x/?q=1#h"), ("/m/4.2?_rsc=1", "", "/m/4.2?_rsc=1"),
                            ("/", "", "/"), ("/?q", "", "/?q"), ("/about/", "", "/about/"), ("//cdn/x", "", "/cdn/x/")] {
    check(NNBasePath.server(route, base: base, trailingSlash: true) == want, "trailingSlash, basePath \(base): route \(route) -> \(want) (\(NNBasePath.server(route, base: base, trailingSlash: true)))")
}
// next.config basePath (NNBasePath; Android: RoutesTests.kt, the same vectors): route <-> server path
check(NNRoutePresentation.linkReturns(to: "/a", below: "/a", url: "/a"), "link to unchanged entry below")
for url in ["/a#section", "/a?q=x", "/b"] {
    check(!NNRoutePresentation.linkReturns(to: "/a", below: "/a", url: url), "link must not restore a different URL")
    check(!NNRoutePresentation.linkReturns(to: url, below: "/a", url: url), "a shallow URL is not the rendered route")
}
for href in ["javascript:", " \tJaVaScRiPt:noop", "\u{1}j\na\rv\taScript\n:"] {
    check(NNBasePath.isJavaScriptURL(href), "blocks a script scheme before routing")
}
for href in ["", "java", "java script:", "/javascript:note", "/?next=javascript:", "javascriptx:", "https://example.org"] {
    check(!NNBasePath.isJavaScriptURL(href), "preserves ordinary destinations: \(href)")
}
check(NNBasePath.server("/", base: "/docs", trailingSlash: false) == "/docs", "basePath /docs: route / -> server path /docs (\(NNBasePath.server("/", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/", base: "/docs", trailingSlash: true) == "/docs/", "basePath /docs: route / -> server path /docs/ (\(NNBasePath.server("/", base: "/docs", trailingSlash: true)))")
check(NNBasePath.server("/x", base: "/docs", trailingSlash: false) == "/docs/x", "basePath /docs: route /x -> server path /docs/x (\(NNBasePath.server("/x", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/x/", base: "/docs", trailingSlash: false) == "/docs/x/", "basePath /docs: route /x/ -> server path /docs/x/ (\(NNBasePath.server("/x/", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/?q=1", base: "/docs", trailingSlash: false) == "/docs?q=1", "basePath /docs: route /?q=1 -> server path /docs?q=1 (\(NNBasePath.server("/?q=1", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/?q=1", base: "/docs", trailingSlash: true) == "/docs/?q=1", "basePath /docs: route /?q=1 -> server path /docs/?q=1 (\(NNBasePath.server("/?q=1", base: "/docs", trailingSlash: true)))")
check(NNBasePath.server("/#h", base: "/docs", trailingSlash: false) == "/docs#h", "basePath /docs: route /#h -> server path /docs#h (\(NNBasePath.server("/#h", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/x?q=1#h", base: "/docs", trailingSlash: false) == "/docs/x?q=1#h", "basePath /docs: route /x?q=1#h -> server path /docs/x?q=1#h (\(NNBasePath.server("/x?q=1#h", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/x?_rsc=abc", base: "/docs", trailingSlash: false) == "/docs/x?_rsc=abc", "basePath /docs: route /x?_rsc=abc -> server path /docs/x?_rsc=abc (\(NNBasePath.server("/x?_rsc=abc", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/index.txt", base: "/docs", trailingSlash: false) == "/docs/index.txt", "basePath /docs: route /index.txt -> server path /docs/index.txt (\(NNBasePath.server("/index.txt", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("x", base: "/docs", trailingSlash: false) == "x", "basePath /docs: route x -> server path x (\(NNBasePath.server("x", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("?q", base: "/docs", trailingSlash: false) == "?q", "basePath /docs: route ?q -> server path ?q (\(NNBasePath.server("?q", base: "/docs", trailingSlash: false)))")
check(NNBasePath.server("/x", base: "", trailingSlash: false) == "/x", "basePath : route /x -> server path /x (\(NNBasePath.server("/x", base: "", trailingSlash: false)))")
check(NNBasePath.server("/", base: "/a/b", trailingSlash: false) == "/a/b", "basePath /a/b: route / -> server path /a/b (\(NNBasePath.server("/", base: "/a/b", trailingSlash: false)))")
check(NNBasePath.route("/docs", base: "/docs") == "/", "basePath /docs: server path /docs -> route / (\(NNBasePath.route("/docs", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs/", base: "/docs") == "/", "basePath /docs: server path /docs/ -> route / (\(NNBasePath.route("/docs/", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs/x", base: "/docs") == "/x", "basePath /docs: server path /docs/x -> route /x (\(NNBasePath.route("/docs/x", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs/x/", base: "/docs") == "/x/", "basePath /docs: server path /docs/x/ -> route /x/ (\(NNBasePath.route("/docs/x/", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs?q=1", base: "/docs") == "/?q=1", "basePath /docs: server path /docs?q=1 -> route /?q=1 (\(NNBasePath.route("/docs?q=1", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs/?q=1", base: "/docs") == "/?q=1", "basePath /docs: server path /docs/?q=1 -> route /?q=1 (\(NNBasePath.route("/docs/?q=1", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs#h", base: "/docs") == "/#h", "basePath /docs: server path /docs#h -> route /#h (\(NNBasePath.route("/docs#h", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docs/x?q=1#h", base: "/docs") == "/x?q=1#h", "basePath /docs: server path /docs/x?q=1#h -> route /x?q=1#h (\(NNBasePath.route("/docs/x?q=1#h", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/docsx", base: "/docs") == nil, "basePath /docs: server path /docsx -> route None (\(NNBasePath.route("/docsx", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/x", base: "/docs") == nil, "basePath /docs: server path /x -> route None (\(NNBasePath.route("/x", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/", base: "/docs") == nil, "basePath /docs: server path / -> route None (\(NNBasePath.route("/", base: "/docs") ?? "nil"))")
check(NNBasePath.route("/a/b/c", base: "/a/b") == "/c", "basePath /a/b: server path /a/b/c -> route /c (\(NNBasePath.route("/a/b/c", base: "/a/b") ?? "nil"))")
check(NNBasePath.route("/a/bc", base: "/a/b") == nil, "basePath /a/b: server path /a/bc -> route None (\(NNBasePath.route("/a/bc", base: "/a/b") ?? "nil"))")
check(NNBasePath.route("/x", base: "") == "/x", "basePath : server path /x -> route /x (\(NNBasePath.route("/x", base: "") ?? "nil"))")
check(NNBasePath.routeIfBelow("/x", base: "/docs") == "/x" && NNBasePath.routeIfBelow("/docs/x", base: "/docs") == "/x", "x-action-redirect: below the basePath stripped, else as it is")
// a route never starts with `//` (security-fetch-and-links F2, the skeptic's repro: `/.//localhost:5346/x` fetched and
// rendered that server's page); repeated slashes collapse as Next's server redirects them (Android: RoutesTests.kt, the same vectors)
check(NNBasePath.collapsed("//h/x") == "/h/x" && NNBasePath.collapsed("/\\h/x") == "/h/x" && NNBasePath.collapsed("/x") == "/x", "collapsed: \(NNBasePath.collapsed("//h/x"))")
check(NNBasePath.collapsed("/a//b?u=http://x//y#h//z") == "/a/b?u=http://x//y#h//z", "collapsed keeps the query and fragment: \(NNBasePath.collapsed("/a//b?u=http://x//y#h//z"))")
for (href, want) in [("/.//h/x", "/h/x"), ("/x/..//h/x", "/h/x"), ("/.//h/x?q=//y", "/h/x?q=//y"), ("//h/x", nil), ("/x", "/x")] as [(String, String?)] {
    check(NNBasePath.resolve(href, from: "/") == want, "\(href) from / -> \(want ?? "nil") (\(NNBasePath.resolve(href, from: "/") ?? "nil"))")
}
// dot segments as Chrome resolves them (Android: java.net.URL keeps them, NNBasePath.withoutDotSegments)
for (href, want) in [("/x/../y", "/y"), ("/a/b//../c", "/a/b/c"), ("/../x", "/x")] {
    check(NNBasePath.resolve(href, from: "/") == want, "dot segments: \(href) -> \(want) (\(NNBasePath.resolve(href, from: "/") ?? "nil"))")
}
check(NNBasePath.route(of: URL(string: "http://o.test/a/../b")!, base: "").flatMap { NNBasePath.resolve($0, from: "/") } == "/b", "an absolute URL's dot segments")
for (url, base, want) in [("http://localhost:5345//localhost:5346/steal-abs", "", "/localhost:5346/steal-abs"), ("http://o.test/docs//h/x?q", "/docs", "/h/x?q"),
                          ("http://o.test/x", "", "/x")] {
    let got = NNBasePath.route(of: URL(string: url)!, base: base)
    check(got == want && NNBasePath.resolve(got ?? "", from: "/") == want, "\(url) (basePath \(base)) -> \(want) (\(got ?? "nil"))")
}
for route in ["//localhost:5346/steal-abs", "//localhost:5346/x?_rsc", "/\\localhost:5346/x"] {
    for base in ["", "/docs"] {
        let url = URL(string: NNBasePath.server(route, base: base), relativeTo: URL(string: "http://localhost:5345")!)?.absoluteURL
        check(url?.host == "localhost" && url?.port == 5345, "route \(route) (basePath \(base)) is fetched from the app's server: \(url?.absoluteString ?? "nil")")
    }
}

// closed params (NNPrefetcher: no tree predicted, no App Shell shared): the root hints of the segment-cache-protocol
// skeptic's probe route /closed/[slug] (`unstable_paramMatching`, 180306 = SubtreeHasClosedParams + 49234), its
// [slug] segment's (114786 = IsClosedParam + 49250), and the same root without them
// NEXT-16.4-ONLY: the from164 / isBefore165 checks here
// (Next 16.4.6's numbers; trees keep 16.5's: NNPrefetchHint.from164, which FlightTreeBuilder applies to a 16.4 deployment)
func routeTree(_ hints: Int) -> NNRouteTree { NNRouteTree(segment: "", paramType: nil, paramValue: nil, hints: hints, slots: []) }
check(routeTree(NNPrefetchHint.from164(180306)).hasClosedParams && routeTree(NNPrefetchHint.from164(114786)).hasClosedParams, "closed params: Next 16.4's hints 65536 / 131072")
check(!routeTree(NNPrefetchHint.from164(49234)).hasClosedParams && !routeTree(NNPrefetchHint.from164(49250)).hasClosedParams, "no closed params without either hint (16.4)")
// Next 16.5 (PrefetchHint renumbered): ShouldAttemptStaticNavigation 65536 on every node of a static route (the demo's
// `_tree` hints 49234 -> 114770), IsClosedParam 131072, SubtreeHasClosedParams 262144
check(!routeTree(114770).hasClosedParams && !routeTree(114786).hasClosedParams, "16.5: ShouldAttemptStaticNavigation is not a closed param")
check(routeTree(262144 | 114770).hasClosedParams && routeTree(131072 | 49250).hasClosedParams, "16.5: closed params 131072 / 262144")
check(NNPrefetchHint.from164(180306) == 49234 | 262144 && NNPrefetchHint.from164(114786) == 49250 | 131072 && NNPrefetchHint.from164(16386) == 16386,
      "16.4 -> 16.5 numbering: \(NNPrefetchHint.from164(180306)), \(NNPrefetchHint.from164(114786))")
for (version, before) in [("16.4", true), ("16.4.6", true), ("16.4.10", true), ("15.5.0", true), ("16.5.0", false), ("16.5.1-canary.3", false), ("16.6.0-canary.1", false), ("17.0.0", false)] {
    check(NNPrefetchHint.isBefore165(version) == before, "hint numbering of Next \(version): \(before ? "16.4" : "16.5")")
}

// a runtime prefetch from a segment down (NNPrefetcher.Base): its request tree is the `children` chain, so the layouts
// above that segment may have no other slot (app-router-conformance-23; android RoutesTests runs the same vectors)
func tree(_ s: String, _ slots: (String, NNRouteTree)...) -> NNRouteTree {
    NNRouteTree(segment: s, paramType: nil, paramValue: nil, hints: 0, slots: slots.map { .init(key: $0.0, node: $0.1) })
}
let slotted = tree("", ("children", tree("a", ("children", tree("__PAGE__")), ("modal", tree("__DEFAULT__")))))
check(NNSegments.onChildrenChain(slotted, above: 0) && NNSegments.onChildrenChain(slotted, above: 1), "children chain: the root layout's only slot")
check(!NNSegments.onChildrenChain(slotted, above: 2), "children chain: a layout with @modal above the segment")
check(!NNSegments.onChildrenChain(tree("", ("modal", tree("__DEFAULT__"))), above: 1), "children chain: a root without children")
// a segment answer whose route tree carries every level's hints teaches the route (NNRouter learn; Next decodes
// `node.h ?? baseHints`); a level without `h` does not
check(refetchPage.routeTreeHasHints && refetchWhole.routeTreeHasHints, "route tree hints: both refetch answers carry them")
let hintless = String(decoding: try! Data(contentsOf: refetchDir.appendingPathComponent("refetch-page.rsc")), as: UTF8.self)
    .replacingOccurrences(of: "\"h\":49232,", with: "")
check(!(try! Flight.parse(Data(hintless.utf8), moduleMap: nil)).routeTreeHasHints, "route tree hints: a root without `h`")
// NEXT-16.4-ONLY: this check
// the hints read by the deployment's Next (NNBundle sets its module map's `nextVersion`: the manifest's `next`, else 16.4):
// 114786 is IsClosedParam on 16.4, ShouldAttemptStaticNavigation on 16.5
let hinted114786 = Data(hintless.replacingOccurrences(of: "\"s\":\"\",", with: "\"s\":\"\",\"h\":114786,").utf8)
for (version, closed) in [("16.4", true), ("16.4.6", true), ("16.5.0", false), (nil, false)] as [(String?, Bool)] {
    var map = NNModuleMap.empty
    map.nextVersion = version
    let tree = (try! Flight.parse(hinted114786, moduleMap: map)).routeTree
    check(tree?.hasClosedParams == closed, "route tree hints 114786 of a Next \(version ?? "(no deployment)") map: closed \(String(describing: tree?.hasClosedParams))")
}
// the levels a segment answer left out get their subtree hints from the levels below (segment-cache/prefetch-app-shell's
// /with-root-param/pl/posts/126: the server writes 80, 112, 112 where `/_tree` says 82, 114, 114)
func hinted(_ h: Int, _ below: NNRouteTree? = nil) -> NNRouteTree {
    NNRouteTree(segment: "", paramType: nil, paramValue: nil, hints: h, slots: below.map { [.init(key: "children", node: $0)] } ?? [])
}
func chain(_ t: NNRouteTree) -> [Int] { [t.hints] + t.slots.flatMap { chain($0.node) } }
check(chain(hinted(80, hinted(112, hinted(112, hinted(98, hinted(98, hinted(162)))))).withSubtreeHints) == [82, 114, 114, 98, 98, 162], "subtree hints: partial prefetching")
check(chain(hinted(16, hinted(0, hinted(4 | 8192 | 131072))).withSubtreeHints) == [16 | 8 | 8192 | 262144, 8 | 8192 | 262144, 4 | 8192 | 131072], "subtree hints: loading, instant, closed params")
check(chain(hinted(65536, hinted(65536)).withSubtreeHints) == [65536, 65536], "subtree hints: ShouldAttemptStaticNavigation is not propagated")

// a param as a route tree holds it (NNPrefetcher.fits compares this): Next's server writes encodeURIComponent(value), its
// client compares canonicalizeURLPart(urlPart) = encodeURIComponent(decodeURIComponent(part)), per part of a catch-all
// (segment-cache-stage-3-prediction-skeptic §2.1; a malformed escape kept; android RoutesTests runs the same vectors)
for (part, value) in [("1", "1"), ("shirt-1", "shirt-1"), ("a%20b", "a%20b"), ("@alice", "%40alice"), ("c++", "c%2B%2B"), ("a:b", "a%3Ab"), ("2024,05", "2024%2C05"), ("x=y", "x%3Dy"), ("a&b", "a%26b"), ("é", "%C3%A9"), ("caf%C3%A9", "caf%C3%A9"), ("caf%c3%a9", "caf%C3%A9"), ("%E6%97%A5%E6%9C%AC", "%E6%97%A5%E6%9C%AC"), ("日本", "%E6%97%A5%E6%9C%AC"), ("it's", "it's"), ("a%21", "a!"), ("@a/b,c", "%40a/b%2Cc"), ("100%", "100%"), ("%E6%97", "%E6%97")] {
    check(NNRouteTable.canonicalParam(part) == value, "canonical \(part): \(NNRouteTable.canonicalParam(part)), Next's \(value)")
}

// the segment cache's sharing rule (NNClientCache.segmentServes; segment-cache-stage-2-per-segment-skeptic §2.1): a URL
// with no route pattern (a rewrite, an intercepted modal, closed params) knows no param and must not take a segment
// that read one; android RoutesTests runs the same vectors
let np1 = ["id": "1", "?": ""], noPattern = { (route: String) in ["\u{0}url": route] }
for (mine, url, varies, want, what) in [
    (np1, ["id": "1", "?": "x"], Set(["id"]), true, "a pattern URL with the same id (another query it did not read)"),
    (np1, ["id": "2", "?": ""], Set(["id"]), false, "a pattern URL with another id"),
    (noPattern("/alias/1"), noPattern("/alias/2"), Set(["id"]), false, "a rewritten URL from another rewritten URL's segment that read id"),
    (np1, noPattern("/alias/1"), Set(["id"]), false, "a rewritten URL from a pattern URL's segment that read id"),
    (noPattern("/g/photos/1").merging(["\u{0}next": "/g"]) { $1 }, noPattern("/g/photos/2").merging(["\u{0}next": "/g"]) { $1 }, Set(["id"]), false,
     "an intercepted URL from another one's segment"),
    (noPattern("/ws/1"), noPattern("/ws/2"), Set<String>(), true, "a segment that read no param serves any URL"),
    (np1, np1, nil, true, "a pending segment serves its own params"),
    (np1, ["id": "1", "?": "x"], nil, false, "a pending segment only its own params"),
] as [([String: String], [String: String], Set<String>?, Bool, String)] {
    check(NNClientCache.segmentServes(mine, url: url, varies: varies) == want, "segment cache: \(what) -> \(want)")
}

// what a static segment request may depend on, known before its answer (NNClientCache.ownParams; launch-prefetch-fanout):
// its own path's params, never the query nor a param below a layout; android RoutesTests runs the same vectors
for (key, params, want) in [
    ("/_index", ["symbol": "VWRL", "?": ""], [:]),
    ("/!KHRhYnMp", ["symbol": "VWRL", "?": "a=1"], [:]),
    ("/!KHRhYnMp/holdings/$d$symbol/__PAGE__", ["symbol": "VWRL", "?": ""], ["symbol": "VWRL"]),
    ("/$d$lang/blog", ["lang": "en", "slug": "a/b", "?": ""], ["lang": "en"]),
    ("/$d$lang/blog/$c$slug/__PAGE__", ["lang": "en", "slug": "a/b", "?": "q"], ["lang": "en", "slug": "a/b"]),
    ("/conversation/__PAGE__/_head", ["?": "q=1"], [:]),
    ("/conversation/__PAGE__", ["\u{0}url": "/c?q=1", "\u{0}next": "/"], ["\u{0}url": "/c?q=1", "\u{0}next": "/"]),
] as [(String, [String: String], [String: String])] {
    check(NNClientCache.ownParams(key, params, name: { $0 }) == want, "own params of \(key): \(NNClientCache.ownParams(key, params, name: { $0 }))")
}

// a complete page's layouts as their segment's static response would hold them (NNSegments.layoutPart), composed with
// another route's page (Flight.compose): the route as its own segments' answers give it
do {
    func boundary(_ depth: Int, _ name: String?, _ children: [NNNode], slot: String = "children", template: Bool = false) -> NNNode {
        var props: NNObject = ["slot": .string(slot), "depth": .number(Double(depth))]
        if let name { props["segment"] = .string(name) }
        if template { props["template"] = .bool(true) }
        return .element(tag: "nn-segment", key: nil, props: props, children: children)
    }
    func html(_ children: [NNNode]) -> [NNNode] { [.element(tag: "html", key: nil, props: [:], children: children)] }
    func tree(_ page: [NNNode]) -> [NNNode] { html([.text("root"), boundary(1, "(tabs)", [.text("bar"), boundary(2, "__PAGE__", page)])]) }
    func payload(_ tree: [NNNode]) -> NNRoutePayload {
        NNRoutePayload(kind: .navigation, buildId: "b", canonicalUrl: "/", tree: tree, metadata: NNRouteMetadata(), resources: NNRouteResources(), clientModules: [], isComplete: true)
    }
    let home = payload(tree([.text("home")])), hole: [NNNode] = [.pending(chunk: "slot:children")]
    let part = NNSegments.layoutPart(home, depth: 1)
    check(part?.tree == html([.text("root"), boundary(1, "(tabs)", [.text("bar"), boundary(2, nil, hole)])]), "layout part: the (tabs) layout with its slot left out")
    check(NNSegments.layoutPart(home, depth: 0)?.tree == html([.text("root"), boundary(1, nil, hole)]), "layout part: the root layout")
    check(NNSegments.layoutPart(home, depth: 2) == nil, "layout part: a page is none")
    let spine = payload([boundary(1, "(tabs)", [boundary(2, "holdings", [boundary(3, "__PAGE__", [.text("holdings")])])])])
    let composed = part.flatMap { Flight.compose([$0, spine], keys: ["/!KHRhYnMp", "/!KHRhYnMp/holdings/__PAGE__"]) }
    check(composed?.tree == html([.text("root"), boundary(1, "(tabs)", [.text("bar"), boundary(2, "holdings", [boundary(3, "__PAGE__", [.text("holdings")])])])]), "layout part: composed with another route's page")
    check(NNSegments.layoutPart(payload(tree([.suspense(fallback: [], children: [.text("home")])])), depth: 1) == nil, "layout part: none where a loading boundary may be")
    check(NNSegments.layoutPart(payload(tree([.pending(chunk: "x")])), depth: 0) == nil, "layout part: none of a page with holes")
    check(NNSegments.layoutPart(payload(html([boundary(1, "a", [], slot: "modal"), boundary(1, "__PAGE__", [.text("p")])])), depth: 0) == nil, "layout part: none with parallel slots")
    check(NNSegments.layoutPart(payload(html([boundary(1, "__PAGE__", [.text("p")], template: true)])), depth: 0) == nil, "layout part: none around a template.tsx")
}

// route presentation styles (SPEC §10.6a, NNRoutePresentation): the compiler's rules matched by path, links' data
// attributes; android RoutePresentationTests runs the same vectors (route-presentations.json)
if CommandLine.arguments.count > 3, let v = try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[3]))) as? [String: Any],
   let rulesJSON = try? JSONSerialization.data(withJSONObject: v["rules"] ?? []),
   let rules = try? JSONDecoder().decode([NNRoutePresentation.Rule].self, from: rulesJSON) {
    func describe(_ p: NNRoutePresentation?) -> String? {
        guard let p else { return nil }
        var parts = [p.style.rawValue]
        if !p.detents.isEmpty { parts.append(p.detents.joined(separator: ",")) }
        if p.grabber == true { parts.append("grabber") }
        if let r = p.cornerRadius { parts.append("radius \(Int(r))") }
        if p.overInitial { parts.append("overInitial") }
        return parts.joined(separator: " ")
    }
    let savedBase = NNBasePath.app
    NNBasePath.app = ("/shop", false)
    for case let pair as [Any] in v["browser"] as? [Any] ?? [] {
        let route = pair[0] as! String
        let p = NNRoutePresentation.configured(route, rules: rules)
        let actual = p?.browserURL(route, origin: URL(string: "https://example.test"))?.absoluteString
        check(actual == (pair[1] as? String) && p?.browserURL(route, origin: nil) == nil, "browser URL \(route)")
    }
    NNBasePath.app = savedBase
    for case let pair as [Any] in v["routes"] as? [Any] ?? [] {
        let route = pair[0] as! String, want = pair[1] as? String
        let got = describe(NNRoutePresentation.configured(route, rules: rules))
        check(got == want, "route presentation \(route): \(got ?? "nil"), want \(want ?? "nil")")
    }
    for case let pair as [Any] in v["links"] as? [Any] ?? [] {
        var props = NNObject()
        for (k, val) in (pair[0] as! [String: String]).sorted(by: { $0.key < $1.key }) { props[k] = .string(val) }
        let want = pair[1] as? String
        let got: String? = NNRoutePresentation.of(link: props).map { describe($0) ?? "push" }
        check(got == want, "link presentation \(props): \(got ?? "nil"), want \(want ?? "nil")")
    }
    // a link's presentation is its own navigation's only (presentation-on-client-links): a router.push to another path
    // from a handler inside it is a bare push
    for case let t as [Any] in v["leads"] as? [Any] ?? [] {
        let got = NNRoutePresentation.leads(t[0] as? String, to: t[1] as! String)
        check(got == (t[2] as! Bool), "link \(t[0]) leads to \(t[1]): \(got), want \(t[2])")
    }
    check(NNRoutePresentation.isSlot("$nn-present-3") && !NNRoutePresentation.isSlot("modal"), "presented slot names")
} else if CommandLine.arguments.count > 3 {
    check(false, "route-presentations.json unreadable")
}

// universal links (Navigation/NNLinkRules.swift): the cases every twin and src/links share
if CommandLine.arguments.count > 4 {
    let data = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[4]))
    let v = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    let rules = NNLinkRules(v["links"] as? [String: Any])
    check(rules != nil, "universal-links.json: no rules")
    var linkChecks = 0
    for case let c as [Any] in v["cases"] as? [Any] ?? [] {
        let url = c[0] as! String, want = c[1] as? String
        let got: String? = switch URL(string: url).flatMap({ rules?.match($0) }) { case .path(let p)?: p; case .outside?: "outside"; case nil: nil }
        check(got == want, "link \(url): \(got ?? "nil"), want \(want ?? "nil")")
        linkChecks += 1
    }
    check(linkChecks >= 20, "universal-links cases read: \(linkChecks)")
}

// Next Native Go's showcase "View source" links (Dev/NNGoSource.swift): only a path on the showcase's server
if CommandLine.arguments.count > 5 {
    let v = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[5]))) as! [String: Any]
    let server = URL(string: v["server"] as! String)!
    var sourceChecks = 0
    for case let c as [Any] in v["cases"] as! [Any] {
        let source = c[0] as! String, want = c[1] as? String
        let got = NNGoSource.url(source, server: server)?.absoluteString
        check(got == want, "go showcase source '\(source)': \(got ?? "nil"), want \(want ?? "nil")")
        sourceChecks += 1
    }
    check(sourceChecks >= 10, "go-showcase-sources cases read: \(sourceChecks)")
}

// MARK: - prefetch requests around Server Actions (NNActionHold; vela-login-hang §5): none while an action runs, Next's
// 300 ms cooldown after one that revalidated (restarted by the next), none after one that did not; a call that never
// settles holds them 30 s at most (Android RoutesTests.kt, same steps)
do {
    var t = 1.0
    var h = NNActionHold()
    var steps: [String] = []
    func step(_ label: String, _ want: Double) { let got = h.wait(now: t); if abs(got - want) > 1e-9 { steps.append("\(label): \(got), want \(want)") } }
    step("idle", 0)
    h.started(now: t); t += 0.12; step("in flight", -1)
    h.settled(revalidated: true, now: t); step("revalidated, at once", 0.3)
    t += 0.05; h.started(now: t); step("next action of the chain", -1)
    t += 0.4; h.settled(revalidated: true, now: t); t += 0.1; step("second settled 100 ms ago", 0.2)
    t += 0.2; step("after the cooldown", 0)
    h.started(now: t); t += 0.08; h.settled(revalidated: false, now: t); step("an action that did not revalidate", 0)
    h.started(now: t); t += 29.999; step("in flight 29.999 s", -1)
    t += 0.002; step("in flight 30.001 s: no longer held", 0)
    check(steps.isEmpty, "NNActionHold: \(steps.joined(separator: "; "))")
}

// The same request/response vectors and disk transitions as RoutesTests.kt.
do {
    struct Case: Decodable {
        let url: URL?, request: [String: String]?, status: Int?, response: [String: String], seconds: Int, prefetchSeconds: Int?
    }
    let file = fixture.deletingLastPathComponent().appendingPathComponent("launch-cache.json")
    let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
    let origin = URL(string: "https://example.org/")!
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let legacy = dir.appendingPathComponent("last-launch.rsc")
    try Data("nn-last-launch 1\nd\n/\nSample record 482".utf8).write(to: legacy)
    let v2 = dir.appendingPathComponent("public-launch.rsc")
    try Data("nn-last-launch 2\nd\n/\nQuoted extension".utf8).write(to: v2)
    let v3 = dir.appendingPathComponent("public-launch-v3.rsc")
    try Data("nn-last-launch 3\nd\n/\nNo expiry".utf8).write(to: v3)
    let v4 = dir.appendingPathComponent("public-launch-v4.rsc")
    try Data("nn-last-launch 4\nd\n/\n1700000000000 1700000121000\nToo much grace".utf8).write(to: v4)
    let v5 = dir.appendingPathComponent("public-launch-v5.rsc")
    try Data("nn-last-launch 5\nd\n/\n1700000000000 1700000120000\nEnglish".utf8).write(to: v5)
    let cache = NNLaunchCache(directory: dir)
    func offline() -> Data? { cache.read(key: "d", route: "/") }
    check(offline() == nil && !FileManager.default.fileExists(atPath: legacy.path), "upgrade after sign-out")
    check(offline() == nil && !FileManager.default.fileExists(atPath: v2.path), "discard v2 with unverified directives")
    check(offline() == nil && !FileManager.default.fileExists(atPath: v3.path), "discard v3 without expiry")
    let home = Data("public".utf8)
    // Tue, 14 Nov 2023 22:13:20 GMT. Each positive vector gives the exclusive offline deadline.
    let sent = Date(timeIntervalSince1970: 1_700_000_000)
    check(cache.read(key: "d", route: "/", now: sent.addingTimeInterval(3)) == nil &&
          !FileManager.default.fileExists(atPath: v4.path), "discard v4 with unverified deadline")
    check(cache.read(key: "d", route: "/", now: sent.addingTimeInterval(3)) == nil &&
          !FileManager.default.fileExists(atPath: v5.path), "discard fresh v5 with unknown Vary")
    for (i, row) in cases.enumerated() {
        var request = URLRequest(url: row.url ?? origin)
        request.allHTTPHeaderFields = row.request
        let response = HTTPURLResponse(url: origin, statusCode: row.status ?? 200, httpVersion: nil, headerFields: row.response)!
        if let seconds = row.prefetchSeconds {
            let start = Int64(sent.timeIntervalSince1970 * 1000)
            let until = NNLaunchCache.sharedUntil(response, sent: start, prefetch: true)
            check(until == (seconds > 0 ? start + Int64(seconds) * 1000 : nil), "prefetch case \(i) deadline")
        }
        let permit = NNLaunchCache.anonymous(request) ? NNLaunchCache.permit(response, started: cache.begin(now: sent)) : nil
        check((permit != nil) == (row.seconds > 0), "launch cache case \(i) admission")
        guard let permit else { continue }
        cache.save(home, key: "d", route: "/", permit: permit)
        _ = cache.begin() // drain the async write before reopening
        let cold = NNLaunchCache(directory: dir)
        func at(_ seconds: Double) -> Data? { cold.read(key: "d", route: "/", now: sent.addingTimeInterval(seconds)) }
        check(at(-1) == nil && at(0) == home && at(Double(row.seconds) - 0.001) == home &&
              at(Double(row.seconds)) == nil && at(Double(row.seconds) + 10) == nil, "launch cache case \(i) deadline")
    }
    let publicPage = HTTPURLResponse(url: origin, statusCode: 200, httpVersion: nil, headerFields: ["Cache-Control": "public, max-age=120"])!
    cache.save(home, key: "d", route: "/", permit: NNLaunchCache.permit(publicPage, started: cache.begin())!)
    check(offline() == home && cache.read(key: "other", route: "/") == nil && cache.read(key: "d", route: "/x") == nil,
          "only replay public home for the same deployment and route")

    let jar = URLSessionConfiguration.ephemeral.httpCookieStorage!
    let originalFile = NNScriptCookies.file
    NNScriptCookies.file = nil
    NNScriptCookies.onMutation = { cache.invalidate() }
    defer { NNScriptCookies.onMutation = nil; NNScriptCookies.file = originalFile }
    for value in ["sample=A; HttpOnly", "sample=; Max-Age=0; HttpOnly", "sample=B; HttpOnly"] {
        let pending = NNLaunchCache.permit(publicPage, started: cache.begin())!
        let response = HTTPURLResponse(url: origin.appendingPathComponent("flag"), statusCode: 200, httpVersion: nil,
                                       headerFields: ["Set-Cookie": value])!
        jar.setCookies(HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": value], for: origin), for: origin, mainDocumentURL: nil)
        NNScriptCookies.received(response, storage: jar)
        cache.save(Data("late answer".utf8), key: "d", route: "/", permit: pending)
        check(offline() == nil, "cookie mutation invalidates both stored and pending answers: \(value)")
    }
    print("launch cache: \(cases.count) header cases, offline deadlines, upgrade, public replay and cookie changes")
}

if failures.isEmpty {
    print("routing: all checks passed")
} else {
    print("routing: \(failures.count) FAILURES")
    for f in failures { print("  - \(f)") }
    exit(1)
}

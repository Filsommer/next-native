// nda-link-form-details: next/form on the native router, useLinkStatus under a server-rendered <Link> (native reports
// the tap: __nnLinkNavigation), router.bfcacheId, router.prefetch's onInvalidate. MAIN: a client <Form> did nothing in
// JS (the native GET ran), the status stayed idle, bfcacheId was undefined, onInvalidate was never called.
var K = "[project]/app/page.tsx";
var S = { opts: [], prefetches: [] };
var navigate = __nn.navigate, prefetch = __nn.prefetch;
__nn.navigate = function (url, options) { S.opts.push(Object.assign({ url: url }, JSON.parse(options))); return navigate && navigate(url, options); };
__nn.prefetch = function (href, kind) { S.prefetches.push(href + " " + kind); };
function find(root, tag, label) {
  return nn.find(root, function (n) { return n.tag === tag && (label == null || nn.text(n).indexOf(label) >= 0); });
}
function submit(form) { return __nnDispatch(form.id, "onSubmit", "{}"); }
function last() { return S.opts[S.opts.length - 1]; }
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 2 }), 2);
    S.forms = __nnMountIsland(-10, K, "Forms", "{}", 2);
    S.status = __nnMountIsland(-11, K, "Status", "{}", 2);
    S.other = __nnMountIsland(-12, K, "Status", "{}", 2);
    S.bf = __nnMountIsland(-13, K, "Bf", "{}", 2);
    S.bf2 = __nnMountIsland(-14, K, "Bf", "{}", 2);
    nn.check(nn.text(-11) === "idle" && nn.text(-12) === "idle", "idle at first: " + nn.text(-11) + " " + nn.text(-12));
  } },
  { name: "a client Form with a string action: router.replace of the action with the fields as its query", run: function () {
    var form = find(-10, "form", "replace");
    nn.check(form.props.action === "/s" && form.props.$nnLink === true && form.props.prefetch === null && form.props.method == null,
      "the host form: its action, prefetched in view, no method: " + JSON.stringify(form.props));
    nn.check((submit(form) & 4) === 4, "native's GET is prevented");
    var o = last();
    nn.check(o && o.url === "/s?q=c" && o.replace === true && o.scroll === true, "replace /s?q=c: " + JSON.stringify(o));
  } },
  { name: "scroll={false}, the action's own query dropped, prefetch={false}", run: function () {
    var form = find(-10, "form", "keep");
    nn.check(form.props.prefetch === false, "prefetch={false}: " + JSON.stringify(form.props));
    submit(form);
    var o = last();
    nn.check(o && o.url === "/s?q=k&n=2" && o.replace === false && o.scroll === false, "push /s?q=k&n=2 keeping the scroll: " + JSON.stringify(o));
  } },
  { name: "onSubmit's preventDefault keeps the page; a function action is React's", run: function () {
    var n = S.opts.length;
    submit(find(-10, "form", "guarded"));
    nn.check(S.opts.length === n && globalThis.__guarded === 1, "no navigation, onSubmit ran: " + JSON.stringify(S.opts.slice(n)));
    var fn = find(-10, "form", "fn");
    nn.check(typeof fn.props.action !== "string" && fn.props.$nnLink == null, "a function action: no link marker: " + JSON.stringify(fn.props));
  } },
  { name: "useLinkStatus under a server <Link>: native reports the tap with the islands inside it", run: function () {
    S.nav = __nnLinkNavigation([S.status]);
    nn.check(S.nav > 0, "a navigation id: " + S.nav);
  } },
  { name: "(pending until the navigation ends)", run: function () {
    nn.check(nn.text(-11) === "pending" && nn.text(-12) === "idle", "only the tapped link's island: " + nn.text(-11) + " " + nn.text(-12));
    __nnNavigationDone(S.nav);
  } },
  { name: "(idle)", run: function () {
    nn.check(nn.text(-11) === "idle", "idle once native ends it: " + nn.text(-11));
    S.nav2 = __nnLinkNavigation(JSON.stringify([S.other])); // (Android passes JSON)
    nn.check(S.nav2 > S.nav, "ids grow: " + S.nav2);
  } },
  { name: "(a later navigation's end ends it too)", run: function () {
    nn.check(nn.text(-12) === "pending", "pending: " + nn.text(-12));
    __nnNavigationDone(S.nav2 + 5);
  } },
  { name: "(idle again)", run: function () { nn.check(nn.text(-12) === "idle", "idle: " + nn.text(-12)); } },
  { name: "router.bfcacheId: the island mount's (new for a new page's islands, kept while it stays mounted)", run: function () {
    var a = nn.text(-13), b = nn.text(-14);
    nn.check(/^_b_\d+_$/.test(a) && /^_b_\d+_$/.test(b) && a !== b, "ids: " + a + " " + b);
  } },
  { name: "router.prefetch(href, { onInvalidate }): called once when native drops its prefetches", run: function () {
    nn.tap(find(-10, "button", "prefetch"));
    nn.check(S.prefetches.join() === "/a auto", "prefetched: " + S.prefetches.join());
    __nnPrefetchInvalidated();
  } },
  { name: "(invalidated once)", run: function () {
    nn.check(nn.text(-10).indexOf("inv 1") >= 0, "onInvalidate ran: " + nn.text(-10));
    __nnPrefetchInvalidated();
  } },
  { name: "(not again)", run: function () { nn.check(nn.text(-10).indexOf("inv 1") >= 0, "once: " + nn.text(-10)); } },
];

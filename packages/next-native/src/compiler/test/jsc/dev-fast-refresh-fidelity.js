// dev-fast-refresh-fidelity.test.ts: its patches (__patches) applied as the native dev client does (evaluate, then
// __nnHotApply(changed ids)) to a mounted screen with typed text.
var SCREEN = "[project]/app/fr/screen.tsx";
var ACTION_ID = "40" + "c".repeat(40);
var requests = [];
globalThis.__fakeServer = function (requestJSON) {
  var r = JSON.parse(requestJSON);
  requests.push(r);
  if (r.resolve) return { ok: true, result: JSON.stringify({ id: ACTION_ID }) };
  var body = '0:{"a":"$@1","q":"","i":false}\n1:"pong:abc"\n';
  return { ok: true, result: JSON.stringify({ status: 200, rsc: true, body: body }) };
};
function apply(name) {
  var p = __patches[name];
  (0, eval)(p.code);
  return JSON.parse(__nnHotApply(JSON.stringify(p.modules)));
}
function input() { return nn.find(-1, function (n) { return n.tag === "input"; }); }
function shows(what, re) { nn.check(re.test(nn.text(-1)), what + ": " + JSON.stringify(nn.text(-1))); }

globalThis.__scenario = [
  { name: "mount the screen and type abc", run: function () {
    __nnMountIsland(-1, SCREEN, "default", "{}", 1);
    var el = input();
    __test.setValue(el.id, "abc");
    nn.check(__nnDispatch(el.id, "onChange", "{}") === 1, "onChange handled");
    shows("typed", /^Label Name.*typed=abc thing=one pong=$/);
  } },
  { name: "(1) save the helper of a \"use client\" module exporting a component and functions", run: function () {
    var r = apply("helper");
    nn.check(r.status === "ok", "applies in place, no reload (as Chrome's Fast Refresh): " + JSON.stringify(r));
    shows("new label, typed text kept", /^Your Name.*typed=abc thing=one/);
    var key = "[project]/components/field.tsx";
    nn.check(!globalThis.__nnRegistry[key] || globalThis.__nnRegistry[key]().fieldLabel("x") === "Your x", "the registry loads the new field.tsx");
  } },
  { name: "(2) the save that fixes an unresolved import applies as a patch", run: function () {
    var r = apply("import fixed");
    nn.check(r.status === "ok", "the fix applies: " + JSON.stringify(r));
    shows("typed text kept across the failed build", /^Your Name.*typed=abc thing=one/);
  } },
  { name: "(3) a first Server Action added mid-session", run: function () {
    var r = apply("first action");
    nn.check(r.status === "ok", "applies (no SyntaxError): " + JSON.stringify(r));
    shows("typed text kept", /typed=abc thing=one pong=ping$/);
    nn.tap(nn.byText(-1, "ping"));
  } },
  { name: "(settled)", run: function () {} },
  { name: "(settled)", run: function () {} },
  { name: "the action ran through the dev resolve", run: function () {
    nn.check(requests.length === 2 && requests[0].resolve === "[project]/app/fr/actions.ts#ping" && requests[1].id === ACTION_ID,
      "resolve by key, then the call: " + JSON.stringify(requests).slice(0, 300));
    shows("its result rendered", /typed=abc thing=one pong=pong:abcping$/);
  } },
];

// A native module's events (iOS / Android NNModuleEvents.emit; SPEC §4.9.1): native calls __nnWebEvent("module",
// {type, detail}) and web/window.js fires a CustomEvent of that type on window, detail the JSON value.
var S = { got: [] };
globalThis.__scenario = [
  {
    name: "a module event is a CustomEvent on window",
    run() {
      var on = function (e) { S.got.push(e); };
      window.addEventListener("acme:hello", on);
      __nnWebEvent("module", JSON.stringify({ detail: { a: 1, b: [true, null, "x"] }, type: "acme:hello" }));
      __nnWebEvent("module", JSON.stringify({ detail: null, type: "acme:other" })); // nobody listens: nothing happens
      window.removeEventListener("acme:hello", on);
      __nnWebEvent("module", JSON.stringify({ detail: 2, type: "acme:hello" }));
      nn.check(S.got.length === 1, "one event for one listener, none after removal: " + S.got.length);
      var e = S.got[0];
      nn.check(e instanceof CustomEvent && e.type === "acme:hello" && e.target === window && e.isTrusted === false,
        "a CustomEvent of the module's type at window: " + [e && e.type, e instanceof CustomEvent]);
      nn.check(JSON.stringify(e.detail) === '{"a":1,"b":[true,null,"x"]}', "detail is the JSON value: " + JSON.stringify(e.detail));
    },
  },
];

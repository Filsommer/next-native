// Window events and localStorage across a page's JS contexts (src/runtime/window-events.js; island-window-events), the
// native half: a web island page's event (__nnWebEvent "island") and localStorage write ("storage", after the shell
// stored it) reach native listeners; native's own window events go to the pages (__nnWeb.windowEvent), once, and not
// the ones that came from a page, the runtime's or other classes'.
var S = { sent: [], warned: [] };
globalThis.__scenario = [
  {
    name: "an island's CustomEvent / Event reaches native window listeners, and is not sent back",
    run() {
      __nnWeb.windowEvent = function (json) { S.sent.push(JSON.parse(json)); };
      var got = [];
      var on = function (e) { got.push(e); };
      window.addEventListener("cookie-consent-update", on);
      window.addEventListener("plain", on);
      __nnWebEvent("island", JSON.stringify({ type: "cookie-consent-update", bubbles: false, cancelable: false, custom: true, detail: { functional: true, list: [1, "a", null] } }));
      __nnWebEvent("island", JSON.stringify({ type: "plain", bubbles: true, cancelable: true }));
      nn.check(got.length === 2, "two events: " + got.length);
      var c = got[0], p = got[1];
      nn.check(c instanceof CustomEvent && c.type === "cookie-consent-update" && c.target === window && JSON.stringify(c.detail) === '{"functional":true,"list":[1,"a",null]}',
        "a CustomEvent with the detail: " + [c && c.type, JSON.stringify(c && c.detail)]);
      nn.check(p instanceof Event && !(p instanceof CustomEvent) && p.bubbles && p.cancelable, "a plain Event with its flags");
      nn.check(S.sent.length === 0, "nothing echoed to the pages: " + JSON.stringify(S.sent));
      // a listener re-dispatching the event it got (the same object) does not send it either
      window.removeEventListener("plain", on);
      window.dispatchEvent(c);
      nn.check(S.sent.length === 0, "an arrived event dispatched again stays here: " + JSON.stringify(S.sent));
      window.removeEventListener("cookie-consent-update", on);
    },
  },
  {
    name: "native window events go to the pages: the app's Event / CustomEvent only, in order",
    run() {
      S.sent = [];
      var heard = 0;
      var count = function () { heard++; };
      window.addEventListener("a", count);
      window.dispatchEvent(new CustomEvent("a", { detail: "first" }));
      dispatchEvent(new Event("b"));
      window.dispatchEvent(new CustomEvent("c", { detail: { n: 2, when: "later" } }));
      nn.check(heard === 1, "native listeners still get it: " + heard);
      nn.check(JSON.stringify(S.sent.map(function (m) { return [m.type, m.custom === true, m.detail]; })) === '[["a",true,"first"],["b",false,null],["c",true,{"n":2,"when":"later"}]]',
        "sent in order: " + JSON.stringify(S.sent));
      S.sent = [];
      // what stays: browser-fired types, other classes, another target, trusted events, a detail JSON cannot carry
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("popstate"));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      window.dispatchEvent(new StorageEvent("local-storage", { key: "k" })); // usehooks-ts' own event
      new EventTarget().dispatchEvent(new CustomEvent("a"));
      var cyclic = {}; cyclic.self = cyclic;
      var warn = console.warn;
      console.warn = function (m) { S.warned.push(String(m)); };
      try { window.dispatchEvent(new CustomEvent("cyclic", { detail: cyclic })); } finally { console.warn = warn; }
      window.removeEventListener("a", count);
      nn.check(S.sent.length === 0, "none of those sent: " + JSON.stringify(S.sent));
      nn.check(S.warned.length === 1 && S.warned[0].indexOf('the "cyclic" event stays in this context') >= 0, "the cyclic detail warns: " + S.warned);
    },
  },
  {
    name: "an island's localStorage write: native reads the new value and gets a storage event",
    run() {
      localStorage.setItem("cookie-consent", "necessary"); // loaded natively before the write
      var events = [];
      window.addEventListener("storage", function (e) { events.push(e); });
      // the shell stored it in native's store first (NNWebHost.pageWroteStorage), then tells JS
      __nnWeb.storageSet("local", "cookie-consent", "all");
      __nnWebEvent("storage", JSON.stringify({ key: "cookie-consent", oldValue: "necessary", newValue: "all" }));
      nn.check(localStorage.getItem("cookie-consent") === "all", "native reads the island's value: " + localStorage.getItem("cookie-consent"));
      var e = events[0];
      nn.check(events.length === 1 && e instanceof StorageEvent && e.key === "cookie-consent" && e.oldValue === "necessary" && e.newValue === "all" && e.storageArea === localStorage,
        "one StorageEvent: " + [events.length, e && e.key, e && e.oldValue, e && e.newValue]);
      __nnWebEvent("storage", JSON.stringify({ key: "cookie-consent", oldValue: "all", newValue: null }));
      nn.check(localStorage.getItem("cookie-consent") === null && localStorage.length === 0, "a removal: " + localStorage.getItem("cookie-consent"));
      localStorage.setItem("x", "1");
      __nnWebEvent("storage", JSON.stringify({ key: null, oldValue: null, newValue: null }));
      nn.check(localStorage.length === 0 && events.length === 3 && events[2].key === null, "clear(): " + [localStorage.length, events.length]);
      nn.check(S.sent.length === 0, "no storage event goes back as a window event: " + JSON.stringify(S.sent));
    },
  },
  {
    // one tab in Chrome: native client components and the islands share one sessionStorage (edge-logged-in)
    name: "an island's sessionStorage write: native reads the new value, with no storage event (one document in Chrome)",
    run() {
      sessionStorage.setItem("wizard-step", "1"); // loaded natively before the write
      var events = [];
      var on = function (e) { events.push(e); };
      window.addEventListener("storage", on);
      // the shell stored it in the session area first (NNWebIslands.pageWroteSession), then tells JS
      __nnWeb.storageSet("session", "edge-phone-continue", "1");
      __nnWebEvent("storage", JSON.stringify({ area: "session", key: "edge-phone-continue", oldValue: null, newValue: "1" }));
      nn.check(sessionStorage.getItem("edge-phone-continue") === "1", "native reads the island's value: " + sessionStorage.getItem("edge-phone-continue"));
      nn.check(localStorage.getItem("edge-phone-continue") === null, "not localStorage's");
      __nnWebEvent("storage", JSON.stringify({ area: "session", key: null, oldValue: null, newValue: null }));
      nn.check(sessionStorage.length === 0, "clear(): " + sessionStorage.length);
      window.removeEventListener("storage", on);
      nn.check(events.length === 0, "no storage event: " + events.length);
      nn.check(S.sent.length === 0, "nothing goes back as a window event: " + JSON.stringify(S.sent));
    },
  },
  {
    name: "the Vela consent shape: the banner island's write then event; the native provider reads consent in its listener",
    run() {
      var consents = [];
      var apply = function () { consents.push(localStorage.getItem("cookie-consent") === "all"); if (consents[consents.length - 1]) window.clarity = window.clarity || function () {}; };
      apply(); // its effect at mount: no consent yet
      window.addEventListener("cookie-consent-update", apply);
      __nnWeb.storageSet("local", "cookie-consent", "all");
      __nnWebEvent("storage", JSON.stringify({ key: "cookie-consent", oldValue: null, newValue: "all" }));
      __nnWebEvent("island", JSON.stringify({ type: "cookie-consent-update", bubbles: false, cancelable: false, custom: true, detail: "all" }));
      window.removeEventListener("cookie-consent-update", apply);
      nn.check(JSON.stringify(consents) === "[false,true]" && typeof window.clarity === "function", "consent applied in the same session: " + JSON.stringify(consents));
      nn.check(S.sent.length === 0, "no loop: " + JSON.stringify(S.sent));
    },
  },
];

// The island page's half of ../window-events.js: the app's window events and localStorage writes here go to native as
// {type: "event", event} and {type: "storage", key, oldValue, newValue} (key null: clear()); the shell dispatches them
// in native JS (and an event in the other pages: they share this page's storage, so they get the browser's own
// `storage` event). Native's come back as __nnWebIsland.event(json) and .storage(json {key, value}) (island.js).
// sessionStorage: Chrome has one per tab, for every script of the page; each web island here has a page of its own
// (WebKit / Chromium copy the opener's at window.open, then they part), so the writes go to native as
// {type: "storage", area: "session", …, n} (n: this page's write count) and native, the app's one area, orders them:
// every change it takes goes to every ready page as __nnWebIsland.session(json {key, value}) (key null: clear()), to the
// writer with own: n. No storage event (one document in Chrome). A page keeps its writes native has not taken yet: a
// change to a key it wrote since (or any change while its clear() is on the way) is older in native's order and not
// applied, so a page always reads what it wrote last and every copy ends as native's (edge-logged-in-fix; replacing the
// copy with the whole area dropped a page's unconfirmed write and its named properties). When the page is ready native
// sends the whole area (json [[key, value], …]) for the copy it got at window.open.
// A write through a named property (`localStorage.consent = "all"`) is not seen: it stays in this page.
import { incoming, outgoing } from "../window-events.js";

export function watchWindowEvents(post, log) {
  const dispatch = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (e) {
    const target = this ?? window; // a bare dispatchEvent(e): this module is strict (native's web/window.js does the same)
    const m = target === window ? outgoing(e, Event, CustomEvent, (w) => log(2, w)) : null;
    if (m) post({ type: "event", event: m });
    return dispatch.call(target, e);
  };
  let applying = false; // native's write going in: not sent back
  let written = 0, clearing = 0; // sessionStorage: this page's writes; its clear() native has not taken yet
  const pending = new Map(); // key → this page's last write to it native has not taken yet
  const mine = (key) => clearing !== 0 || pending.has(key);
  for (const name of ["setItem", "removeItem", "clear"]) {
    const original = Storage.prototype[name];
    Storage.prototype[name] = function (...args) {
      const session = this === sessionStorage;
      if (applying || (this !== localStorage && !session)) return original.apply(this, args);
      const key = name === "clear" ? null : String(args[0]);
      const before = key === null ? this.length : this.getItem(key);
      const result = original.apply(this, args);
      const after = key === null ? 0 : this.getItem(key);
      if (before === after) return result;
      const m = { type: "storage", key, oldValue: key === null ? null : before, newValue: key === null ? null : after };
      if (session) {
        m.area = "session";
        m.n = ++written;
        if (key === null) { clearing = m.n; pending.clear(); } else pending.set(key, m.n);
      }
      post(m);
      return result;
    };
  }
  return {
    event: (json) => { dispatch.call(window, incoming(JSON.parse(json), Event, CustomEvent)); },
    storage(json) {
      const { key, value } = JSON.parse(json);
      const oldValue = key === null ? null : localStorage.getItem(key);
      if (key === null ? !localStorage.length : oldValue === value) return;
      applying = true;
      try { key === null ? localStorage.clear() : value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } finally { applying = false; }
      dispatch.call(window, new StorageEvent("storage", { key, oldValue, newValue: value, url: location.href, storageArea: localStorage }));
    },
    session(json) {
      const m = JSON.parse(json);
      const ss = sessionStorage;
      applying = true;
      try {
        if (Array.isArray(m)) { // the whole area: the page is ready
          const area = new Map(m);
          for (let i = ss.length - 1; i >= 0; i--) { const k = ss.key(i); if (!area.has(k) && !mine(k)) ss.removeItem(k); }
          for (const [k, v] of area) if (!mine(k)) ss.setItem(k, v);
        } else if (m.own) { // native took this page's write
          if (m.key === null ? clearing === m.own : pending.get(m.key) === m.own) m.key === null ? (clearing = 0) : pending.delete(m.key);
        } else if (m.key === null) {
          if (!clearing) for (let i = ss.length - 1; i >= 0; i--) { const k = ss.key(i); if (!pending.has(k)) ss.removeItem(k); }
        } else if (!mine(m.key)) m.value === null ? ss.removeItem(m.key) : ss.setItem(m.key, m.value);
      } finally { applying = false; }
    },
  };
}

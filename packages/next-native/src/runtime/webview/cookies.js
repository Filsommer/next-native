// document.cookie in a web island page is the app's, as a native island's (web/document.js): the runtime's store
// (HTTPCookieStorage.shared / NNCookieJar) that fetch(), route requests and the page's own requests use, for the server
// origin's root, HttpOnly cookies never in it. The page's own jar (nn-web://app on iOS has none; appassets on Android
// its WebView's) is not used. Reads are synchronous and the bridge is not, so the page keeps a copy: native seeds it
// when the page is ready and sends it again when the store changes (a response's Set-Cookie, a native island's write, an
// expiry) and after each of this page's writes, `__nnWebIsland.cookies(value, seq)`. A write applies to the copy at
// once (its name=value, or its removal by Max-Age/Expires) and goes to native as {type: "cookie", value, seq}, which
// stores it with a script cookie's checks (Domain, Path, Secure, SameSite, the prefixes, never HttpOnly nor replacing
// one); native's answer to the page's latest write is the copy then. What can be stale: a write native refuses or
// scopes elsewhere (Domain, Path, HttpOnly) shows until that answer (one main-thread hop); a store change until it
// is sent. Only this page's document (other documents and every frame keep their own). An app without a server
// (serverUrl null) has no store a page could share: native's seed is null and the page keeps its own jar, as before.

let sent = 0; // this page's writes; native's answer to the last one, or a change while none waits, is the copy
let answered = 0;

/** A write native has not answered yet: Android's shell reads its jar for the page's requests on Chromium's threads, so
 *  bodies.js has a GET/HEAD wait for it (the write goes over the port, the request does not; iOS takes both on main). */
export const cookiesPending = () => answered < sent;

export function watchCookies(post) {
  const own = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  let copy = "";
  Object.defineProperty(Document.prototype, "cookie", {
    configurable: true,
    enumerable: true,
    get() { return this === document ? copy : own.get.call(this); },
    set(value) {
      if (this !== document) return own.set.call(this, value);
      value = String(value);
      copy = written(copy, value);
      post({ type: "cookie", value, seq: ++sent });
    },
  });
  return (value, seq) => {
    if (value === null) { answered = sent; return void Object.defineProperty(Document.prototype, "cookie", own); } // no server: its own jar
    if (seq) answered = seq;
    if (seq ? seq === sent : answered === sent) copy = value;
  };
}

/** The copy after `document.cookie = value` (RFC 6265 §5.2's name and value; the store has the last word). */
function written(copy, value) {
  const [pair, ...attributes] = value.split(";");
  const eq = pair.indexOf("=");
  const name = eq < 0 ? "" : pair.slice(0, eq).trim(), item = eq < 0 ? pair.trim() : name + "=" + pair.slice(eq + 1).trim();
  if (!item) return copy;
  let gone = false;
  for (const a of attributes) {
    const i = a.indexOf("="), key = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase(), v = i < 0 ? "" : a.slice(i + 1).trim();
    if (key === "httponly") return copy; // never from script
    if (key === "path" && v !== "" && v !== "/") return copy; // not the root's: native's answer says
    if (key === "max-age" && /^-?\d+$/.test(v)) gone = Number(v) <= 0;
    else if (key === "expires" && !attributes.some((b) => /^\s*max-age\s*=/i.test(b)) && Date.parse(v) <= Date.now()) gone = true;
  }
  const items = copy ? copy.split("; ") : [];
  const at = items.findIndex((c) => (c.includes("=") ? c.slice(0, c.indexOf("=")) : "") === name);
  if (gone) { if (at >= 0) items.splice(at, 1); }
  else if (at >= 0) items[at] = item;
  else items.push(item);
  return items.join("; ");
}

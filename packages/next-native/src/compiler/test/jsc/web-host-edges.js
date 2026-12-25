// Small web-host edges of the iOS natives vs Chrome 157 (tpcr-ios-web-island-network; twin-parity-code-read JS-1's
// sniffing half, JS-13, JS-19, JS-22): setTimeout with a delay outside WebIDL's long (Infinity, 2^31: ToInt32 -> 0, fires
// at once), a text/plain stream read as it comes, a credentials: "omit" fetch storing no cookie, no "=v" for a nameless
// cookie in document.cookie. Server: web-server.mjs.
var S = {};
var check = nn.check;
globalThis.__scenario = [
  {
    name: "timers outside long fire at once",
    drain: 400, // a timer that never fires keeps the drain busy: look after a window
    run() {
      S.t0 = Date.now();
      S.fired = [];
      setTimeout(function () { S.fired.push("Infinity"); }, Infinity);
      setTimeout(function () { S.fired.push("2^31"); }, Math.pow(2, 31));
      setTimeout(function () { S.fired.push("-Infinity"); }, -Infinity);
      setTimeout(function () { S.fired.push("NaN"); }, NaN);
      setTimeout(function () { S.fired.push("1e3"); }, 1000); // stays pending past the window (the drain above)
    },
  },
  {
    name: "timers checked",
    run() {
      var got = S.fired.slice().sort().join();
      check(got === "-Infinity,2^31,Infinity,NaN", "setTimeout(fn, Infinity / 2^31 / -Infinity / NaN) fire in the first turn, 1000 ms not yet: " + got);
    },
  },
  {
    name: "a text/plain stream as it comes",
    run() {
      S.plain = { reads: [], error: null };
      var t0 = Date.now();
      fetch("/stream-plain").then(function (r) {
        S.plain.head = Date.now() - t0;
        var reader = r.body.getReader();
        var pump = function () {
          return reader.read().then(function (x) {
            if (x.done) return;
            S.plain.reads.push(Date.now() - t0);
            return pump();
          });
        };
        return pump();
      }).catch(function (e) { S.plain.error = String(e); });
    },
  },
  {
    name: "text/plain stream checked",
    run() {
      // four chunks 150 ms apart: Chrome 157 reads them as they come; CFNetwork's sniffing held the whole 27 bytes back
      // the event is the number of reads (held back: one read); no wall-clock bound (head 329-370 ms at load 590-900)
      check(S.plain.reads.length >= 3, "a text/plain body streams (no 512-byte sniff hold): head " + S.plain.head + " ms, reads at " + S.plain.reads.join() + (S.plain.error ? " " + S.plain.error : ""));
    },
  },
  {
    name: "credentials omit stores no cookie",
    run() {
      S.omit = null;
      fetch("/set-secure", { credentials: "omit" }).then(function () { return fetch("/cookie"); }).then(function (r) { return r.json(); })
        .then(function (j) { S.omit = j.cookie; }, function (e) { S.omit = "failed " + e; });
    },
  },
  {
    name: "credentials omit checked; a nameless cookie",
    run() {
      check(S.omit === null || !/nn-sec|nn-plain/.test(S.omit), "a credentials: omit response's Set-Cookie (Secure or not) is not stored: " + S.omit);
      S.bare = null;
      fetch("/set-nameless").then(function () { S.bare = __nnDocument.cookie; }, function (e) { S.bare = "failed " + e; });
    },
  },
  {
    name: "nameless cookie checked",
    run() {
      // JS-13 said iOS reads a nameless cookie as "=v": it never holds one (Foundation's HTTPCookie refuses an empty
      // name, from a header and from document.cookie alike; Chrome and Android keep it: docs/LIMITS.md)
      __nnDocument.cookie = "nn-script-bare; path=/";
      __nnDocument.cookie = "=nn-script-eq; path=/";
      var all = (S.bare || "") + "; " + __nnDocument.cookie;
      check(!/(^|; )=nn-/.test(all), "no nameless cookie reads as \"=v\": " + all);
    },
  },
];

// The document's boot scripts in a web island's page (runtime-script-ui): the inline head / body scripts and next/script's
// beforeInteractive ones the islands' JS context ran at its boot (islands.js bootScripts, sent as the props' `$nnBoot`),
// run once per page, in their order, before the island's first render, as Chrome runs them before it hydrates the page's
// client components (Next's app-bootstrap loadScriptsInSequence). In Chrome every client component shares the one
// realm those scripts set up; natively a web island's code runs in its page, so what they install for the page's own
// code is there too: a bot-protection SDK's fetch / XMLHttpRequest hook, the challenge UI it builds in <body> (a fixed
// box and an iframe: the page's overlays, overlays.js), a polyfill. Each is a real <script> element in <head>: inline
// text runs as the element is inserted; a src loads (from the app's origin, or another one) and the next waits for it;
// one that fails to load stops the rest (Next: one .catch after the sequence), then the island renders.
function scriptName(src) {
  if (/^\/(?![\\/])/.test(src)) return src.split(/[?#]/, 1)[0];
  try {
    const url = new URL(src, document.baseURI);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.origin + url.pathname;
    }
    return url.protocol;
  } catch { return "(invalid URL)"; }
}

// A mount can finish synchronously (inline scripts or none). Only the completion
// requests the first render, with the newest props received while loading.
export function renderAfterBoot(render, log, onWait) {
  let state = "new", last;
  return (json = last) => {
    last = json;
    if (state === "ready") return render(json);
    if (state === "loading") return;
    const items = JSON.parse("{" + json.slice(json.lastIndexOf('"$nnRoute":'))).$nnBoot;
    state = "loading";
    runBootScripts(Array.isArray(items) ? items : [], () => {
      state = "ready";
      render(last);
    }, log, onWait);
  };
}

export function runBootScripts(items, done, log, onWait) {
  let i = 0;
  // One wait per page, even when several sources load in sequence. The host
  // keeps the indicator local to this island until its first render.
  let wait;
  const finish = () => {
    if (wait !== undefined) clearTimeout(wait);
    done();
  };
  const next = () => {
    while (i < items.length) {
      const { attrs = {}, text = "" } = items[i++];
      const s = document.createElement("script");
      for (const [name, value] of Object.entries(attrs)) {
        if (value === false || value == null) continue;
        try { s.setAttribute(name, value === true ? "" : String(value)); } catch {} // (a name the DOM refuses)
      }
      if (!attrs.src) { s.text = text; document.head.appendChild(s); continue; }
      s.async = false;
      if (onWait && wait === undefined) wait = setTimeout(onWait, 1500);
      // Only a browser load or error can settle the script. It may install a required
      // hook, so a slow request must not let the island start out of order.
      const notice = process.env.NODE_ENV !== "production" ? setTimeout(() => {
        log(2, "next-native: web island still waiting for " + scriptName(attrs.src) + " after 3 s. Check the beforeInteractive request.");
      }, 3000) : undefined;
      s.onload = () => { if (notice !== undefined) clearTimeout(notice); next(); };
      s.onerror = () => {
        if (notice !== undefined) clearTimeout(notice);
        log(2, "next-native: the boot script " + scriptName(attrs.src) + " did not load in this web island. Later scripts do not run.");
        finish();
      };
      document.head.appendChild(s);
      return;
    }
    finish();
  };
  next();
}

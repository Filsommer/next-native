// Close requests of a web island's page (island.js): what Android's Back closes in it, as Chrome on Android sends Back
// to the page as a close request (HTML "close requests": the newest of the page's open dialogs whose closedby state
// takes close requests, open auto popovers and active CloseWatchers; none: Back goes on to history). The page tells
// native whether it has one ({type: "closeable", on}) so the shell's Back decides at once; native then calls
// `__nnWebIsland.closeRequest()`, and when that answers false (an element removed while open fires no event; it is
// dropped here) Back goes on (NNWebIslandView.closeRequest). A WebView has the platform pieces (CloseWatcher, dialogs,
// popovers) but no Back of its own: on MAIN the app's Back never reached the page (a UI SDK dialog stayed open and the
// app closed). Radix makes none of them (its islands never report); Base UI's Drawer makes a CloseWatcher on Android,
// so Back closes it as in Chrome on Android (ui-sdk-compat §2.4).
export function watchClosers(post) {
  const open = []; // newest last: dialog / popover elements and CloseWatchers
  let last = false;
  // a dialog's closedby state (HTML): the attribute's any / closerequest / none, else closerequest when modal, none
  // when not (Chrome: Back leaves a page whose modal dialog says none, and closes a non-modal one that says any)
  const closedBy = (d) => {
    const a = (d.getAttribute("closedby") || "").toLowerCase();
    return a === "any" || a === "closerequest" || a === "none" ? a : d.matches(":modal") ? "closerequest" : "none";
  };
  const takes = (x) => !(x instanceof Element) || (x.isConnected && (x.localName !== "dialog" || closedBy(x) !== "none"));
  const changed = () => {
    for (let i = open.length - 1; i >= 0; i--) if (open[i] instanceof Element && !open[i].isConnected) open.splice(i, 1);
    const on = open.some(takes);
    if (on !== last) post({ type: "closeable", on: (last = on) });
  };
  const drop = (x) => {
    const i = open.indexOf(x);
    if (i >= 0) open.splice(i, 1);
    changed();
  };
  const tracked = (el) => el.localName === "dialog" || el.matches("[popover]:not([popover='manual'], [popover='hint'])");
  // `toggle` fires on popovers and dialogs (a task after they open or close)
  addEventListener("toggle", (e) => {
    const el = e.target;
    if (!(el instanceof Element)) return;
    if (e.newState === "open" && tracked(el)) { if (!open.includes(el)) open.push(el); changed(); }
    else if (e.newState === "closed") drop(el);
  }, true);
  // a dialog closed by `close()` before its toggle task ran
  addEventListener("close", (e) => { if (e.target instanceof Element) drop(e.target); }, true);
  const Native = window.CloseWatcher;
  if (typeof Native === "function") {
    window.CloseWatcher = class CloseWatcher extends Native {
      constructor(options) {
        super(options);
        if (options?.signal?.aborted) return;
        open.push(this);
        changed();
        this.addEventListener("close", () => drop(this));
        options?.signal?.addEventListener("abort", () => drop(this));
      }
      destroy() { drop(this); super.destroy(); }
      close() { drop(this); super.close(); }
    };
  }
  // Back: the newest one that takes close requests gets one; false when there was none (Back goes on)
  return () => {
    changed();
    const x = open.findLast(takes);
    if (!x) return false;
    if (typeof Native === "function" && x instanceof Native) x.requestClose();
    else if (x.localName === "dialog") typeof x.requestClose === "function" ? x.requestClose() : x.close();
    else x.hidePopover();
    return true;
  };
}

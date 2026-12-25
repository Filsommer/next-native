// A blob URL only works in this document. Start reading it at the click (the
// caller may immediately revoke it) and give the native download link the bytes.
export function watchDownloads(save) {
  function download(event) {
    const link = event.target?.closest?.("a[download]");
    if (event.defaultPrevented || link?.protocol !== "blob:") return;
    // Capture sees even a non-bubbling or stopped click. Let the app cancel
    // first, including its window listeners registered after watchDownloads.
    const path = event.composedPath();
    let claimed = false;
    const claim = e => {
      if (e !== event || e.defaultPrevented) return;
      if (e.bubbles && !e.cancelBubble && e.currentTarget !== path.at(-1)) return;
      claimed = true;
      e.preventDefault();
    };
    for (const node of path) node.addEventListener("click", claim);
    const name = link.download;
    fetch(link.href).finally(() => {
      for (const node of path) node.removeEventListener("click", claim);
    }).then(async r => {
      // stopImmediatePropagation can also skip claim. Only cancellation
      // by the app should suppress the native sheet.
      if (!claimed && event.defaultPrevented) return;
      const blob = await r.blob();
      const reader = new FileReader();
      reader.onload = () => save(reader.result, name).catch(console.error);
      reader.onerror = () => console.error("next-native: could not read download");
      reader.readAsDataURL(blob);
    }).catch(console.error);
  }
  addEventListener("click", download, true);
  // FileSaver-style code dispatches a non-bubbling MouseEvent on a detached
  // anchor. Capture there too since the event never reaches the window.
  const a = HTMLAnchorElement.prototype;
  for (const method of ["click", "dispatchEvent"]) {
    const original = a[method];
    a[method] = function (...args) {
      if (this.isConnected || this.protocol !== "blob:" || !this.hasAttribute("download")
        || (method === "dispatchEvent" && args[0]?.type !== "click")) return original.apply(this, args);
      this.addEventListener("click", download, true);
      try { return original.apply(this, args); }
      finally { this.removeEventListener("click", download, true); }
    };
  }
}

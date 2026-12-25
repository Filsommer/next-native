// Android WebView has no PDF plugin. Keep the renderer's document generation and
// iframe box, but paint visible pages of its Blob inside the frame.
import { createElement as h, Fragment, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

function Sheet({ pdf, number, zoom, failed }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    let task, page, visible = false, disposed = false;
    const clear = () => {
      task?.cancel();
      task = undefined;
      canvas.width = canvas.height = 0;
    };
    const draw = () => {
      if (!visible || !page || !canvas.clientWidth) return;
      clear();
      const base = page.getViewport({ scale: 1 });
      // Bound backing store even for unusually large pages or high device scale.
      const scale = Math.min(canvas.clientWidth * window.devicePixelRatio / base.width,
        2560 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      task = page.render({ canvas, viewport });
      task.promise.catch(e => { if (!disposed && e.name !== "RenderingCancelledException") failed(true); });
    };
    const size = new ResizeObserver(draw);
    const observer = new window.IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) draw();
      else clear();
    }, { root: canvas.parentElement });
    pdf.getPage(number).then(p => {
      if (disposed) return;
      page = p;
      const { width, height } = page.getViewport({ scale: 1 });
      canvas.style.aspectRatio = width + " / " + height;
      size.observe(canvas);
      observer.observe(canvas);
    }).catch(() => { if (!disposed) failed(true); });
    return () => {
      disposed = true;
      observer.disconnect();
      size.disconnect();
      clear();
    };
  }, [pdf, number, failed]);
  return h("canvas", {
    ref, "aria-label": "Page " + number,
    style: { display: "block", width: zoom + "%", aspectRatio: "1 / 1.414", marginBottom: 6, background: "white" },
  });
}

function Pages({ blob, toolbar }) {
  const [pdf, setPdf] = useState(null);
  const [zoom, setZoom] = useState(100);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false, task;
    async function open() {
      const src = new URL("/__nn/web/assets/pdf.min.mjs", location.href).href;
      const lib = await import(src);
      const data = await blob.arrayBuffer();
      if (disposed) return;
      lib.GlobalWorkerOptions.workerSrc = "/__nn/web/assets/pdf.worker.min.mjs";
      task = lib.getDocument({ data, isEvalSupported: false });
      const doc = await task.promise;
      if (!disposed) setPdf(doc);
    }
    open().catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; task?.destroy(); };
  }, [blob]);
  if (failed) return h("p", { role: "alert" }, "Could not display PDF");
  if (!pdf) return h("p", null, "Loading PDF…");
  const button = (label, text, step, limit) => h("button", {
    "aria-label": label, disabled: zoom === limit, onClick: () => setZoom(zoom + step), style: { width: 44, height: 34 },
  }, text);
  const bar = toolbar && h("div", {
    style: { display: "flex", alignItems: "center", justifyContent: "space-around", padding: 4 },
  }, button("Zoom out", "−", -25, 100),
  zoom + "% · " + pdf.numPages + (pdf.numPages === 1 ? " page" : " pages"),
  button("Zoom in", "+", 25, 300));
  const sheets = Array.from({ length: pdf.numPages }, (_, i) =>
    h(Sheet, { key: i, pdf, number: i + 1, zoom, failed: setFailed }));
  return h("div", {
    style: { position: "fixed", inset: 0, display: "flex", flexDirection: "column", background: "#444", color: "white", font: "14px sans-serif" },
  }, bar, h("div", { style: { overflow: "auto", flex: 1 } }, sheets));
}

export function pdfViewer(Provider) {
  return function PDFViewer({ children, innerRef, showToolbar = true, ...props }) {
    const [body, setBody] = useState(null);
    // about:blank can load before React attaches the listener. Give the frame
    // an explicit document so the portal targets its final body.
    const frame = h("iframe", {
      ...props, srcDoc: "<!doctype html><body>", ref: innerRef,
      onLoad(event) {
        setBody(event.currentTarget.contentDocument?.body);
        props.onLoad?.(event);
      },
    });
    return h(Provider, { document: children }, ({ blob, url, error }) => {
      const content = error ? h("p", { role: "alert" }, "Could not generate PDF")
        : blob && h(Pages, { key: url, blob, toolbar: showToolbar });
      return h(Fragment, null, frame, body && createPortal(content, body));
    });
  };
}

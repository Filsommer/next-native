// `react-textarea-autosize` in the islands bundle (popular-libs-shim-audit row 4; chat inputs, comment boxes). The
// package sizes the <textarea> by copying it into a hidden one appended to `document.body` and reading its scrollHeight
// on every change, which made every component using it a web island. Natively the text view measures itself: the
// textarea is `field-sizing: content` (it grows with its text, then scrolls inside once a max-height caps it: NNTextControl
// / NNControl), between `minRows` and `maxRows` rows of its line height (`lh`) plus, when it is border-box, its padding and
// border, as the package's calculateNodeHeight. Those come from getComputedStyle after the first layout (the first frame
// has no limits). `onHeightChange(height, { rowHeight })` fires when the box's height changes (on mount too), with the
// height the package would set (the border box when border-box, else the content box); `rowHeight` is the line height
// in px (`normal`: 1.2 × the font size). `cacheMeasurements` changes nothing here.
import { createElement, forwardRef, useCallback, useLayoutEffect, useRef, useState } from "react";

const px = (v) => parseFloat(v) || 0;

const TextareaAutosize = forwardRef(function TextareaAutosize(props, ref) {
  const { cacheMeasurements, maxRows, minRows = 1, onHeightChange, style, ...rest } = props;
  const node = useRef(null);
  const [sizing, setSizing] = useState(null); // { extra: padding + border when border-box, borderBox, rowHeight }
  const last = useRef({ height: 0, report: onHeightChange });
  last.current.report = onHeightChange;
  const setRef = useCallback((n) => {
    node.current = n;
    if (typeof ref === "function") ref(n);
    else if (ref) ref.current = n;
  }, [ref]);

  useLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const borderBox = cs.boxSizing === "border-box";
    const extra = borderBox ? px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth) : 0;
    const rowHeight = /px$/.test(cs.lineHeight) ? px(cs.lineHeight) : 1.2 * px(cs.fontSize);
    setSizing((s) => (s && s.extra === extra && s.borderBox === borderBox && s.rowHeight === rowHeight ? s : { extra, borderBox, rowHeight }));
  });

  // the height the package reports: the border box when border-box, else the content box (native layout's, once sized)
  useLayoutEffect(() => {
    const el = node.current;
    if (!el || !sizing || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(([e]) => {
      const height = sizing.borderBox ? e.borderBoxSize[0].blockSize : e.contentRect.height;
      if (!(height > 0) || height === last.current.height) return;
      last.current.height = height;
      last.current.report?.(height, { rowHeight: sizing.rowHeight });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [sizing]);

  // (the package clamps to maxRows last: a maxRows below minRows wins)
  const max = maxRows != null && isFinite(maxRows) ? Math.max(1, maxRows) : null;
  const min = Math.max(1, max === null ? minRows : Math.min(minRows, max));
  const limits = sizing ? { minHeight: `calc(${min}lh + ${sizing.extra}px)`, ...(max === null ? {} : { maxHeight: `calc(${max}lh + ${sizing.extra}px)` }) } : null;
  return createElement("textarea", { ...rest, ref: setRef, style: { ...style, fieldSizing: "content", ...limits } });
});

export default TextareaAutosize;

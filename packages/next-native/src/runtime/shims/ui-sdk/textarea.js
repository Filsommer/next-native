// @ui-sdk/react/textarea: the native multi-line text view with UI SDK's value callbacks and data-filled (input.js's
// text control; inside a Field it takes the field's id, name, disabled and ARIA). `autoResize` is `field-sizing:
// content` (native grows it with its text, up to its max-height); `submitShortcut` ("enter" or "mod+enter") on a
// hardware keyboard's Enter calls onSubmit(value, { event }), else submits the form. Not kept: `controller`.
import { useRef } from "react";
import { useTextControl } from "./controls-utils.js";
import { named } from "./utils.js";

function Textarea(props) {
  const { autoResize, onSubmit, submitShortcut, style, ...rest } = props;
  const value = useRef("");
  value.current = rest.value;
  const sizing = autoResize ? { fieldSizing: "content" } : null;
  return useTextControl("textarea", "textarea", {
    ...rest,
    style: sizing ? (typeof style === "function" ? (s) => ({ ...sizing, ...style(s) }) : { ...sizing, ...style }) : style,
  }, {
    onKeyDown: (e) => {
      if (!submitShortcut || e.key !== "Enter" || e.altKey) return;
      const mod = e.metaKey || e.ctrlKey;
      if (submitShortcut === "enter" ? e.shiftKey || mod : !mod || e.shiftKey) return;
      const el = e.target, form = el && el.form;
      if (!onSubmit && !form) return;
      e.preventDefault();
      if (onSubmit) onSubmit(el && el.value !== undefined ? el.value : value.current, { event: e.nativeEvent || e });
      else if (form.requestSubmit) form.requestSubmit();
    },
  });
}

named({ Textarea });
export { Textarea };

// `input-otp` in the islands bundle (shadcn's InputOTP; SPEC §10.1). The package lays a transparent <input> over the
// slots it renders and tracks the input's selection with DOM APIs (`selectionchange` on document, a <style> element,
// documentElement.clientWidth for password managers' badges). Here the same layout without them: one native text
// field covers the container (transparent text and caret, as the package styles it), the slots come from its value
// through OTPInputContext; the active slot is the next one to fill (the caret stays at the value's end, as typing a
// code on a phone does). Characters `pattern` rejects are dropped; onComplete runs when the last slot fills.
import { createContext, createElement, forwardRef, useMemo, useState } from "react";

export const REGEXP_ONLY_DIGITS = "^\\d+$";
export const REGEXP_ONLY_CHARS = "^[a-zA-Z]+$";
export const REGEXP_ONLY_DIGITS_AND_CHARS = "^[a-zA-Z0-9]+$";
export const OTPInputContext = createContext({});

const CONTAINER = { position: "relative", userSelect: "none", WebkitUserSelect: "none", pointerEvents: "none" };
const FILL = { position: "absolute", inset: 0, pointerEvents: "none" };
const input = (textAlign) => ({
  position: "absolute", inset: 0, width: "100%", height: "100%", display: "flex", textAlign, opacity: 1, color: "transparent",
  pointerEvents: "auto", background: "transparent", caretColor: "transparent", border: "0 solid transparent",
  outline: "0 solid transparent", boxShadow: "none", lineHeight: 1, letterSpacing: "-.5em", fontFamily: "monospace",
});

export const OTPInput = forwardRef(function OTPInput(props, ref) {
  const { value: valueProp, defaultValue, onChange, maxLength, textAlign = "left", pattern, placeholder, inputMode = "numeric",
    onComplete, pushPasswordManagerStrategy, pasteTransformer, containerClassName, noScriptCSSFallback, render, children,
    onFocus, onBlur, ...rest } = props;
  const [own, setOwn] = useState(defaultValue ?? "");
  const [focused, setFocused] = useState(false);
  const value = String(valueProp ?? own);
  const regexp = pattern ? (typeof pattern === "string" ? new RegExp(pattern) : pattern) : null;
  const change = (e) => {
    const next = String(e.target.value).slice(0, maxLength);
    if (next.length > 0 && regexp && !regexp.test(next)) { e.target.value = value; return; }
    if (valueProp === undefined) setOwn(next);
    if (onChange) onChange(next);
    if (next.length === maxLength && next.length > value.length && onComplete) onComplete(next);
  };
  const context = useMemo(() => ({
    slots: Array.from({ length: maxLength }, (_, i) => {
      const isActive = focused && i === Math.min(value.length, maxLength - 1);
      const char = value[i] ?? null;
      return { char, placeholderChar: value.length === 0 && placeholder ? placeholder[i] ?? null : null, isActive, hasFakeCaret: isActive && char === null };
    }),
    isFocused: focused,
    isHovering: false,
  }), [focused, value, maxLength, placeholder]);
  return createElement("div", {
    "data-input-otp-container": true, translate: "no", className: containerClassName,
    style: { ...CONTAINER, cursor: rest.disabled ? "default" : "text" },
  },
  render ? render(context) : createElement(OTPInputContext.Provider, { value: context }, children),
  createElement("div", { style: FILL }, createElement("input", {
    autoComplete: rest.autoComplete || "one-time-code",
    ...rest,
    ref,
    "data-input-otp": true,
    "data-input-otp-placeholder-shown": value.length === 0 || undefined,
    inputMode,
    pattern: regexp ? regexp.source : undefined,
    "aria-placeholder": placeholder,
    maxLength,
    value,
    spellCheck: rest.spellCheck ?? false,
    style: input(textAlign),
    onChange: change,
    onFocus: (e) => { setFocused(true); if (onFocus) onFocus(e); },
    onBlur: (e) => { setFocused(false); if (onBlur) onBlur(e); },
  })));
});
OTPInput.displayName = "Input";

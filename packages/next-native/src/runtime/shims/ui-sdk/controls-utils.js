// Shared pieces of the @ui-sdk/react control shims (a helper module, not an entry): item registries with UI SDK's
// roving keys and Tab stops (tabs, radios, segmented controls, toggle groups, toolbars), the indicator box
// (TabsIndicator, SegmentedControlIndicator: the selected item's box in its list from native layout,
// getBoundingClientRect, re-measured by a ResizeObserver), the activation direction, icon marks (data-has-icon /
// data-has-icons), the Field context the controls join, the text controls (Input, Textarea), the single selection
// groups (RadioGroup, SegmentedControl), disclosure panels (Accordion, Collapsible) and gauges (Meter, Progress).
import { createContext, createElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from "react";
import { usePanelPresence } from "../base-ui/disclosure.js";
import {
  approximate, changeDetails as changeDetailsOf, flag, hiddenInput as hiddenInputOf, part, useControlled, useController, writeDetails,
} from "./utils.js";

const g = globalThis;

// ---- item registries ----

/** Items of a list in mount order: key -> { ref, disabled }. */
export function useRegistry() {
  const [items] = useState(() => new Map());
  const [, bump] = useReducer((n) => n + 1, 0);
  return useState(() => ({ items, bump }))[0];
}

export function useRegister(reg, key, ref, disabled) {
  useLayoutEffect(() => {
    if (!reg) return undefined;
    reg.items.set(key, { ref, disabled: !!disabled });
    reg.bump();
    return () => { reg.items.delete(key); reg.bump(); };
  }, [reg, key, !!disabled]); // eslint-disable-line react-hooks/exhaustive-deps
}

export const elementOf = (reg, key) => { const it = reg && reg.items.get(key); return it && it.ref.current; };
export const firstEnabled = (reg) => { for (const [k, it] of reg.items) if (!it.disabled) return k; return undefined; };

/** UI SDK's roving keys: arrows along the orientation (both for "both"), Home / End; skips disabled items; wraps
 *  unless `loop` is false. Moves focus and returns the new key (the event prevented), or undefined. */
export function rove(e, reg, from, orientation = "horizontal", loop = true) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return undefined;
  const keys = [...reg.items].filter(([k, it]) => !it.disabled || k === from).map(([k]) => k);
  const i = keys.indexOf(from), last = keys.length - 1;
  const h = orientation !== "vertical", v = orientation !== "horizontal";
  let n = i;
  if (e.key === "Home") n = 0;
  else if (e.key === "End") n = last;
  else if ((h && e.key === "ArrowRight") || (v && e.key === "ArrowDown")) n = i < last ? i + 1 : loop ? 0 : i;
  else if ((h && e.key === "ArrowLeft") || (v && e.key === "ArrowUp")) n = i > 0 ? i - 1 : loop ? last : i;
  if (i < 0 || n === i) return undefined;
  e.preventDefault();
  const el = elementOf(reg, keys[n]);
  if (el && el.focus) el.focus();
  return keys[n];
}

// ---- indicator box and activation direction ----

const SIDES = ["left", "right", "top", "bottom", "width", "height"];

/** UI SDK's layoutBox: `item`'s border box in `list`'s padding box, in its scrolled content's coordinates. */
function boxIn(item, list) {
  if (!item || !list || typeof item.getBoundingClientRect !== "function" || typeof list.getBoundingClientRect !== "function") return null;
  const a = item.getBoundingClientRect(), b = list.getBoundingClientRect();
  if (!a || !b || (!a.width && !a.height)) return null;
  const cw = list.clientWidth || 0, ch = list.clientHeight || 0;
  // the border (clientLeft / clientTop, which native has no getter for): half the difference, as borders are symmetric
  const bx = cw ? Math.max(0, (list.offsetWidth - cw) / 2) : 0, by = ch ? Math.max(0, (list.offsetHeight - ch) / 2) : 0;
  const left = a.left - b.left - bx + (list.scrollLeft || 0), top = a.top - b.top - by + (list.scrollTop || 0);
  const w = Math.max(list.scrollWidth || 0, cw || b.width - 2 * bx), h = Math.max(list.scrollHeight || 0, ch || b.height - 2 * by);
  return { left, top, width: a.width, height: a.height, right: w - left - a.width, bottom: h - top - a.height };
}
const sameBox = (a, b) => (a === b) || (!!a && !!b && SIDES.every((k) => Math.abs(a[k] - b[k]) < 0.5));

/** The box of `active()` in `list()`, measured after each commit that changes `key` and when the list or an item resizes. */
export function useIndicatorBox(list, active, items, key) {
  const [box, setBox] = useState(null);
  const measure = useRef(null);
  measure.current = () => { const b = boxIn(active(), list()); setBox((old) => (sameBox(old, b) ? old : b)); };
  useLayoutEffect(() => measure.current(), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (typeof g.ResizeObserver !== "function") return undefined;
    let frame = 0;
    const ro = new g.ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => measure.current()); });
    for (const el of [list(), ...items()]) if (el) ro.observe(el);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, [key, items().length]); // eslint-disable-line react-hooks/exhaustive-deps
  return box;
}

/** `--<prefix>-left/-right/-top/-bottom/-width/-height` in px, unset until measured. */
export const boxVars = (prefix, box) => {
  if (!box) return undefined;
  const out = {};
  for (const k of SIDES) out[`--${prefix}-${k}`] = `${Math.round(box[k] * 100) / 100}px`;
  return out;
};

/** UI SDK's directionBetween: which way the selection moved on screen (none, left, right, up, down). */
export function useActivationDirection(value, rectOf, orientation) {
  const [direction, setDirection] = useState("none");
  const prev = useRef(value);
  useLayoutEffect(() => {
    if (Object.is(prev.current, value)) return;
    const a = rectOf(prev.current), b = rectOf(value);
    prev.current = value;
    let d = "none";
    if (a && b) {
      const [x, y] = orientation === "vertical" ? [a.top, b.top] : [a.left, b.left];
      if (x !== y) d = orientation === "vertical" ? (y > x ? "down" : "up") : y > x ? "right" : "left";
    }
    setDirection(d);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return direction;
}

export const rectOfElement = (el) => (el && typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null);

// ---- icon marks ----

/** Icons inside an item mark it (`data-has-icon`) and its list (`data-has-icons`). */
export const IconContext = createContext(null);

export function useMarks() {
  const [n, setN] = useState(0);
  const mark = useCallback(() => { setN((x) => x + 1); return () => setN((x) => x - 1); }, []);
  return [n > 0, mark];
}

/** An item's icon context: marks the item and, through `parent`, its list. */
export function useItemIcons(parentMark) {
  const [has, markItem] = useMarks();
  const mark = useCallback(() => {
    const a = markItem(), b = parentMark ? parentMark() : null;
    return () => { a(); if (b) b(); };
  }, [markItem, parentMark]);
  return [has, mark];
}

export function useIconMark() {
  const mark = useContext(IconContext);
  useLayoutEffect(() => (mark ? mark() : undefined), [mark]);
}

/** A checkable control's data attributes (checked: true, false or "indeterminate"). */
export const toggleData = (s) => ({
  "data-checked": flag(s.checked === true), "data-unchecked": flag(s.checked === false), "data-indeterminate": flag(s.checked === "indeterminate"),
  "data-disabled": flag(s.disabled), "data-readonly": flag(s.readOnly), "data-required": flag(s.required),
});

// ---- Field ----

export const FieldContext = createContext(null);
/** The nearest Field or FieldSet a FieldDescription describes. */
export const DescribedContext = createContext(null);
export const FieldSetContext = createContext(null);
/** A group (CheckboxGroup, RadioGroup) joined the field: its items do not. */
export const GroupFieldContext = createContext(null);

/** A Field's state as its parts' data attributes. */
export const fieldData = (s) => ({
  "data-disabled": flag(s.disabled), "data-required": flag(s.required), "data-focused": flag(s.focused),
  "data-invalid": flag(s.invalid), "data-valid": flag(s.valid),
});

const chain = (a, b) => (a && b ? (e, ...rest) => { a(e, ...rest); b(e); } : a || b);

/**
 * UI SDK's useFieldControl: null outside a Field, else { name, disabled, props(props) }, where `props` merges the
 * field's id, aria-labelledby / -describedby / -invalid, disabled, data attributes and its validity listeners into the
 * control's props (the control keeps its own data-slot). `labelable`: a <label for> may point at it.
 */
export function useFieldControl(own, labelable = true) {
  const nearest = useContext(FieldContext);
  const joined = useContext(GroupFieldContext);
  const f = nearest && joined !== nearest ? nearest : null;
  const ownId = own ? own.id : undefined;
  const required = !!(own && (own.required || own["aria-required"] === true || own["aria-required"] === "true"));
  const join = f && f.join;
  useLayoutEffect(() => (join ? join(ownId, labelable, required) : undefined), [join, ownId, labelable, required]);
  if (!f) return null;
  return { name: f.name, disabled: f.state.disabled, field: f, props: (p) => controlProps(f, p, own) };
}

// ---- required controls in forms ----

const HIDDEN_INPUT = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, borderWidth: 0, overflow: "hidden", opacity: 0, pointerEvents: "none" };
const noop = () => {};

/**
 * A required control's part in its form's validity, as UI SDK's hidden native input: an unnamed, invisible native
 * checkbox (Checkbox, Switch, CheckboxGroup), radio (RadioGroup, SegmentedControl) or select (Select), checked / set
 * while the control has a value. Native's constraint validation then blocks the submit with the browser's message
 * ("Please check this box…", "Please select one of these options.", "Please select an item in the list.") and sends
 * it `invalid`, which the control's Field turns into data-invalid / FieldError (and follows the value from then on).
 * It submits nothing (no name). `field`: the control's Field (default: the nearest).
 */
export function RequiredInput({ kind, filled, disabled, form, field }) {
  const nearest = useContext(FieldContext);
  const f = field === undefined ? nearest : field;
  const ref = useRef(null);
  useEffect(() => { if (f && f.check) f.check({ target: ref.current }); }, [filled]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = {
    ref, required: true, disabled: disabled || undefined, form, "aria-hidden": true, tabIndex: -1, style: HIDDEN_INPUT,
    "data-nn-required": kind, onInvalid: f ? f.invalidEvent : undefined, onChange: noop,
  };
  if (kind === "select") {
    const v = filled ? "on" : "";
    return createElement("select", { ...own, value: v }, createElement("option", { value: v }));
  }
  return createElement("input", { ...own, type: kind === "radio" ? "radio" : "checkbox", checked: !!filled });
}

function controlProps(f, p, own) {
  const s = f.state;
  const described = [p["aria-describedby"], ...f.refs.descriptions, ...f.refs.errors].filter(Boolean).join(" ");
  const out = {
    ...p,
    id: (own ? own.id : p.id) ?? f.controlId,
    "aria-labelledby": p["aria-labelledby"] ?? (f.refs.labels.join(" ") || undefined),
    "aria-describedby": described || undefined,
    "aria-invalid": p["aria-invalid"] ?? (s.invalid || undefined),
    disabled: p.disabled || s.disabled || undefined,
    onFocus: chain(p.onFocus, f.focus),
    onBlur: chain(p.onBlur, f.blur),
    onInvalid: chain(p.onInvalid, f.invalidEvent),
    onChange: chain(p.onChange, f.check),
  };
  const data = fieldData(s);
  for (const k in data) if (out[k] === undefined) out[k] = data[k];
  return out;
}

/** Registers a part's id with its Field or FieldSet (labels, descriptions, errors, legends). */
export function useFieldRef(owner, kind, id) {
  const register = owner && owner.register;
  useLayoutEffect(() => (register && id ? register(kind, id) : undefined), [register, kind, id]);
}

// ---- text controls (Input, Textarea) ----

/** The InputGroup around a text control: the control reports { filled, disabled, readOnly } and how to clear it. */
export const InputGroupContext = createContext(null);

const valueOf = (e) => (e && e.target && e.target.value !== undefined ? e.target.value : e && e.value);

/**
 * A text control's element: the native field with UI SDK's value callbacks (`onValueChange(value, details)`: reasons
 * input-change, clear-press; a canceled change puts the previous text back), data-filled / -disabled / -readonly /
 * -required, its Field's props and its InputGroup's state. `own`: the control's extra element props.
 */
export function useTextControl(tag, slot, props, own) {
  const { value, defaultValue, onValueChange, controller, debug, ...rest } = props;
  const fc = useFieldControl(rest, true);
  const group = useContext(InputGroupContext);
  const ref = useRef(null);
  const [inner, setInner] = useState(defaultValue ?? "");
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const p = fc ? fc.props({ name: fc.name, ...rest }) : rest;
  const filled = current != null && String(current) !== "";
  const state = { filled, disabled: !!p.disabled, readOnly: !!p.readOnly, required: !!p.required };
  const latest = useRef(null);
  latest.current = (next, d, el) => {
    if (onValueChange) onValueChange(next, d);
    if (d.isCanceled) {
      if (el && el.value !== current) el.value = current ?? "";
      return false;
    }
    if (!controlled) setInner(next);
    return true;
  };
  const clear = (e) => {
    const el = ref.current;
    if (state.disabled || state.readOnly) return;
    if (latest.current("", changeDetailsOf("clear-press", e)) && el && !controlled) el.value = "";
    if (el && el.focus) el.focus();
  };
  const report = group && group.report;
  const clearRef = useRef(clear);
  clearRef.current = clear;
  useLayoutEffect(() => {
    if (report) report({ filled: state.filled, disabled: state.disabled, readOnly: state.readOnly, clear: (e) => clearRef.current(e), ref });
  }, [report, state.filled, state.disabled, state.readOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => (report ? () => report(null) : undefined), [report]);
  if (controller) approximate("ui-sdk-input-controller", "UI SDK Input/Textarea `controller` is not wired natively; control `value` instead");
  return part(tag, slot, p, state, {
    ref,
    value: controlled ? value ?? "" : undefined,
    defaultValue: controlled ? undefined : defaultValue,
    "data-filled": flag(filled), "data-disabled": flag(state.disabled), "data-readonly": flag(state.readOnly), "data-required": flag(state.required),
    onChange: (e) => { const next = valueOf(e); if (next !== current) latest.current(next, changeDetailsOf("input-change", e), e && e.target); },
    ...own,
  });
}

// ---- single selection groups (RadioGroup, SegmentedControl) ----

const itemData = (s) => ({
  "data-checked": flag(s.checked), "data-unchecked": flag(!s.checked), "data-disabled": flag(s.disabled),
  "data-readonly": flag(s.readOnly), "data-required": flag(s.required),
});

/**
 * UI SDK's radio group behaviour under `slots` ({ root, item }): the root (role radiogroup) holds the value; items are
 * <button role="radio"> with one Tab stop (the checked item, else the first enabled one); arrows move focus and check
 * (reason list-navigation, wrapping unless `loop` is false), a press checks (item-press). Named, the group submits its
 * value through one hidden input. `orientation`: the default (segmented control) or none (radio group, both axes).
 * Returns { Group, Item, useGroup, useItem }.
 */
export function selectionGroup(slots, defaultOrientation) {
  const GroupContext = createContext(null);
  const ItemContext = createContext(null);
  function Group(props) {
    const { value, defaultValue, onValueChange, disabled, readOnly = false, required = false, name, form, loop = true,
      orientation: o, controller, debug, children, ...rest } = props;
    const field = useContext(FieldContext);
    const fc = useFieldControl({ id: rest.id, required }, false);
    const [current, setValue] = useControlled(value, defaultValue ?? null, onValueChange);
    const reg = useRegistry();
    const listRef = useRef(null);
    const orientation = o === "vertical" || o === "horizontal" ? o : defaultOrientation;
    const off = !!(disabled || (fc && fc.disabled));
    const v = current ?? null;
    const direction = useActivationDirection(v, (x) => (defaultOrientation ? rectOfElement(elementOf(reg, x)) : null), orientation);
    const state = { value: v, disabled: off, readOnly: !!readOnly, required: !!required, ...(orientation ? { orientation, direction } : null) };
    const ctx = { value: v, setValue, disabled: off, readOnly: !!readOnly, required: !!required, reg, loop, orientation, listRef, direction };
    const submitted = name ?? (fc ? fc.name : undefined);
    // `controller` (createRadioGroupController(), createSegmentedControlController()): getValue / setValue / focus
    useController(controller, {
      getValue: () => v,
      setValue: (next, o) => {
        if (off || readOnly || Object.is(next ?? null, v)) return false;
        if (next != null) { const it = reg.items.get(next); if (it && it.disabled) return false; }
        return setValue(next ?? null, writeDetails(o));
      },
      focus: () => { const el = elementOf(reg, v != null && reg.items.has(v) ? v : firstEnabled(reg)); if (el && el.focus) el.focus(); },
    }, slots.root === "radio-group" ? "RadioGroup" : "SegmentedControl");
    return createElement(GroupFieldContext.Provider, { value: field }, createElement(GroupContext.Provider, { value: ctx },
      part("div", slots.root, { ...(fc ? fc.props(rest) : rest), children }, state, {
        ref: listRef, role: "radiogroup", "aria-orientation": orientation, "data-orientation": orientation,
        "aria-required": required || undefined, "aria-readonly": readOnly || undefined, "aria-disabled": off || undefined,
        "data-disabled": flag(off), "data-readonly": flag(readOnly), "data-required": flag(required),
      }),
      v == null ? null : hiddenInputOf(submitted, String(v), form),
      required ? createElement(RequiredInput, { key: "nn-required", kind: "radio", filled: v != null, disabled: off, form, field: fc ? fc.field : null }) : null));
  }
  function Item(props) {
    const g = useContext(GroupContext);
    const { value, disabled: own, ...rest } = props;
    const fc = useFieldControl({ id: rest.id }, true);
    const ref = useRef(null);
    useRegister(g && g.reg, value, ref, own || (g && g.disabled));
    const checked = !!g && g.value !== null && Object.is(g.value, value);
    const disabled = !!(own || (g && g.disabled));
    const state = { checked, disabled, readOnly: !!(g && g.readOnly), required: !!(g && g.required) };
    const stop = g && (g.value != null && g.reg.items.has(g.value) ? checked : firstEnabled(g.reg) === value);
    const attrs = itemData(state);
    return createElement(ItemContext.Provider, { value: { state, attrs } }, part("button", slots.item, fc ? fc.props(rest) : rest, state, {
      ref, type: "button", role: "radio", "aria-checked": checked, disabled: own || undefined, "aria-disabled": disabled || undefined,
      tabIndex: own ? undefined : stop && !disabled ? 0 : -1, ...attrs,
      onClick: (e) => { if (g && !disabled && !state.readOnly && !checked) g.setValue(value, changeDetailsOf("item-press", e)); },
      onKeyDown: (e) => {
        if (!g) return;
        const k = rove(e, g.reg, value, g.orientation || "both", g.loop);
        if (k !== undefined && !state.readOnly && !g.disabled) g.setValue(k, changeDetailsOf("list-navigation", e));
      },
    }));
  }
  return { Group, Item, useGroup: () => useContext(GroupContext), useItem: () => useContext(ItemContext) };
}

// ---- disclosure panels (Accordion, Collapsible) ----

/**
 * A panel's presence (the Base UI shims' usePanelPresence: mounted while open and while its exit animations run,
 * data-starting-style / data-ending-style) with UI SDK's size variables (`--<name>-panel-height` / `-width`: the
 * panel's own size, which native layout animations interpolate) and onOpenChangeComplete(open): once opened, and once
 * the closing panel's animations ended.
 */
export function usePanel(name, open, onComplete) {
  const presence = usePanelPresence(open);
  const done = useRef(onComplete);
  done.current = onComplete;
  const was = useRef(open);
  useEffect(() => {
    if (open && !was.current && done.current) done.current(true);
    was.current = open;
  }, [open]);
  const end = presence.attrs.onAnimationsEnd;
  return {
    mounted: presence.mounted,
    attrs: { ...presence.attrs, onAnimationsEnd: end && (() => { end(); if (done.current) done.current(false); }) },
    style: presence.style(name),
  };
}

// ---- roving focus scopes (Toolbar, ToggleGroup) ----

/** A Toolbar around its items (buttons, links, inputs, toggles, toggle groups) and the disabled of a ToolbarGroup. */
export const ToolbarContext = createContext(null);
export const ToolbarGroupContext = createContext(false);

/** A composite's one Tab stop: the last focused item, else the first enabled one; arrows / Home / End move it. */
export function useRovingScope(orientation, loop) {
  const reg = useRegistry();
  const [stop, setStop] = useState(null);
  return { reg, orientation, loop, stop, setStop };
}

/** An item's part of its scope: ref, tabIndex and the focus / key handlers (`keys(e)`: whether arrows may leave it). */
export function useRovingItem(scope, skipped, keys) {
  const key = useId();
  const ref = useRef(null);
  useRegister(scope && scope.reg, key, ref, skipped);
  if (!scope) return null;
  const at = scope.stop != null && scope.reg.items.get(scope.stop);
  const stop = at && !at.disabled ? scope.stop : firstEnabled(scope.reg);
  return {
    ref, tabIndex: stop === key ? 0 : -1,
    onFocus: () => scope.setStop(key),
    onKeyDown: (e) => {
      if (keys && !keys(e)) return;
      const k = rove(e, scope.reg, key, scope.orientation, scope.loop);
      if (k !== undefined) scope.setStop(k);
    },
  };
}

// ---- gauges (Meter, Progress) ----

const finite = (v, fallback) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const round4 = (p) => Math.round(p * 1e4) / 1e4;

export function formatNumber(value, locale, options) {
  try { return new Intl.NumberFormat(locale, options).format(value); } catch { return options && options.style === "percent" ? `${Math.round(value * 100)}%` : String(value); }
}

/**
 * A gauge's parts (UI SDK's meter / progress): the root (`role`) with aria-valuemin / -max / -now / -valuetext and
 * `--<name>-value` (the percent), a track, an indicator placed from the track's start as wide as the value (inline
 * styles), a label naming the root and the formatted value (aria-hidden: the root says it). `nullable`: a null value
 * is indeterminate (progress: data-indeterminate / -progressing / -complete on every part).
 */
export function gaugeParts(name, role, nullable) {
  const GaugeContext = createContext(null);
  const statusAttrs = (status) => (nullable ? {
    "data-indeterminate": flag(status === "indeterminate"), "data-progressing": flag(status === "progressing"), "data-complete": flag(status === "complete"),
  } : null);
  function Root(props) {
    const { min: mn, max: mx, format, locale, getValueLabel, value: raw, debug, ...rest } = props;
    const min = finite(mn, 0), max = Math.max(min, finite(mx, 100));
    const value = nullable && raw == null ? null : finite(raw, nullable ? 0 : min);
    const percent = value === null ? null : max <= min ? (value >= max ? 100 : 0) : ((Math.min(Math.max(value, min), max) - min) / (max - min)) * 100;
    const status = value === null ? "indeterminate" : value >= max ? "complete" : "progressing";
    const text = value === null ? "" : typeof format === "function" ? format(value)
      : format && format.style !== "percent" ? formatNumber(value, locale, format) : formatNumber(percent / 100, locale, format || { style: "percent" });
    const [labels, setLabels] = useState(0);
    const [label] = useState(() => () => { setLabels((n) => n + 1); return () => setLabels((n) => n - 1); });
    const id = useId();
    const state = { value, percent, ...(nullable ? { status } : null) };
    const valueText = getValueLabel ? getValueLabel(value, { formatted: text, percent, min, max }) : text || undefined;
    const ctx = { state, attrs: statusAttrs(status), text, id, label };
    return createElement(GaugeContext.Provider, { value: ctx }, part("div", name, rest, state, {
      role, "aria-valuemin": min, "aria-valuemax": max, "aria-valuenow": value === null ? undefined : Math.min(Math.max(value, min), max),
      "aria-valuetext": valueText, "aria-labelledby": labels ? `${id}-label` : undefined, ...ctx.attrs,
      style: percent === null ? undefined : { [`--${name}-value`]: `${round4(percent)}%` },
    }));
  }
  const Track = (props) => { const g = useContext(GaugeContext); return part("div", `${name}-track`, props, g.state, g.attrs); };
  function Indicator(props) {
    const g = useContext(GaugeContext);
    return part("div", `${name}-indicator`, props, g.state, {
      ...g.attrs, style: g.state.percent === null ? undefined : { insetInlineStart: 0, width: `${round4(g.state.percent)}%` },
    });
  }
  function Label(props) {
    const g = useContext(GaugeContext);
    useLayoutEffect(() => g.label(), [g.label]); // eslint-disable-line react-hooks/exhaustive-deps
    return part("span", `${name}-label`, props, g.state, { id: `${g.id}-label`, ...g.attrs });
  }
  const textOf = (state) => state.text;
  function Value(props) {
    const g = useContext(GaugeContext);
    const { children = textOf, ...rest } = props;
    return part("span", `${name}-value`, { ...rest, children }, { ...g.state, text: g.text }, { ...g.attrs, "aria-hidden": true });
  }
  return { Root, Track, Indicator, Label, Value };
}

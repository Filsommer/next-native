// Stateful controls of the @base-ui/react shims: pure React state and Base UI's data-* attributes (data-checked,
// data-pressed, data-disabled…), styled by the app's CSS like any element: Button, Input, Switch, Checkbox,
// CheckboxGroup, Radio, RadioGroup, Toggle, ToggleGroup. Named form fields render a hidden <input> so native form
// submission (Server Actions) sees them as a browser would.
import { createContext, createElement, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { changeDetails, renderPart, useControlled, withBaseUI } from "./utils.js";

const hiddenInput = (name, value, form) => (name == null ? null : createElement("input", { type: "hidden", name, value, form }));
const flags = (s) => ({
  "data-disabled": s.disabled ? "" : undefined,
  "data-readonly": s.readOnly ? "" : undefined,
  "data-required": s.required ? "" : undefined,
});

export function Button(props) {
  const { disabled, focusableWhenDisabled, nativeButton = true, ...rest } = props;
  return renderPart("button", rest, { disabled: !!disabled }, {
    type: nativeButton ? "button" : undefined,
    disabled: disabled && !focusableWhenDisabled ? true : undefined,
    "aria-disabled": disabled && focusableWhenDisabled ? true : undefined,
    "data-disabled": disabled ? "" : undefined,
  });
}

export function Input(props) {
  const { onValueChange, onChange, ...rest } = props;
  return renderPart("input", rest, { disabled: !!props.disabled }, {
    "data-disabled": props.disabled ? "" : undefined,
    onChange: (e) => {
      if (onChange) onChange(e);
      if (onValueChange) onValueChange(e.target && e.target.value !== undefined ? e.target.value : e.value, changeDetails("none", e));
    },
  });
}

/** Base UI renders Checkbox, Switch and Radio roots as a `<span>` unless `nativeButton` (`aria-disabled`, never
 *  `disabled`): so `peer-disabled:` / `disabled:` styles do not match them on the web (shadcn's Label beside a disabled
 *  Checkbox stays opaque), and must not natively either. On the web a wrapping <label> clicks Base UI's hidden <input>;
 *  natively the span is marked `$nnLabelable` so label activation (NNForms, both twins) clicks it instead. */
const buttonAttrs = (nativeButton, disabled) => nativeButton
  ? { type: "button", disabled: disabled || undefined }
  : { tabIndex: disabled ? undefined : 0, "aria-disabled": disabled || undefined, $nnLabelable: true };

/** A two-state control (Switch, Checkbox): a button with data-checked/data-unchecked; `children` are its parts. */
function useCheckable(props, role) {
  const { checked: checkedProp, defaultChecked = false, onCheckedChange, disabled = false, readOnly = false, required = false,
    name, value, form, uncheckedValue, nativeButton, inputRef, id, indeterminate = false, parent, ...rest } = props;
  const [checked, setChecked] = useControlled(checkedProp, defaultChecked, onCheckedChange);
  const state = { checked: !!checked, disabled, readOnly, required, indeterminate };
  const attrs = {
    ...flags(state),
    "data-checked": checked && !indeterminate ? "" : undefined,
    "data-unchecked": !checked && !indeterminate ? "" : undefined,
    "data-indeterminate": indeterminate ? "" : undefined,
  };
  const el = renderPart(nativeButton ? "button" : "span", rest, state, {
    ...buttonAttrs(nativeButton, disabled), role, id,
    "aria-checked": indeterminate ? "mixed" : !!checked,
    ...attrs,
    onClick: withBaseUI((e) => {
      if (disabled || readOnly || e.baseUIHandlerPrevented) return;
      setChecked(!checked, changeDetails("none", e));
    }),
  });
  const input = checked ? hiddenInput(name, value ?? "on", form) : uncheckedValue != null ? hiddenInput(name, uncheckedValue, form) : null;
  return { el, input, state, attrs };
}

const CheckedContext = createContext(null);

function checkable(role) {
  return function Root(props) {
    const group = useContext(CheckboxGroupContext);
    const p = group && props.value != null && role === "checkbox"
      ? { ...props, checked: group.value.includes(props.value), onCheckedChange: (c, d) => group.toggle(props.value, c, d), disabled: props.disabled || group.disabled }
      : props;
    const { el, input, state, attrs } = useCheckable(p, role);
    return createElement(CheckedContext.Provider, { value: { state, attrs } }, el, input);
  };
}

/** Switch.Thumb / Checkbox.Indicator: the root's state as data attributes; an indicator renders only when checked. */
function part(tag, onlyWhenChecked) {
  return function Part(props) {
    const c = useContext(CheckedContext) || { state: {}, attrs: {} };
    const { keepMounted, ...rest } = props;
    if (onlyWhenChecked && !c.state.checked && !c.state.indeterminate && !keepMounted) return null;
    return renderPart(tag, rest, c.state, { ...c.attrs, "aria-hidden": onlyWhenChecked ? true : undefined });
  };
}

export const Switch = { Root: checkable("switch"), Thumb: part("span", false) };
export const SwitchRoot = Switch.Root, SwitchThumb = Switch.Thumb;
export const Checkbox = { Root: checkable("checkbox"), Indicator: part("span", true) };
export const CheckboxRoot = Checkbox.Root, CheckboxIndicator = Checkbox.Indicator;

const CheckboxGroupContext = createContext(null);
export function CheckboxGroup(props) {
  const { value, defaultValue = [], onValueChange, allValues, disabled = false, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const toggle = (v, on, d) => setValue(on ? [...current, v] : current.filter((x) => x !== v), d);
  return createElement(CheckboxGroupContext.Provider, { value: { value: current, toggle, disabled } },
    renderPart("div", rest, { disabled }, { role: "group", "data-disabled": disabled ? "" : undefined }));
}

const RadioGroupContext = createContext(null);
export function RadioGroup(props) {
  const { value, defaultValue, onValueChange, disabled = false, readOnly = false, required = false, name, form, inputRef, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const group = { value: current, setValue, disabled, readOnly, required };
  return createElement(RadioGroupContext.Provider, { value: group },
    renderPart("div", rest, { disabled, readOnly, required }, { role: "radiogroup", ...flags(group) }),
    current == null ? null : hiddenInput(name, String(current), form));
}

function RadioRoot(props) {
  const group = useContext(RadioGroupContext) || {};
  const { value, disabled: own, readOnly: ro, required, nativeButton, inputRef, ...rest } = props;
  const disabled = !!(own || group.disabled), readOnly = !!(ro || group.readOnly);
  const checked = group.value !== undefined && Object.is(group.value, value);
  const state = { checked, disabled, readOnly, required: !!(required || group.required) };
  const attrs = { ...flags(state), "data-checked": checked ? "" : undefined, "data-unchecked": checked ? undefined : "" };
  const el = renderPart(nativeButton ? "button" : "span", rest, state, {
    ...buttonAttrs(nativeButton, disabled), role: "radio", "aria-checked": checked, ...attrs,
    onClick: withBaseUI((e) => {
      if (disabled || readOnly || checked || e.baseUIHandlerPrevented || !group.setValue) return;
      group.setValue(value, changeDetails("none", e));
    }),
  });
  return createElement(CheckedContext.Provider, { value: { state, attrs } }, el);
}
export const Radio = { Root: RadioRoot, Indicator: part("span", true) };
export const RadioIndicator = Radio.Indicator;
export { RadioRoot };

const ToggleGroupContext = createContext(null);
export function Toggle(props) {
  const group = useContext(ToggleGroupContext);
  const { pressed: pressedProp, defaultPressed = false, onPressedChange, value, disabled: own, nativeButton, ...rest } = props;
  const [own_, setOwn] = useControlled(pressedProp, defaultPressed, onPressedChange);
  const pressed = group && value != null ? group.value.includes(value) : !!own_;
  const disabled = !!(own || (group && group.disabled));
  const ref = useRef(null), auto = useId(), key = value ?? auto;
  useLayoutEffect(() => {
    if (!group) return;
    group.items.set(key, { ref, disabled });
    return () => { group.items.delete(key); };
  }, [group && group.items, key, disabled]);
  return renderPart("button", rest, { pressed, disabled }, {
    type: "button",
    "aria-pressed": pressed,
    disabled: disabled || undefined,
    "data-pressed": pressed ? "" : undefined,
    "data-disabled": disabled ? "" : undefined,
    // Base UI's composite: one Tab stop (roving tabindex), the arrows / Home / End move focus between the items
    ...(group ? { ref, tabIndex: group.tabStop === key ? 0 : -1, onFocus: () => group.setTabStop(key), onKeyDown: withBaseUI((e) => group.key(e, key)) } : null),
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      const d = changeDetails("none", e);
      if (!group || value == null) return setOwn(!pressed, d);
      if (onPressedChange) onPressedChange(!pressed, d);
      if (!d.isCanceled) group.toggle(value, !pressed, d);
    }),
  });
}

/** Base UI's ToggleGroup is a CompositeRoot: the highlighted item (the first enabled one until an item takes focus) is
 *  the group's only Tab stop; ArrowRight / ArrowLeft (Down / Up when vertical) move focus to the next / previous enabled
 *  item, wrapping unless `loopFocus` is false, Home / End to the first / last, prevented only when focus moves. */
export function ToggleGroup(props) {
  const { value, defaultValue = [], onValueChange, multiple = false, toggleMultiple, disabled = false, orientation = "horizontal",
    loopFocus = true, ...rest } = props;
  const many = multiple || toggleMultiple;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const [items] = useState(() => new Map()); // key -> {ref, disabled}, in mount (= tree) order
  const [tabStop, setTabStop] = useState(null);
  useLayoutEffect(() => { // the stop: the first enabled item until one is focused, again when it goes or is disabled
    const it = items.get(tabStop);
    if (it && !it.disabled) return;
    const first = [...items].find(([, i]) => !i.disabled);
    if (first && first[0] !== tabStop) setTabStop(first[0]);
  });
  const list = current || [];
  const toggle = (v, on, d) => setValue(on ? (many ? [...list, v] : [v]) : list.filter((x) => x !== v), d);
  const key = (e, from) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const keys = [...items].filter(([, i]) => !i.disabled).map(([k]) => k);
    const i = keys.indexOf(from), last = keys.length - 1;
    const fwd = orientation === "vertical" ? "ArrowDown" : "ArrowRight", back = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
    let n = i;
    if (e.key === "Home") n = 0;
    else if (e.key === "End") n = last;
    else if (e.key === fwd) n = i < last ? i + 1 : loopFocus ? 0 : i;
    else if (e.key === back) n = i > 0 ? i - 1 : loopFocus ? last : i;
    if (i < 0 || n === i) return;
    e.preventDefault();
    setTabStop(keys[n]);
    const el = items.get(keys[n]).ref.current;
    if (el && el.focus) el.focus();
  };
  return createElement(ToggleGroupContext.Provider, { value: { value: list, toggle, disabled, items, tabStop, setTabStop, key } },
    renderPart("div", rest, { disabled, multiple: !!many, orientation }, {
      role: "group",
      "data-orientation": orientation,
      "data-disabled": disabled ? "" : undefined,
      "data-multiple": many ? "" : undefined,
    }));
}

// react-aria-components' controls and text parts without React Aria's DOM hooks (SPEC §10.1): Button, Pressable,
// Link, ToggleButton(Group), Checkbox(Group), Switch, RadioGroup / Radio, the field parts (Label, Input, TextArea,
// TextField, SearchField, Text, FieldError, Group), Heading, Header, Keyboard, Separator, ProgressBar, Meter, Form,
// Breadcrumbs. State comes from react-stately (no DOM), the elements and their `data-*` / aria attributes are React
// Aria's. Checkbox, Switch and Radio are React Aria's `<label>` root; their visually hidden <input> is the label itself
// here (`role`, `aria-checked`, `$nnLabelable`: a <label for> elsewhere activates it), with a hidden form field when named.
import { Fragment, cloneElement, createContext, createElement, forwardRef, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useToggleGroupState } from "react-stately/useToggleGroupState";
import { useCheckboxGroupState } from "react-stately/useCheckboxGroupState";
import { useRadioGroupState } from "react-stately/useRadioGroupState";
import {
  PressResponderContext, Provider, domProps, element, mergeProps, on, onlyChild, pointerModality, useContextProps, useControlled,
  useFocusRing, useId, useLinkNavigation, usePress, useRenderProps, useSlot,
} from "./utils.js";

const readsState = (p) => typeof p.className === "function" || typeof p.children === "function" || typeof p.style === "function";

// ---- contexts (exported: apps and wrappers provide / read them) ----
export const ButtonContext = createContext({});
export const LinkContext = createContext(null);
export const ToggleButtonContext = createContext({});
export const ToggleButtonGroupContext = createContext({});
export const ToggleGroupStateContext = createContext(null);
export const CheckboxContext = createContext(null);
export const CheckboxFieldContext = createContext(null);
export const CheckboxGroupContext = createContext(null);
export const CheckboxGroupStateContext = createContext(null);
export const SwitchContext = createContext(null);
export const SwitchFieldContext = createContext(null);
export const RadioGroupContext = createContext(null);
export const RadioContext = createContext(null);
export const RadioFieldContext = createContext(null);
export const RadioGroupStateContext = createContext(null);
export const LabelContext = createContext({});
export const InputContext = createContext({});
export const TextAreaContext = createContext({});
export const TextContext = createContext({});
export const FieldErrorContext = createContext(null);
export const TextFieldContext = createContext(null);
export const SearchFieldContext = createContext(null);
export const GroupContext = createContext({});
export const HeadingContext = createContext({});
export const HeaderContext = createContext({});
export const KeyboardContext = createContext({});
export const SeparatorContext = createContext({});
export const ProgressBarContext = createContext(null);
export const MeterContext = createContext(null);
export const FormContext = createContext(null);
export const FormValidationContext = createContext({});
export const BreadcrumbsContext = createContext(null);
// an Autocomplete hands the field inside it its input props (React Aria 1.22)
export const FieldInputContext = createContext(null);

// ---- pressables ----

function useButtonish(props, ref, context, defaultClassName, extraValues) {
  [props, ref] = useContextProps(props, ref, context);
  const { isDisabled, isPending } = props;
  const { pressProps, isPressed, responder } = usePress({ ...props, isDisabled: isDisabled || isPending }, { readsPressed: readsState(props) });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const values = { isHovered: false, isPressed: isPressed && !isPending, isFocused, isFocusVisible, isDisabled: !!isDisabled, isPending: !!isPending, ...extraValues };
  const renderProps = useRenderProps({ ...props, values, defaultClassName });
  // a trigger's own props (aria-expanded, $nnTrigger…) come with the responder's press props
  const fromResponder = responder ? domProps(responder, { events: false, extra: NN_PROPS }) : null;
  const id = useId(props.id ?? (fromResponder && fromResponder.id));
  return { props, ref, values, renderProps, pressProps, focusProps, fromResponder, id };
}
const NN_PROPS = new Set(["$nnTrigger", "$nnPart"]);

export const Button = forwardRef(function Button(props, ref) {
  const b = useButtonish(props, ref, ButtonContext, "react-aria-Button");
  const p = b.props;
  return element("button", {
    ...mergeProps(domProps(p, { events: false }), b.fromResponder, b.renderProps, b.focusProps, b.pressProps),
    ref: b.ref,
    id: b.id,
    type: p.type === "submit" && p.isPending ? "button" : p.type || "button",
    form: p.form, formAction: p.formAction, name: p.name, value: p.value,
    disabled: p.isDisabled || undefined,
    "aria-disabled": p.isPending ? "true" : undefined,
    slot: p.slot || undefined,
    "data-disabled": on(p.isDisabled),
    "data-pressed": on(b.values.isPressed),
    "data-focused": on(b.values.isFocused),
    "data-pending": on(p.isPending),
    "data-focus-visible": on(b.values.isFocusVisible),
    onPointerDownCapture: pointerModality,
  }, p.render, b.values);
});

/** Pressable / Focusable: React Aria's press / focus props merged into the only child element. */
export const Pressable = forwardRef(function Pressable({ children, ...props }, ref) {
  const { pressProps, responder } = usePress(props);
  const child = onlyChild(children);
  if (!child) return children ?? null;
  const fromResponder = responder ? domProps(responder, { events: false, extra: NN_PROPS }) : null;
  return cloneElement(child, mergeProps(domProps(props, { events: false }), fromResponder, child.props, pressProps, ref ? { ref } : null));
});
export const Focusable = forwardRef(function Focusable({ children, ...props }, ref) {
  const child = onlyChild(children);
  if (!child) return children ?? null;
  const responder = useContext(PressResponderContext);
  const fromResponder = responder ? domProps(responder, { events: false, extra: NN_PROPS }) : null;
  return cloneElement(child, mergeProps(domProps(props), fromResponder, child.props, ref ? { ref } : null));
});

export const Link = forwardRef(function Link(props, ref) {
  [props, ref] = useContextProps(props, ref, LinkContext);
  const tag = props.href && !props.isDisabled ? "a" : "span";
  const { pressProps, isPressed } = usePress(props, { readsPressed: readsState(props) });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const values = { isCurrent: !!props["aria-current"], isDisabled: !!props.isDisabled, isPressed, isHovered: false, isFocused, isFocusVisible };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Link" });
  const nav = useLinkNavigation(props.href, props.routerOptions, props.target);
  return element(tag, {
    ref,
    slot: props.slot || undefined,
    ...mergeProps(domProps(props, { events: false }), renderProps, focusProps, pressProps, nav.onClick ? { onClick: nav.onClick } : null),
    href: tag === "a" ? nav.href : undefined,
    target: props.target, rel: props.rel, download: props.download, hrefLang: props.hrefLang, ping: props.ping, referrerPolicy: props.referrerPolicy,
    role: tag === "span" ? "link" : undefined,
    tabIndex: tag === "span" && !props.isDisabled ? 0 : undefined,
    "aria-disabled": props.isDisabled || undefined,
    "data-focused": on(isFocused),
    "data-pressed": on(isPressed),
    "data-focus-visible": on(isFocusVisible),
    "data-current": on(!!props["aria-current"]),
    "data-disabled": on(props.isDisabled),
  }, props.render, values);
});

export const ToggleButton = forwardRef(function ToggleButton(props, ref) {
  [props, ref] = useContextProps(props, ref, ToggleButtonContext);
  const group = useContext(ToggleGroupStateContext);
  const inGroup = group && props.id != null;
  const [own, setOwn] = useControlled(props.isSelected, props.defaultSelected ?? false, props.onChange);
  const isSelected = inGroup ? group.selectedKeys.has(props.id) : !!own;
  const isDisabled = !!(props.isDisabled || (group && group.isDisabled));
  const toggle = () => { if (inGroup) group.setSelected(props.id, !isSelected); else setOwn(!isSelected); };
  const { pressProps, isPressed } = usePress({ ...props, isDisabled, onPress: (e) => { toggle(); if (props.onPress) props.onPress(e); } }, { readsPressed: readsState(props) });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const values = { isHovered: false, isPressed, isFocused, isSelected, isFocusVisible, isDisabled, state: { isSelected, setSelected: (v) => v !== isSelected && toggle(), toggle } };
  const renderProps = useRenderProps({ ...props, id: undefined, values, defaultClassName: "react-aria-ToggleButton" });
  const radio = inGroup && group.selectionMode === "single";
  const dp = domProps(props, { events: false });
  delete dp.id;
  return element("button", {
    ...mergeProps(dp, renderProps, focusProps, pressProps),
    ref,
    type: "button",
    disabled: isDisabled || undefined,
    role: radio ? "radio" : undefined,
    "aria-checked": radio ? isSelected : undefined,
    "aria-pressed": radio ? undefined : isSelected,
    slot: props.slot || undefined,
    "data-focused": on(isFocused),
    "data-disabled": on(isDisabled),
    "data-pressed": on(isPressed),
    "data-selected": on(isSelected),
    "data-focus-visible": on(isFocusVisible),
  }, props.render, values);
});

export const ToggleButtonGroup = forwardRef(function ToggleButtonGroup(props, ref) {
  [props, ref] = useContextProps(props, ref, ToggleButtonGroupContext);
  const state = useToggleGroupState(props);
  const orientation = props.orientation || "horizontal";
  const renderProps = useRenderProps({ ...props, values: { orientation, isDisabled: state.isDisabled, state }, defaultClassName: "react-aria-ToggleButtonGroup" });
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    ref,
    role: state.selectionMode === "single" ? "radiogroup" : "toolbar",
    "aria-orientation": orientation,
    "aria-disabled": state.isDisabled || undefined,
    slot: props.slot || undefined,
    "data-orientation": orientation,
    "data-disabled": on(props.isDisabled),
  }, props.render, null, createElement(ToggleGroupStateContext.Provider, { value: state }, renderProps.children));
});

// ---- checkable controls (Checkbox, Switch, Radio: a <label> root) ----

function checkableRoot(tag, role, props, ref, { isSelected, isIndeterminate, isDisabled, isReadOnly, isInvalid, isRequired, toggle, defaultClassName, name, value }) {
  const { pressProps, isPressed } = usePress({ ...props, isDisabled: isDisabled || isReadOnly, onPress: toggle, onPressStart: props.onPressStart, onPressEnd: props.onPressEnd, onPressChange: props.onPressChange, onPressUp: props.onPressUp }, { readsPressed: readsState(props) });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const values = { isSelected, isIndeterminate: !!isIndeterminate, isPressed, isHovered: false, isFocused, isFocusVisible, isDisabled: !!isDisabled,
    isReadOnly: !!isReadOnly, isInvalid: !!isInvalid, isRequired: !!isRequired };
  if (role !== "checkbox") delete values.isIndeterminate;
  const renderProps = useRenderProps({ ...props, values, defaultClassName });
  const dp = domProps(props, { events: false });
  const id = dp.id;
  delete dp.id;
  const label = element(tag, {
    ...mergeProps(dp, renderProps, focusProps, pressProps),
    ref,
    id, // (React Aria's input carries it: a <Label htmlFor> elsewhere activates the control)
    role,
    tabIndex: isDisabled ? undefined : 0,
    "aria-checked": isIndeterminate ? "mixed" : !!isSelected,
    "aria-disabled": isDisabled || undefined,
    "aria-readonly": isReadOnly || undefined,
    "aria-invalid": isInvalid || undefined,
    "aria-required": isRequired || undefined,
    $nnLabelable: true,
    slot: props.slot || undefined,
    "data-selected": on(isSelected),
    "data-indeterminate": role === "checkbox" ? on(isIndeterminate) : undefined,
    "data-pressed": on(isPressed),
    "data-focused": on(isFocused),
    "data-focus-visible": on(isFocusVisible),
    "data-disabled": on(isDisabled),
    "data-readonly": on(isReadOnly),
    "data-invalid": on(isInvalid),
    "data-required": on(isRequired),
  }, props.render, values);
  const field = name != null && isSelected ? createElement("input", { type: "hidden", name, value: value ?? "on", form: props.form }) : null;
  return field ? createElement(Fragment, null, label, field) : label;
}

/** A checkbox's state (Checkbox, CheckboxField): its own or its group's. */
function useCheckboxState(props) {
  const group = useContext(CheckboxGroupStateContext);
  const [own, setOwn] = useControlled(props.isSelected, props.defaultSelected ?? false, props.onChange);
  const inGroup = group && props.value != null;
  const isSelected = inGroup ? group.isSelected(props.value) : !!own;
  const isDisabled = !!(props.isDisabled || (group && group.isDisabled));
  const isReadOnly = !!(props.isReadOnly || (group && group.isReadOnly));
  const isInvalid = !!(props.isInvalid || (group && group.isInvalid));
  const toggle = () => {
    if (inGroup) { if (isSelected) group.removeValue(props.value); else group.addValue(props.value); if (props.onChange) props.onChange(!isSelected); }
    else setOwn(!isSelected);
  };
  return { isSelected, isIndeterminate: props.isIndeterminate, isDisabled, isReadOnly, isInvalid, isRequired: props.isRequired, toggle,
    name: inGroup ? group.name ?? props.name : props.name, value: props.value };
}

// React Aria 1.22's field + button pairs (CheckboxField / CheckboxButton, RadioField / RadioButton, SwitchField /
// SwitchButton; HeroUI v3 is built on them): the Field is a <div> holding the control's state and value, its Button
// the pressable <label> (the control) inside it; Checkbox / Radio / Switch are both in one <label>.
const InternalCheckable = createContext(null);
function checkableField(kind, context, useCheckState, defaultClassName, buttonClassName) {
  return forwardRef(function Field(props, ref) {
    [props, ref] = useContextProps(props, ref, context);
    const st = useCheckState(props);
    const values = { isSelected: !!st.isSelected, isDisabled: !!st.isDisabled, isReadOnly: !!st.isReadOnly, isInvalid: !!st.isInvalid, isRequired: !!st.isRequired };
    if (kind === "checkbox") values.isIndeterminate = !!st.isIndeterminate;
    const renderProps = useRenderProps({ ...props, values, defaultClassName });
    const dp = domProps(props, { events: false });
    delete dp.id;
    const descId = useId();
    return element("div", {
      ...mergeProps(dp, renderProps), ref, slot: props.slot || undefined,
      "data-selected": on(st.isSelected), "data-indeterminate": kind === "checkbox" ? on(st.isIndeterminate) : undefined,
      "data-disabled": on(st.isDisabled), "data-readonly": on(st.isReadOnly), "data-invalid": on(st.isInvalid), "data-required": on(st.isRequired),
    }, props.render, values, createElement(Provider, { values: [
      [InternalCheckable, { kind, state: st, props, defaultClassName: buttonClassName, describedBy: descId }],
      [TextContext, { slots: { description: { id: descId } } }],
    ] }, renderProps.children));
  });
}
/** The Button of a field pair: the field's control; alone (no Field around it) it is the standalone control. */
function checkableButton(kind, Standalone) {
  return forwardRef(function Button(props, ref) {
    const field = useContext(InternalCheckable);
    if (!field || field.kind !== kind) return createElement(Standalone, { ...props, ref });
    const st = field.state;
    // the inner control is its own: a pair inside a Field does not nest another (its Field took the Field context)
    return createElement(InternalCheckable.Provider, { value: null }, checkableRoot("label", kind, { ...props, id: props.id ?? field.props.id,
      "aria-describedby": props["aria-describedby"] ?? field.describedBy }, ref, {
      ...st, toggle: st.toggle, defaultClassName: field.defaultClassName,
    }));
  });
}

export const Checkbox = forwardRef(function Checkbox(props, ref) {
  [props, ref] = useContextProps(props, ref, CheckboxContext);
  const st = useCheckboxState(props);
  return checkableRoot("label", "checkbox", props, ref, { ...st, defaultClassName: "react-aria-Checkbox" });
});
export const CheckboxField = checkableField("checkbox", CheckboxFieldContext, useCheckboxState, "react-aria-CheckboxField", "react-aria-CheckboxButton");
export const CheckboxButton = checkableButton("checkbox", Checkbox);

export const CheckboxGroup = forwardRef(function CheckboxGroup(props, ref) {
  [props, ref] = useContextProps(props, ref, CheckboxGroupContext);
  const state = useCheckboxGroupState(props);
  // the Form's server errors for its name (react-stately's state does isInvalid and validate())
  const server = useFieldValidation({ name: props.name }, state.value).serverError;
  const shown = server || state.displayValidation || { isInvalid: state.isInvalid, validationErrors: [], validationDetails: {} };
  const isInvalid = !!(state.isInvalid || shown.isInvalid);
  const labelId = useId(), descId = useId(), id = useId(props.id);
  const [labelRef, hasLabel] = useSlot(!props["aria-label"] && !props["aria-labelledby"]);
  const values = { isDisabled: state.isDisabled, isReadOnly: state.isReadOnly, isRequired: !!props.isRequired, isInvalid, state };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-CheckboxGroup" });
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    ref, id, role: "group", "aria-labelledby": props["aria-labelledby"] || (hasLabel ? labelId : undefined),
    slot: props.slot || undefined,
    "data-readonly": on(state.isReadOnly), "data-required": on(props.isRequired), "data-invalid": on(isInvalid), "data-disabled": on(props.isDisabled),
  }, props.render, values, createElement(Provider, { values: [
    [CheckboxGroupStateContext, { ...state, isInvalid, name: props.name }],
    [LabelContext, { id: labelId, elementType: "span", ref: labelRef }],
    [TextContext, { slots: { description: { id: descId }, errorMessage: {} } }],
    [FieldErrorContext, shown],
  ] }, renderProps.children));
});

function useSwitchState(props) {
  const [isSelected, set] = useControlled(props.isSelected, props.defaultSelected ?? false, props.onChange);
  return { isSelected: !!isSelected, isDisabled: props.isDisabled, isReadOnly: props.isReadOnly, isInvalid: props.isInvalid, isRequired: props.isRequired,
    toggle: () => set(!isSelected), name: props.name, value: props.value };
}
export const Switch = forwardRef(function Switch(props, ref) {
  [props, ref] = useContextProps(props, ref, SwitchContext);
  return checkableRoot("label", "switch", props, ref, { ...useSwitchState(props), defaultClassName: "react-aria-Switch" });
});
export const SwitchField = checkableField("switch", SwitchFieldContext, useSwitchState, "react-aria-SwitchField", "react-aria-SwitchButton");
export const SwitchButton = checkableButton("switch", Switch);

export const RadioGroup = forwardRef(function RadioGroup(props, ref) {
  [props, ref] = useContextProps(props, ref, RadioGroupContext);
  const stately = useRadioGroupState(props);
  const server = useFieldValidation({ name: props.name }, stately.selectedValue).serverError;
  const shown = server || stately.displayValidation || { isInvalid: stately.isInvalid, validationErrors: [], validationDetails: {} };
  const state = server ? { ...stately, isInvalid: true } : stately;
  const labelId = useId(), descId = useId(), id = useId(props.id);
  const [labelRef, hasLabel] = useSlot(!props["aria-label"] && !props["aria-labelledby"]);
  const orientation = props.orientation || "vertical";
  const values = { orientation, isDisabled: state.isDisabled, isReadOnly: state.isReadOnly, isRequired: state.isRequired, isInvalid: state.isInvalid, state };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-RadioGroup" });
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    ref, id, role: "radiogroup", "aria-orientation": orientation, "aria-labelledby": props["aria-labelledby"] || (hasLabel ? labelId : undefined),
    "aria-disabled": state.isDisabled || undefined, "aria-readonly": state.isReadOnly || undefined, "aria-required": state.isRequired || undefined,
    slot: props.slot || undefined,
    "data-orientation": orientation, "data-invalid": on(state.isInvalid), "data-disabled": on(state.isDisabled),
    "data-readonly": on(state.isReadOnly), "data-required": on(state.isRequired),
  }, props.render, values, createElement(Provider, { values: [
    [RadioGroupStateContext, state],
    [LabelContext, { id: labelId, elementType: "span", ref: labelRef }],
    [TextContext, { slots: { description: { id: descId }, errorMessage: {} } }],
    [FieldErrorContext, shown],
  ] }, renderProps.children, props.name != null && state.selectedValue != null
    ? createElement("input", { type: "hidden", name: props.name, value: String(state.selectedValue), form: props.form }) : null));
});

function useRadioState(props) {
  const state = useContext(RadioGroupStateContext);
  const isSelected = !!state && state.selectedValue === props.value;
  const isDisabled = !!(props.isDisabled || (state && state.isDisabled));
  return { isSelected, isDisabled, isReadOnly: state && state.isReadOnly, isInvalid: state && state.isInvalid, isRequired: state && state.isRequired,
    toggle: () => { if (state && !isSelected && !isDisabled) state.setSelectedValue(props.value); } };
}
export const Radio = forwardRef(function Radio(props, ref) {
  [props, ref] = useContextProps(props, ref, RadioContext);
  return checkableRoot("label", "radio", props, ref, { ...useRadioState(props), defaultClassName: "react-aria-Radio" });
});
export const RadioField = checkableField("radio", RadioFieldContext, useRadioState, "react-aria-RadioField", "react-aria-RadioButton");
export const RadioButton = checkableButton("radio", Radio);

// ---- text and fields ----

/** A field's root <div>: React Aria passes the field's label and description to its input, not the root. */
function fieldRootProps(p) {
  const dp = domProps(p, { events: false });
  for (const k of ["id", "aria-label", "aria-labelledby", "aria-describedby", "aria-details"]) delete dp[k];
  return dp;
}

export const Label = forwardRef(function Label(props, ref) {
  [props, ref] = useContextProps(props, ref, LabelContext);
  const { elementType = "label", isHidden, ...rest } = props;
  if (isHidden) return null;
  return createElement(elementType, { className: "react-aria-Label", ...rest, ref });
});

export const Text = forwardRef(function Text(props, ref) {
  [props, ref] = useContextProps(props, ref, TextContext);
  const { elementType = "span", ...rest } = props;
  return createElement(elementType, { className: "react-aria-Text", ...rest, ref });
});

export const Heading = forwardRef(function Heading(props, ref) {
  [props, ref] = useContextProps(props, ref, HeadingContext);
  const { children, level = 3, className, ...rest } = props;
  return createElement(`h${level}`, { ...rest, ref, className: className ?? "react-aria-Heading" }, children);
});

export const Header = forwardRef(function Header(props, ref) {
  [props, ref] = useContextProps(props, ref, HeaderContext);
  return createElement("header", { className: "react-aria-Header", ...props, ref }, props.children);
});

export const Keyboard = forwardRef(function Keyboard(props, ref) {
  [props, ref] = useContextProps(props, ref, KeyboardContext);
  return createElement("kbd", { dir: "ltr", ...props, ref });
});

export const Separator = forwardRef(function Separator(props, ref) {
  [props, ref] = useContextProps(props, ref, SeparatorContext);
  const { elementType, orientation, style, className, slot, render, ...rest } = props;
  let tag = elementType || "hr";
  if (tag === "hr" && orientation === "vertical") tag = "div";
  return element(tag, {
    ...domProps(rest),
    role: "separator",
    "aria-orientation": orientation === "vertical" ? "vertical" : undefined,
    style, className: className ?? "react-aria-Separator", ref, slot: slot || undefined,
  }, render, null);
});

function useInputish(props, ref, context, defaultClassName) {
  [props, ref] = useContextProps(props, ref, context);
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const isInvalid = !!props["aria-invalid"] && props["aria-invalid"] !== "false";
  const values = { isHovered: false, isFocused, isFocusVisible, isDisabled: props.disabled || false, isInvalid };
  const renderProps = useRenderProps({ ...props, values, defaultClassName });
  const { isInvalid: _i, isDisabled: _d, isReadOnly: _r, isRequired: _q, onPress, onHoverStart, onHoverEnd, onHoverChange, render, className: _c, style: _s, children: _k, ...rest } = props;
  return { rest, ref, values, attrs: {
    ...mergeProps(rest, renderProps, focusProps),
    ref,
    "data-focused": on(isFocused),
    "data-disabled": on(props.disabled),
    "data-focus-visible": on(isFocusVisible),
    "data-invalid": on(isInvalid),
  }, render };
}

export const Input = forwardRef(function Input(props, ref) {
  const i = useInputish(props, ref, InputContext, "react-aria-Input");
  return element("input", i.attrs, i.render, i.values);
});
export const TextArea = forwardRef(function TextArea(props, ref) {
  const i = useInputish(props, ref, TextAreaContext, "react-aria-TextArea");
  return element("textarea", i.attrs, i.render, i.values);
});

/** The input props a field hands its Input / TextArea (React Aria's useTextField, without its DOM). */
function useFieldInput(props, { value, setValue, labelId, inputId, descriptionId, errorId, isInvalid, validation, type = "text", extra }) {
  const v = validation ? validation.inputProps : {};
  const onBlur = v.onBlur && props.onBlur ? (e) => { props.onBlur(e); v.onBlur(e); } : v.onBlur || props.onBlur;
  return {
    ref: v.ref,
    onInvalid: v.onInvalid,
    id: inputId,
    type,
    name: props.name, form: props.form,
    value: value ?? "",
    onChange: (e) => setValue(e && e.target && e.target.value !== undefined ? e.target.value : e && e.value !== undefined ? e.value : ""),
    disabled: props.isDisabled || undefined,
    readOnly: props.isReadOnly || undefined,
    required: validation && validation.inputProps.required,
    "aria-required": props.isRequired || undefined,
    "aria-invalid": isInvalid || undefined,
    "aria-labelledby": props["aria-labelledby"],
    "aria-label": props["aria-label"],
    "aria-describedby": [descriptionId, isInvalid ? errorId : null, props["aria-describedby"]].filter(Boolean).join(" ") || undefined,
    placeholder: props.placeholder,
    inputMode: props.inputMode, autoComplete: props.autoComplete, autoCapitalize: props.autoCapitalize, autoCorrect: props.autoCorrect,
    spellCheck: props.spellCheck, maxLength: props.maxLength, minLength: props.minLength, pattern: props.pattern, enterKeyHint: props.enterKeyHint,
    onFocus: props.onFocus, onBlur, onKeyDown: props.onKeyDown, onKeyUp: props.onKeyUp,
    ...extra,
    ...props.$fieldInput,
  };
}

// ---- validation (react-stately's useFormValidationState + react-aria's useFormValidation, on native's constraint
// validation: forms.js gives inputs `validity`, `validationMessage`, setCustomValidity and a submit's `invalid` events) ----

const VALIDITY_KEYS = ["badInput", "customError", "patternMismatch", "rangeOverflow", "rangeUnderflow", "stepMismatch", "tooLong", "tooShort",
  "typeMismatch", "valueMissing"];
const VALID_DETAILS = Object.freeze({ ...Object.fromEntries(VALIDITY_KEYS.map((k) => [k, false])), valid: true });
const CUSTOM_DETAILS = Object.freeze({ ...VALID_DETAILS, customError: true, valid: false });
const VALID = Object.freeze({ isInvalid: false, validationErrors: [], validationDetails: VALID_DETAILS });
const errorList = (v) => (v == null || typeof v === "boolean" ? [] : (Array.isArray(v) ? v : [v]).filter((x) => x != null && x !== ""));
const invalidWith = (errors) => (errors.length ? { isInvalid: true, validationErrors: errors, validationDetails: CUSTOM_DETAILS } : null);
const sameValidation = (a, b) => a === b || (!!a && !!b && a.isInvalid === b.isInvalid && a.validationErrors.length === b.validationErrors.length
  && a.validationErrors.every((e, i) => e === b.validationErrors[i]));
/** An input's own (built-in) validity as React Aria reads it: its flags and Chrome's message. */
function nativeValidity(el) {
  const v = el && el.validity;
  if (!v || v.valid) return VALID;
  const details = { ...VALID_DETAILS, valid: false };
  for (const k of VALIDITY_KEYS) details[k] = !!v[k];
  return { isInvalid: true, validationErrors: el.validationMessage ? [el.validationMessage] : [], validationDetails: details };
}
let focusingInvalid = false; // a submit's first invalid field takes focus (React Aria's onInvalid)

/**
 * A field's validation, React Aria's: `isInvalid` (controlled) first, then the Form's `validationErrors` for the field's
 * `name` (until the user changes the value or the form gets new ones), then `validate(value)`, then the input's own
 * (`required`, `type`, `minLength`…). validationBehavior "native" (React Aria's default, or the Form's): the errors are
 * the input's custom validity, so a submit stops at the field as Chrome's does, and they show once a submit finds it
 * invalid (its `invalid` event, prevented: the FieldError replaces native's bubble) and then on each blur; "aria": they
 * show as they are and the submit goes on. Returns the displayed validation (FieldErrorContext) and the input's props.
 */
export function useFieldValidation(props, value) {
  const form = useContext(FormContext);
  const behavior = props.validationBehavior ?? (form && form.validationBehavior) ?? "native";
  const native = behavior === "native";
  const server = useContext(FormValidationContext) || {};
  const { name, validate } = props;
  const [cleared, setCleared] = useState(false);
  const [lastServer, setLastServer] = useState(server);
  if (server !== lastServer) { setLastServer(server); setCleared(false); }
  const serverErrors = useMemo(() => (name ? (Array.isArray(name) ? name.flatMap((n) => errorList(server[n])) : errorList(server[name])) : []), [server, name]);
  const controlled = props.isInvalid !== undefined || props.validationState !== undefined
    ? { isInvalid: !!props.isInvalid || props.validationState === "invalid", validationErrors: [], validationDetails: CUSTOM_DETAILS } : null;
  // a change of the value (the user's) hides the server's errors, as React Aria's commitValidation does
  const valueKey = value instanceof Set ? [...value].join("\u0000") : Array.isArray(value) ? value.join("\u0000") : value;
  const lastValue = useRef(valueKey);
  if (!Object.is(lastValue.current, valueKey)) {
    lastValue.current = valueKey;
    if (!cleared && serverErrors.length) setCleared(true);
  }
  const serverError = cleared ? null : invalidWith(serverErrors);
  const clientError = useMemo(() => (typeof validate === "function" && value != null ? invalidWith(errorList(validate(value))) : null), [validate, value]);
  const realtime = controlled || serverError || clientError;
  const [committed, setCommitted] = useState(null); // native: what the last submit / blur found (null: not yet)
  const input = useRef(null);
  const custom = useRef("");
  // native: the errors React Aria knows are the input's custom validity (setCustomValidity), so native's submit
  // validation stops at the field and the input matches :invalid
  const message = native && realtime && realtime.isInvalid ? realtime.validationErrors.join(" ") || "Invalid value." : "";
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || message === custom.current || typeof el.setCustomValidity !== "function") return;
    custom.current = message;
    el.setCustomValidity(message);
  });
  const commit = (el) => {
    const next = clientError || nativeValidity(el);
    setCommitted((old) => (old && sameValidation(old, next) ? old : next));
  };
  const display = controlled
    || serverError
    || (native ? committed || VALID : clientError || VALID);
  const inputProps = {
    ref: input,
    required: props.isRequired && native ? true : undefined,
    onInvalid: native ? (e) => {
      const el = (e && e.currentTarget && e.currentTarget.validity ? e.currentTarget : e && e.target) || input.current;
      commit(el);
      if (e && !e.defaultPrevented) {
        if (e.preventDefault) e.preventDefault();
        if (!focusingInvalid) {
          focusingInvalid = true;
          setTimeout(() => { focusingInvalid = false; }, 0);
          if (el && el.focus) el.focus();
        }
      }
    } : undefined,
    onBlur: native ? () => { if (committed) commit(input.current); } : undefined,
  };
  return { display, inputProps, serverError };
}

function useTextFieldState(props, ctxProps, ref, context) {
  [props, ref] = useContextProps(props, ref, context);
  const auto = useContext(FieldInputContext);
  if (auto) {
    const { value: v, onChange, ...attrs } = auto;
    props = { ...props, value: v, onChange: props.onChange ? (x) => { onChange(x); props.onChange(x); } : onChange, $fieldInput: attrs };
  }
  const [value, setRaw] = useControlled(props.value, props.defaultValue ?? "", props.onChange);
  const inputId = useId(props.id), labelId = useId(), descriptionId = useId(), errorId = useId();
  const validation = useFieldValidation(props, value);
  const isInvalid = validation.display.isInvalid;
  return { props, ref, value, setValue: setRaw, inputId, labelId, descriptionId, errorId, isInvalid, validation };
}

export const TextField = forwardRef(function TextField(props, ref) {
  const s = useTextFieldState(props, null, ref, TextFieldContext);
  const p = s.props;
  const values = { isDisabled: !!p.isDisabled, isInvalid: s.isInvalid, isReadOnly: !!p.isReadOnly, isRequired: !!p.isRequired };
  const renderProps = useRenderProps({ ...p, values, defaultClassName: "react-aria-TextField" });
  const inputProps = useFieldInput(p, { ...s, type: p.type || "text" });
  const dp = fieldRootProps(p);
  return element("div", {
    ...dp, ...renderProps, ref: s.ref, slot: p.slot || undefined,
    "data-disabled": on(p.isDisabled), "data-invalid": on(s.isInvalid), "data-readonly": on(p.isReadOnly), "data-required": on(p.isRequired),
  }, p.render, values, createElement(Provider, { values: [
    [LabelContext, { id: s.labelId, htmlFor: s.inputId }],
    [InputContext, inputProps],
    [TextAreaContext, { ...inputProps, type: undefined }],
    [GroupContext, { role: "presentation", isInvalid: s.isInvalid, isDisabled: !!p.isDisabled }],
    [TextContext, { slots: { description: { id: s.descriptionId }, errorMessage: { id: s.errorId } } }],
    [FieldErrorContext, s.validation.display],
  ] }, renderProps.children));
});

export const SearchField = forwardRef(function SearchField(props, ref) {
  const s = useTextFieldState(props, null, ref, SearchFieldContext);
  const p = s.props;
  const clear = () => { s.setValue(""); if (p.onClear) p.onClear(); };
  const values = { isEmpty: (s.value ?? "") === "", isDisabled: !!p.isDisabled, isInvalid: s.isInvalid, isReadOnly: !!p.isReadOnly, isRequired: !!p.isRequired };
  const renderProps = useRenderProps({ ...p, values, defaultClassName: "react-aria-SearchField" });
  const inputProps = useFieldInput(p, { ...s, type: "search", extra: {
    onKeyDown: (e) => {
      if (p.onKeyDown) p.onKeyDown(e);
      if (e.key === "Enter" && p.onSubmit) p.onSubmit(s.value);
      if (e.key === "Escape" && s.value) clear();
    },
  } });
  const dp = fieldRootProps(p);
  return element("div", {
    ...dp, ...renderProps, ref: s.ref, slot: p.slot || undefined,
    "data-empty": on(values.isEmpty), "data-disabled": on(p.isDisabled), "data-invalid": on(s.isInvalid), "data-readonly": on(p.isReadOnly), "data-required": on(p.isRequired),
  }, p.render, values, createElement(Provider, { values: [
    [LabelContext, { id: s.labelId, htmlFor: s.inputId }],
    [InputContext, inputProps],
    [ButtonContext, { onPress: clear, "aria-label": "Clear search", excludeFromTabOrder: true, isDisabled: p.isDisabled || p.isReadOnly, preventFocusOnPress: true }],
    [GroupContext, { isInvalid: s.isInvalid, isDisabled: !!p.isDisabled }],
    [TextContext, { slots: { description: { id: s.descriptionId }, errorMessage: { id: s.errorId } } }],
    [FieldErrorContext, s.validation.display],
  ] }, renderProps.children));
});

export const FieldError = forwardRef(function FieldError(props, ref) {
  const v = useContext(FieldErrorContext);
  if (!v || !v.isInvalid) return null;
  const { elementType = "span", ...rest } = props;
  const renderProps = useRenderProps({ ...rest, defaultClassName: "react-aria-FieldError", defaultChildren: (v.validationErrors || []).join(" "), values: v });
  if (!renderProps.children) return null;
  return createElement(Text, { slot: "errorMessage", elementType, ...domProps(rest), ...renderProps, ref });
});

export const Group = forwardRef(function Group(props, ref) {
  [props, ref] = useContextProps(props, ref, GroupContext);
  const { isDisabled, isInvalid, isReadOnly } = props;
  const { focusProps, isFocused, isFocusVisible } = useFocusRing({ within: true });
  const values = { isFocusWithin: isFocused, isFocusVisible, isDisabled: !!isDisabled, isInvalid: !!isInvalid, isReadOnly: !!isReadOnly, isHovered: false };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Group" });
  return element("div", {
    ...mergeProps(domProps(props), renderProps, focusProps),
    ref, role: props.role ?? "group", slot: props.slot ?? undefined,
    "data-focus-within": on(isFocused), "data-focus-visible": on(isFocusVisible), "data-disabled": on(isDisabled),
    "data-invalid": on(isInvalid), "data-readonly": on(isReadOnly),
  }, props.render, values);
});

const NO_ERRORS = {};
export const Form = forwardRef(function Form(props, ref) {
  const { validationErrors, validationBehavior = "native", children, className, ...rest } = props;
  // the server's errors by field name (a field shows its own until the user changes it), React Aria's
  return createElement("form", { noValidate: validationBehavior !== "native", ...rest, ref, className: className || "react-aria-Form" },
    createElement(FormContext.Provider, { value: { ...props, validationBehavior } },
      createElement(FormValidationContext.Provider, { value: validationErrors ?? NO_ERRORS }, children)));
});

function useRange(props, defaultClassName, role, context) {
  const { value = 0, minValue = 0, maxValue = 100, isIndeterminate = false, formatOptions = { style: "percent" } } = props;
  const percentage = isIndeterminate ? undefined : ((Math.min(Math.max(value, minValue), maxValue) - minValue) / (maxValue - minValue || 1)) * 100;
  let valueText = props.valueLabel;
  if (valueText === undefined && !isIndeterminate) {
    try { valueText = new Intl.NumberFormat(undefined, formatOptions).format(formatOptions.style === "percent" ? (percentage ?? 0) / 100 : value); } catch { valueText = String(value); }
  }
  const labelId = useId();
  const id = useId(props.id);
  const [labelRef, hasLabel] = useSlot(!props["aria-label"] && !props["aria-labelledby"]);
  const renderProps = useRenderProps({ ...props, defaultClassName, values: { percentage, valueText, isIndeterminate } });
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    id,
    slot: props.slot || undefined,
    role,
    "aria-valuenow": isIndeterminate ? undefined : value, "aria-valuemin": minValue, "aria-valuemax": maxValue,
    "aria-valuetext": isIndeterminate ? undefined : valueText,
    "aria-labelledby": props["aria-labelledby"] || (hasLabel ? `${labelId} ${id}` : undefined),
  }, props.render, null, createElement(LabelContext.Provider, { value: { id: labelId, elementType: "span", ref: labelRef } }, renderProps.children));
}
export const ProgressBar = forwardRef(function ProgressBar(props, ref) {
  [props, ref] = useContextProps(props, ref, ProgressBarContext);
  return useRange({ ...props, ref }, "react-aria-ProgressBar", "progressbar");
});
export const Meter = forwardRef(function Meter(props, ref) {
  [props, ref] = useContextProps(props, ref, MeterContext);
  return useRange({ ...props, ref }, "react-aria-Meter", "meter");
});

// ---- breadcrumbs (a list of items; the last is current) ----
const BreadcrumbContext = createContext(null);
export const Breadcrumbs = forwardRef(function Breadcrumbs(props, ref) {
  [props, ref] = useContextProps(props, ref, BreadcrumbsContext);
  const { items, children, onAction, isDisabled } = props;
  // each crumb's key (onAction's): its `id`, else its item's id (`items`)
  const list = items ? [...items].map((item, i) => {
    const el = typeof children === "function" ? children(item) : null;
    const id = (el && el.props && el.props.id) ?? item.id ?? item.key ?? i;
    return el ? { el: el.key == null ? { ...el, key: String(id) } : el, id } : null;
  }).filter(Boolean) : (Array.isArray(children) ? children : [children]).flat().filter(Boolean).map((el) => ({ el, id: el.props && el.props.id }));
  const last = list.length - 1;
  return createElement("ol", { ...domProps(props), ref, className: props.className ?? "react-aria-Breadcrumbs", style: props.style, "data-rac": "" },
    list.map(({ el, id }, i) => createElement(BreadcrumbContext.Provider, { key: el.key ?? i, value: { isCurrent: i === last, isDisabled, onAction, id } }, el)));
});

export const Breadcrumb = forwardRef(function Breadcrumb(props, ref) {
  const ctx = useContext(BreadcrumbContext) || {};
  const isCurrent = !!ctx.isCurrent;
  const isDisabled = !!ctx.isDisabled || isCurrent;
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-Breadcrumb", values: { isDisabled, isCurrent } });
  const dp = domProps(props);
  delete dp.id;
  return element("li", { ...dp, ...renderProps, ref, "data-disabled": on(isDisabled), "data-current": on(isCurrent) }, props.render, null,
    createElement(LinkContext.Provider, { value: {
      "aria-current": isCurrent ? "page" : null, isDisabled: isDisabled || isCurrent,
      onPress: () => { if (ctx.onAction && ctx.id != null) ctx.onAction(ctx.id); },
    } }, renderProps.children));
});

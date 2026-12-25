// react-aria-components' Slider, dragged natively (SPEC §10.1) through the Base UI slider protocol (base-ui/slider.js,
// iOS Presentation/NNSlider, Android dom/NNSliders): the control carries `$nnSlider`; SliderThumb is the "slider-thumb"
// part and SliderFill the "slider-indicator"; native moves them with the finger and sends `valueChange` / `valueCommitted`.
// The control is the SliderTrack when the thumbs are inside it (React Aria's docs), else the Slider (shadcn's thumbs are
// the track's siblings, placed over the Slider's box as React Aria's absolute `left: n%` puts them).
// State: react-stately's useSliderState (values, getThumbPercent, …: what render props read).
import { createContext, createElement, forwardRef, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSliderState } from "react-stately/useSliderState";
import { Provider, domProps, element, mergeProps, on, useContextProps, useFocusRing, useId, useRenderProps, useSlot } from "./utils.js";
import { LabelContext } from "./controls.js";

export const SliderContext = createContext(null);
export const SliderStateContext = createContext(null);
export const SliderTrackContext = createContext(null);
export const SliderOutputContext = createContext(null);
export const SliderFillContext = createContext(null);
const InternalContext = createContext(null);
const InTrack = createContext(false);

export const Slider = forwardRef(function Slider(props, ref) {
  [props, ref] = useContextProps(props, ref, SliderContext);
  const numberFormatter = useMemo(() => new Intl.NumberFormat(undefined, props.formatOptions), [props.formatOptions]);
  const state = useSliderState({ ...props, numberFormatter });
  const [thumbsInTrack, setThumbsInTrack] = useState(false);
  const labelId = useId(), outputId = useId(), id = useId(props.id);
  const [labelRef, hasLabel] = useSlot(!props["aria-label"] && !props["aria-labelledby"]);
  const committed = useRef(null);
  const native = {
    $nnSlider: { min: state.getThumbMinValue(0), max: state.getThumbMaxValue(state.values.length - 1), step: state.step, values: state.values,
      orientation: state.orientation, disabled: state.isDisabled, thumbAlignment: "center", minSteps: 0 },
    onValueChange: (e) => {
      const next = Array.isArray(e.value) ? e.value : [e.value];
      next.forEach((v, i) => { if (v !== state.values[i]) state.setThumbValue(i, v); });
      committed.current = next;
    },
    onValueCommitted: (e) => {
      const v = Array.isArray(e.value) ? e.value : committed.current || state.values;
      if (props.onChangeEnd) props.onChangeEnd(v.length > 1 || Array.isArray(props.value ?? props.defaultValue) ? v : v[0]);
    },
  };
  const values = { orientation: state.orientation, isDisabled: state.isDisabled, state };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Slider" });
  const dp = domProps(props, { events: false });
  delete dp.id;
  const internal = { state, native, thumbsInTrack, setThumbsInTrack, labelId, outputId, hasLabel };
  const hidden = props.name != null ? state.values.map((v, i) => createElement("input", { key: i, type: "hidden", name: props.name, value: String(v), form: props.form })) : null;
  return element("div", {
    ...mergeProps(dp, renderProps, thumbsInTrack ? null : native),
    ref, id, role: "group", "aria-labelledby": props["aria-labelledby"] || (hasLabel ? labelId : undefined), slot: props.slot || undefined,
    "data-orientation": state.orientation, "data-disabled": on(state.isDisabled),
  }, props.render, values, createElement(Provider, { values: [
    [SliderStateContext, state],
    [InternalContext, internal],
    [LabelContext, { id: labelId, ref: labelRef }],
  ] }, renderProps.children, hidden));
});

export const SliderTrack = forwardRef(function SliderTrack(props, ref) {
  const s = useContext(InternalContext);
  const state = s.state;
  const values = { state, orientation: state.orientation, isDisabled: state.isDisabled, isHovered: false };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-SliderTrack" });
  return element("div", {
    ...mergeProps(domProps(props, { events: false }), renderProps, s.thumbsInTrack ? s.native : null),
    style: { position: "relative", touchAction: "none", ...renderProps.style },
    ref, $nnPart: "slider-track",
    "data-orientation": state.orientation || undefined, "data-disabled": on(state.isDisabled),
  }, props.render, values, createElement(InTrack.Provider, { value: true }, renderProps.children));
});

export const SliderFill = forwardRef(function SliderFill(props, ref) {
  const s = useContext(InternalContext);
  const state = s.state;
  const n = state.values.length;
  const start = n > 1 ? state.getThumbPercent(0) * 100 : 0;
  const end = n > 0 ? state.getThumbPercent(n - 1) * 100 : 0;
  const from = Math.min(start, end), size = Math.max(0, Math.max(start, end) - from);
  const vertical = state.orientation === "vertical";
  const defaultStyle = vertical
    ? { position: "absolute", bottom: `${from}%`, height: `${size}%`, width: "100%" }
    : { position: "absolute", insetInlineStart: `${from}%`, width: `${size}%`, height: "100%" };
  const renderProps = useRenderProps({ ...props, defaultStyle, defaultClassName: "react-aria-SliderFill",
    values: { orientation: state.orientation, isDisabled: state.isDisabled, isHovered: false, state } });
  return element("div", {
    ...domProps(props, { events: false }), ...renderProps, ref, $nnPart: "slider-indicator",
    "data-orientation": state.orientation || undefined, "data-disabled": on(state.isDisabled),
  }, props.render, null);
});

export const SliderThumb = forwardRef(function SliderThumb(props, ref) {
  const s = useContext(InternalContext);
  const inTrack = useContext(InTrack);
  const state = s.state;
  const index = props.index || 0;
  useLayoutEffect(() => { if (index === 0 && inTrack !== s.thumbsInTrack) s.setThumbsInTrack(inTrack); });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const isDisabled = !!(props.isDisabled || state.isDisabled);
  const isDragging = state.isThumbDragging(index);
  const vertical = state.orientation === "vertical";
  const pct = state.getThumbPercent(index) * 100;
  const values = { state, isHovered: false, isDragging, isFocused, isFocusVisible, isDisabled };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-SliderThumb" });
  return element("div", {
    ...mergeProps(domProps(props, { events: false }), renderProps, focusProps),
    // native centres the thumb on its value (React Aria's `left: n%` + translate(-50%, -50%) would move it a second time)
    style: { position: "absolute", [vertical ? "top" : "left"]: `${vertical ? 100 - pct : pct}%`, touchAction: "none", ...renderProps.style },
    ref, $nnPart: "slider-thumb", role: "slider", tabIndex: isDisabled ? undefined : 0,
    "aria-valuenow": state.values[index], "aria-valuemin": state.getThumbMinValue(index), "aria-valuemax": state.getThumbMaxValue(index),
    "aria-valuetext": state.getThumbValueLabel(index), "aria-orientation": state.orientation, "aria-disabled": isDisabled || undefined,
    "aria-labelledby": props["aria-labelledby"] || (s.hasLabel ? s.labelId : undefined),
    "data-dragging": on(isDragging), "data-focused": on(isFocused), "data-focus-visible": on(isFocusVisible), "data-disabled": on(isDisabled),
  }, props.render, values);
});

export const SliderOutput = forwardRef(function SliderOutput(props, ref) {
  const s = useContext(InternalContext);
  const state = s.state;
  const defaultChildren = state.values.length === 1 ? state.getThumbValueLabel(0) : state.values.map((_, i) => state.getThumbValueLabel(i)).join(" – ");
  const renderProps = useRenderProps({ ...props, defaultChildren, defaultClassName: "react-aria-SliderOutput",
    values: { state, orientation: state.orientation, isDisabled: state.isDisabled } });
  return element("output", {
    ...mergeProps(domProps(props), renderProps), ref, id: s.outputId, "aria-live": "off",
    "data-orientation": state.orientation || undefined, "data-disabled": on(state.isDisabled),
  }, props.render, null);
});

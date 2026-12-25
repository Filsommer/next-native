// @ui-sdk/react/slider: dragged natively, as the Base UI Slider shim (base-ui/slider.js): SliderControl carries
// `$nnSlider` (min, max, step, values, orientation; center or edge alignment); native (NNSlider)
// tracks the finger with a pan and a tap, moves the thumbs ($nnPart slider-thumb) and sizes the indicator
// (slider-indicator) in the same frame, and reports `valueChange` / `valueCommitted`, so onValueChange(value, details)
// (reason drag, details.thumb) and onValueCommit follow; data-dragging marks the parts meanwhile. The value keeps its
// shape (a number or an array); a named slider submits it through a hidden input (a range as "a/b"). The thumb is the
// role="slider" element (UI SDK's hidden range input). `controller` (createSliderController()): getValue / setValue
// (clamped, snapped to the step and sorted; reason imperative) / focus. Not kept: keyboard steps, `largeStep`.
import { createContext, createElement, useContext, useState } from "react";
import { formatNumber, useFieldControl } from "./controls-utils.js";
import { changeDetails, createControlController, flag, hiddenInput, named, part, useControlled, useController, writeDetails } from "./utils.js";

const SliderContext = createContext(null);
const decimals = (step) => { const s = String(step); const i = s.indexOf("."); return i < 0 ? 0 : s.length - i - 1; };
const pct = (v, min, max) => (max <= min ? 0 : ((Math.min(Math.max(v, min), max) - min) / (max - min)) * 100);
const r4 = (p) => Math.round(p * 1e4) / 1e4;

function Slider(props) {
  const { value, defaultValue, onValueChange, onValueCommit, min = 0, max = 100, step = 1, largeStep, minStepsBetweenThumbs = 0,
    thumbAlignment = "center", orientation: o, disabled, readOnly = false, required = false, name, form, format, locale, controller, debug, ...rest } = props;
  const fc = useFieldControl({ id: rest.id, required }, false);
  const orientation = o === "vertical" ? "vertical" : "horizontal";
  const [current, setValue] = useControlled(value, defaultValue ?? min, onValueChange);
  const [active, setActive] = useState(null);
  const range = Array.isArray(current);
  const values = range ? current : [current ?? min];
  const off = !!(disabled || (fc && fc.disabled));
  const fmt = (v) => (typeof format === "function" ? format(v) : formatNumber(v, locale, format || { maximumFractionDigits: decimals(step) }));
  const shared = { disabled: off, readOnly: !!readOnly, required: !!required, dragging: active !== null, orientation };
  const state = { value: current, ...shared };
  const attrs = {
    "data-orientation": orientation, "data-disabled": flag(off), "data-readonly": flag(readOnly), "data-required": flag(required),
    "data-dragging": flag(active !== null),
  };
  const thumbOf = (next) => { const i = next.findIndex((v, k) => v !== values[k]); return i < 0 ? 0 : i; };
  const s = {
    value: current, values, min, max, step, orientation, thumbAlignment, off: off || !!readOnly, minSteps: minStepsBetweenThumbs, active, shared, attrs, fmt,
    field: range ? null : fc,
    change(next, index) {
      const d = changeDetails("drag");
      d.thumb = index ?? thumbOf(next);
      if (setValue(range ? next : next[0], d)) setActive(d.thumb);
    },
    commit(next) {
      const thumb = active ?? thumbOf(next);
      setActive(null);
      if (onValueCommit) { const d = changeDetails("drag"); d.thumb = thumb; onValueCommit(range ? next : next[0], d); }
    },
  };
  const snap = (v) => {
    const n = Math.min(max, Math.max(min, Number(v)));
    const k = Math.round((n - min) / step) * step + min;
    return Number(Math.min(max, k).toFixed(decimals(step)));
  };
  useController(controller, {
    getValue: () => current,
    setValue: (v, o) => {
      if (off || readOnly) return false;
      const next = range ? [...(Array.isArray(v) ? v : [v])].map(snap).sort((a, b) => a - b) : snap(Array.isArray(v) ? v[0] : v);
      if (range ? next.length === values.length && next.every((x, i) => x === values[i]) : next === values[0]) return false;
      const d = writeDetails(o);
      d.thumb = range ? thumbOf(next) : 0;
      return setValue(next, d);
    },
    focus: () => {},
  }, "Slider");
  const field = name ?? (fc ? fc.name : undefined);
  return createElement(SliderContext.Provider, { value: s },
    part("div", "slider", range && fc ? fc.props(rest) : rest, state, { role: "group", ...attrs }),
    hiddenInput(field, values.join("/"), form));
}

function SliderControl(props) {
  const s = useContext(SliderContext);
  return part("div", "slider-control", props, { value: s.value, ...s.shared }, {
    ...s.attrs,
    $nnSlider: { min: s.min, max: s.max, step: s.step, values: s.values, orientation: s.orientation, disabled: s.off, thumbAlignment: s.thumbAlignment,
      minSteps: s.minSteps },
    onValueChange: (e) => s.change(e.value, e.index),
    onValueCommitted: (e) => s.commit(e.value),
  });
}

function SliderTrack(props) {
  const s = useContext(SliderContext);
  return part("div", "slider-track", props, { value: s.value, ...s.shared }, { ...s.attrs, $nnPart: "slider-track", style: { position: "relative" } });
}

function SliderIndicator(props) {
  const s = useContext(SliderContext);
  const start = s.values.length > 1 ? pct(s.values[0], s.min, s.max) : 0;
  const size = r4(pct(s.values[s.values.length - 1], s.min, s.max) - start);
  return part("div", "slider-indicator", props, { value: s.value, ...s.shared }, {
    ...s.attrs, $nnPart: "slider-indicator", $nnOrigin: s.thumbAlignment === "edge" ? s.min : undefined,
    // UI SDK's inline placement (native also places it, $nnPart): the track's full cross size, from start for size
    style: { position: "absolute", ...(s.orientation === "vertical" ? { bottom: `${r4(start)}%`, height: `${size}%`, left: 0, right: 0 }
      : { left: `${r4(start)}%`, width: `${size}%`, top: 0, bottom: 0 }), "--slider-indicator-start": `${r4(start)}%`, "--slider-indicator-size": `${size}%` },
  });
}

function SliderThumb(props) {
  const s = useContext(SliderContext);
  const { index = 0, ...rest } = props;
  const v = s.values[index] ?? s.min;
  const percent = pct(v, s.min, s.max);
  const p = s.field && index === 0 ? s.field.props(rest) : rest;
  return part("div", "slider-thumb", p, { ...s.shared, index, thumbValue: v, percent }, {
    ...s.attrs, role: "slider", tabIndex: s.shared.disabled ? undefined : 0,
    "aria-valuenow": v, "aria-valuemin": s.min, "aria-valuemax": s.max, "aria-valuetext": s.fmt(v), "aria-orientation": s.orientation,
    "aria-disabled": s.shared.disabled || undefined, "aria-readonly": s.shared.readOnly || undefined,
    "data-index": String(index), "data-dragging": flag(s.active === index),
    $nnPart: "slider-thumb", style: { position: "absolute", "--slider-thumb-position": `${r4(percent)}%` }, // native places it
  });
}

const textOf = (state) => state.text;

function SliderValue(props) {
  const s = useContext(SliderContext);
  const { children = textOf, ...rest } = props;
  const text = s.values.map(s.fmt).join(" – ");
  return part("output", "slider-value", { ...rest, children }, { value: s.value, ...s.shared, text }, { ...s.attrs, "aria-live": "off" });
}

named({ Slider, SliderControl, SliderIndicator, SliderThumb, SliderTrack, SliderValue });
export { Slider, SliderControl, SliderIndicator, SliderThumb, SliderTrack, SliderValue };
export const createSliderController = createControlController;

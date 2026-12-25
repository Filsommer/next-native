// @base-ui/react/slider: dragged natively. The Control carries `$nnSlider` (min, max, step, values, orientation,
// thumb alignment); native (Presentation/NNSlider) tracks the finger with a pan and a tap, moves the thumbs and sizes
// the indicator in the same frame, and sends `valueChange {value, index}` while dragging and `valueCommitted` at the
// end, so React state follows without the drag waiting for it. Thumbs ($nnPart "slider-thumb") and the Indicator
// ("slider-indicator") are placed by native; their CSS gives their size and look.
import { createContext, createElement, useContext, useRef } from "react";
import { changeDetails, renderPart, useControlled } from "./utils.js";

const SliderContext = createContext(null);
const asArray = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

function Root(props) {
  const { value, defaultValue, onValueChange, onValueCommitted, min = 0, max = 100, step = 1, largeStep, minStepsBetweenValues = 0,
    orientation = "horizontal", disabled = false, thumbAlignment = "center", thumbCollisionBehavior, name, form, locale, format,
    inputRef, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue ?? min, onValueChange);
  const range = Array.isArray(current);
  const values = asArray(current);
  const dragging = useRef(false);
  const s = {
    values, min, max, step, minStepsBetweenValues, orientation, disabled, thumbAlignment: thumbAlignment === "center" ? "center" : "edge",
    change(next, index) { setValue(range ? next : next[0], changeDetails("drag")); dragging.current = true; },
    commit(next) { dragging.current = false; if (onValueCommitted) onValueCommitted(range ? next : next[0], changeDetails("drag")); },
  };
  const state = { orientation, disabled, dragging: dragging.current, values };
  const attrs = { "data-orientation": orientation, "data-disabled": disabled ? "" : undefined };
  return createElement(SliderContext.Provider, { value: { ...s, state, attrs } },
    renderPart("div", rest, state, { ...attrs, role: "group" }),
    name == null ? null : values.map((v, i) => createElement("input", { key: i, type: "hidden", name, value: String(v), form })));
}

function Control(props) {
  const s = useContext(SliderContext);
  return renderPart("div", props, s.state, {
    ...s.attrs,
    $nnSlider: { min: s.min, max: s.max, step: s.step, values: s.values, orientation: s.orientation, disabled: s.disabled,
      thumbAlignment: s.thumbAlignment, minSteps: s.minStepsBetweenValues },
    onValueChange: (e) => s.change(e.value, e.index),
    onValueCommitted: (e) => s.commit(e.value),
  });
}

const Track = (props) => {
  const s = useContext(SliderContext);
  return renderPart("div", props, s.state, { ...s.attrs, $nnPart: "slider-track" });
};

function Indicator(props) {
  const s = useContext(SliderContext);
  return renderPart("div", props, s.state, { ...s.attrs, $nnPart: "slider-indicator", style: { position: "absolute" } });
}

function Thumb(props) {
  const s = useContext(SliderContext);
  const { index = 0, getAriaLabel, getAriaValueText, inputRef, disabled, ...rest } = props;
  const v = s.values[index] ?? s.values[0] ?? s.min;
  return renderPart("div", rest, { ...s.state, index }, {
    ...s.attrs,
    role: "slider",
    "aria-valuenow": v, "aria-valuemin": s.min, "aria-valuemax": s.max, "aria-orientation": s.orientation,
    "data-index": index,
    $nnPart: "slider-thumb",
    style: { position: "absolute" },
  });
}

function Value(props) {
  const s = useContext(SliderContext);
  const { children, ...rest } = props;
  const formatted = s.values.map((v) => String(v));
  return renderPart("output", rest, s.state, { ...s.attrs, children: typeof children === "function" ? children(formatted, s.values) : formatted.join(" – ") });
}

export const Slider = { Root, Control, Track, Indicator, Thumb, Value };
export { Root as SliderRoot, Control as SliderControl, Track as SliderTrack, Indicator as SliderIndicator, Thumb as SliderThumb, Value as SliderValue };

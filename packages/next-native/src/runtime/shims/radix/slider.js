// @radix-ui/react-slider: dragged natively, as the Base UI Slider shim (base-ui/slider.js): the Root carries `$nnSlider`
// (Radix's root is the control), native tracks the finger, moves the thumbs (`$nnPart` slider-thumb) and sizes the Range
// (slider-indicator) in the same frame, and reports `valueChange` / `valueCommitted`, so onValueChange and
// onValueCommit follow. Thumbs stay inside the track at the ends (Radix's in-bounds offset: Base UI's "edge").
import { createContext, createElement, useContext, useEffect, useRef, useState } from "react";
import { useControlled } from "../base-ui/utils.js";
import { flag, hiddenInput, names, part, scope } from "./utils.js";

const SliderContext = createContext(null);

function Root(props) {
  const { value, defaultValue, onValueChange, onValueCommit, min = 0, max = 100, step = 1, minStepsBetweenThumbs = 0,
    orientation = "horizontal", disabled = false, inverted, dir, name, form, style, ...rest } = props;
  const [values, setValues] = useControlled(value, defaultValue ?? [min], onValueChange && ((v) => onValueChange(v)));
  const thumbs = useRef(null);
  if (!thumbs.current) thumbs.current = new Set();
  const attrs = { "data-orientation": orientation, "data-disabled": flag(disabled) };
  const s = { values: values || [], min, max, orientation, disabled, attrs, thumbs: thumbs.current };
  const vars = { "--radix-slider-thumb-transform": orientation === "vertical" ? "translateY(50%)" : "translateX(-50%)" };
  return createElement(SliderContext.Provider, { value: s },
    part("span", { ...rest, style: style ? { ...vars, ...style } : vars }, {
      ...attrs, dir, "aria-disabled": disabled || undefined,
      $nnSlider: { min, max, step, values: s.values, orientation, disabled, thumbAlignment: "edge", minSteps: minStepsBetweenThumbs },
      onValueChange: (e) => setValues(e.value),
      onValueCommitted: (e) => onValueCommit && onValueCommit(e.value),
    }),
    name == null ? null : s.values.map((v, i) => hiddenInput(s.values.length > 1 ? `${name}[]` : name, String(v), form, i)));
}

const Track = (props) => {
  const s = useContext(SliderContext);
  return part("span", props, { ...s.attrs, $nnPart: "slider-track" });
};

const Range = ({ origin, ...props }) => {
  const s = useContext(SliderContext);
  return part("span", props, { ...s.attrs, $nnPart: "slider-indicator", $nnOrigin: s.values.length === 1 ? origin : undefined, style: { position: "absolute" } });
};

// native places the thumbs in document order (one per value). Radix finds a thumb's index among the slider's thumbs
// after mount (its collection) and names it from that: "Minimum" / "Maximum" for two values, "Value i of n" for more
// (getLabel); the app's aria-label wins. Here each thumb's index is its place, in document order, among the thumbs
// whose effects ran before it (theirs run first, so the earlier ones are there).
function Thumb(props) {
  const s = useContext(SliderContext);
  const { name, ...rest } = props;
  const ref = useRef(null);
  const [index, setIndex] = useState(-1);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    s.thumbs.add(node);
    let i = 0;
    for (const t of s.thumbs) if (t !== node && t.compareDocumentPosition(node) & 4) i++;
    setIndex(i);
    return () => s.thumbs.delete(node);
  });
  const n = s.values.length;
  const label = index < 0 ? undefined : n > 2 ? `Value ${index + 1} of ${n}` : n === 2 ? ["Minimum", "Maximum"][index] : undefined;
  return part("span", rest, {
    ...s.attrs, ref, role: "slider", tabIndex: s.disabled ? undefined : 0, "aria-label": label, "aria-valuemin": s.min, "aria-valuemax": s.max,
    "aria-valuenow": n === 1 ? s.values[0] : index < 0 ? undefined : s.values[index], "aria-orientation": s.orientation, $nnPart: "slider-thumb",
    style: { position: "absolute" },
  });
}

export const { Slider, SliderTrack, SliderRange, SliderThumb } = names("Slider", { Root, Track, Range, Thumb });
export { Root, Track, Range, Thumb };
export const createSliderScope = scope();

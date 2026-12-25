// @ui-sdk/react/switch: a <button role="switch"> with UI SDK's checked state (data-checked / data-unchecked,
// -disabled, -readonly, -required; data-invalid from its Field), styled by the app's CSS; the thumb is a part with the
// same attributes. Named, a checked switch submits `value` ("on") through a hidden input. A tap toggles it (reason
// press), a label (Label, FieldLabel) presses it through native label activation.
import { createContext, createElement, useContext, useRef } from "react";
import { RequiredInput, toggleData, useFieldControl } from "./controls-utils.js";
import { changeDetails, createControlController, hiddenInput, named, part, useControlled, useController, writeDetails } from "./utils.js";

const SwitchContext = createContext(null);

function Switch(props) {
  const { checked, defaultChecked = false, onCheckedChange, disabled, readOnly = false, required = false, name, value = "on", form,
    controller, debug, ...rest } = props;
  const fc = useFieldControl({ id: rest.id, required }, true);
  const [c, setChecked] = useControlled(checked, defaultChecked, onCheckedChange);
  const off = !!(disabled || (fc && fc.disabled));
  const state = { checked: !!c, disabled: off, readOnly: !!readOnly, required: !!required };
  const attrs = toggleData(state);
  const field = name ?? (fc ? fc.name : undefined);
  const ref = useRef(null);
  // `controller` (createSwitchController(), @ui-sdk/core's or this entry's): writes as a user would, reason imperative
  const write = (next, o) => (off || readOnly || !!next === !!c ? false : setChecked(!!next, writeDetails(o)));
  useController(controller, { getChecked: () => !!c, setChecked: write, toggle: (o) => write(!c, o), focus: () => ref.current && ref.current.focus() }, "Switch");
  return createElement(SwitchContext.Provider, { value: { state, attrs } },
    part("button", "switch", fc ? fc.props(rest) : rest, state, {
      ref, type: "button", role: "switch", "aria-checked": !!c, "aria-readonly": readOnly || undefined, "aria-required": required || undefined,
      "aria-disabled": off || undefined, disabled: off || undefined, ...attrs,
      onClick: (e) => { if (!off && !readOnly) setChecked(!c, changeDetails("press", e)); },
    }),
    c ? hiddenInput(field, value, form) : null,
    required ? createElement(RequiredInput, { kind: "checkbox", filled: !!c, disabled: off, form, field: fc ? fc.field : null }) : null);
}

function SwitchThumb(props) {
  const s = useContext(SwitchContext) || { state: {}, attrs: {} };
  return part("span", "switch-thumb", props, s.state, s.attrs);
}

named({ Switch, SwitchThumb });
export { Switch, SwitchThumb };
export const createSwitchController = createControlController;

// @ui-sdk/react/field: a control's label, description and errors, tied by id as UI SDK ties them (FieldLabel's `for`,
// the control's aria-labelledby / aria-describedby / aria-invalid) and styled by the field's state on every part
// (data-disabled, -required, -focused, -invalid, -valid). The control is FieldControl (an <input>) or a UI SDK control
// shim inside the Field (Input, Textarea, Checkbox, Switch, Radio / CheckboxGroup, Slider, SegmentedControl:
// controls-utils.js useFieldControl). Validation is native's: errors show once a submit finds the control invalid
// (its `invalid` event; with a FieldError part the event is prevented, so the page's error replaces native's bubble,
// and the first invalid control takes focus) and follow its value from then on; `invalid` overrides it. Not kept: a
// plain <input> inside a Field is not wired (UI SDK adopts it from the DOM); a form reset does not hide the errors.
import { createElement, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import {
  DescribedContext, FieldContext, FieldSetContext, fieldData, useFieldControl, useFieldRef,
} from "./controls-utils.js";
import { flag, named, part } from "./utils.js";

export { useFieldControl };

const VALID = { valid: true, flags: {}, message: "" };
const KEYS = ["valueMissing", "typeMismatch", "patternMismatch", "tooLong", "tooShort", "rangeUnderflow", "rangeOverflow",
  "stepMismatch", "badInput", "customError"];
const OUTSIDE = { disabled: false, required: false, focused: false, invalid: false, valid: false, message: "" };

function readValidity(el) {
  const v = el && el.validity;
  if (!v) return VALID;
  const flags = {};
  for (const k of KEYS) if (v[k]) flags[k] = true;
  return { valid: v.valid ?? !Object.keys(flags).length, flags, message: el.validationMessage || "" };
}
const sameValidity = (a, b) => a.valid === b.valid && a.message === b.message && KEYS.every((k) => !a.flags[k] === !b.flags[k]);
const targetOf = (e) => (e && e.currentTarget && e.currentTarget.validity ? e.currentTarget : e && e.target);

let focusing = false; // the first invalid control of a submit takes focus

/** Lists of part ids (labels, descriptions, errors, legends) a Field or FieldSet references. */
function useRefs(kinds) {
  const [refs, setRefs] = useState(() => Object.fromEntries(kinds.map((k) => [k, []])));
  const register = useCallback((kind, id) => {
    setRefs((r) => ({ ...r, [kind]: [...r[kind], id] }));
    return () => setRefs((r) => ({ ...r, [kind]: r[kind].filter((x) => x !== id) }));
  }, []);
  return [refs, register];
}

function Field(props) {
  const { name, disabled: own, invalid, debug, ...rest } = props;
  const set = useContext(FieldSetContext);
  const base = useId();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [validity, setValidity] = useState(VALID);
  const [control, setControl] = useState({ id: undefined, labelable: true, required: false });
  const [refs, register] = useRefs(["labels", "descriptions", "errors"]);
  const errorParts = useRef(0);
  const shownRef = useRef(false);
  shownRef.current = revealed;
  const disabled = !!(own || (set && set.disabled));
  const shown = invalid ?? revealed;
  const bad = invalid ?? !validity.valid;
  const state = { disabled, required: control.required, focused, invalid: !!(shown && bad), valid: invalid === undefined && !!shown && !bad };
  const update = (el) => { const v = readValidity(el); setValidity((old) => (sameValidity(old, v) ? old : v)); };
  const [handlers] = useState(() => ({
    join: (id, labelable, required) => {
      setControl({ id, labelable, required: !!required });
      return () => setControl({ id: undefined, labelable: true, required: false });
    },
    focus: () => setFocused(true),
    blur: () => setFocused(false),
    check: (e) => { if (shownRef.current) update(targetOf(e)); },
    invalidEvent: (e) => {
      const el = targetOf(e);
      update(el);
      setRevealed(true);
      if (errorParts.current > 0 && !e.defaultPrevented) {
        e.preventDefault();
        if (!focusing) {
          focusing = true;
          setTimeout(() => { focusing = false; }, 0);
          if (el && el.focus) el.focus();
        }
      }
    },
  }));
  const controlId = control.id ?? `${base}-control`;
  const ctx = { ...handlers, base, name, state, refs, register, controlId, labelable: control.labelable, validity, invalid, errorParts };
  return createElement(FieldContext.Provider, { value: ctx },
    createElement(DescribedContext.Provider, { value: ctx }, part("div", "field", rest, state, fieldData(state))));
}

function FieldLabel(props) {
  const f = useContext(FieldContext);
  const id = props.id ?? (f ? `${f.base}-label` : undefined);
  useFieldRef(f, "labels", id);
  if (!f) return part("label", "field-label", props, OUTSIDE, {});
  return part("label", "field-label", props, f.state, { id, htmlFor: f.labelable ? f.controlId : undefined, ...fieldData(f.state) });
}

function FieldDescription(props) {
  const owner = useContext(DescribedContext);
  const made = useId();
  const id = props.id ?? (owner ? `${owner.base}-description-${made}` : undefined);
  useFieldRef(owner, "descriptions", id);
  if (!owner) return part("p", "field-description", props, OUTSIDE, {});
  if (owner.set) return part("p", "field-description", props, { disabled: owner.disabled }, { id, "data-disabled": flag(owner.disabled) });
  return part("p", "field-description", props, owner.state, { id, ...fieldData(owner.state) });
}

const message = (state) => state.message;

function FieldError(props) {
  const { match, children = message, ...rest } = props;
  const f = useContext(FieldContext);
  const made = useId();
  useLayoutEffect(() => {
    if (!f) return undefined;
    f.errorParts.current++;
    return () => { f.errorParts.current--; };
  }, [f && f.errorParts]); // eslint-disable-line react-hooks/exhaustive-deps
  let shown;
  if (!f) shown = match === true;
  else if (typeof match === "boolean") shown = match;
  else if (f.state.disabled || !f.state.invalid) shown = false;
  else shown = typeof match === "string" ? f.invalid === undefined && !!f.validity.flags[match] : true;
  const id = rest.id ?? (f ? `${f.base}-error-${made}` : undefined);
  useFieldRef(shown ? f : null, "errors", id);
  if (!shown) return null;
  if (!f) return part("div", "field-error", { ...rest, children }, OUTSIDE, {});
  const state = { ...f.state, message: f.invalid === undefined ? f.validity.message : "" };
  return part("div", "field-error", { ...rest, children }, state, { id, ...fieldData(f.state) });
}

function FieldControl(props) {
  const { name, ...rest } = props;
  const f = useContext(FieldContext);
  const fc = useFieldControl(rest, true);
  if (!fc) return part("input", "field-control", { ...rest, name }, OUTSIDE, {});
  return part("input", "field-control", fc.props({ ...rest, name: name ?? fc.name }), f.state, {});
}

function FieldSet(props) {
  const { disabled: own, debug, ...rest } = props;
  const outer = useContext(FieldSetContext);
  const base = useId();
  const [refs, register] = useRefs(["legends", "descriptions"]);
  const disabled = !!(own || (outer && outer.disabled));
  const ctx = { set: true, base, disabled, register };
  return createElement(FieldSetContext.Provider, { value: ctx },
    createElement(DescribedContext.Provider, { value: ctx }, part("fieldset", "field-set", rest, { disabled }, {
      disabled: own || undefined,
      "aria-labelledby": refs.legends.length ? refs.legends.join(" ") : undefined,
      "aria-describedby": refs.descriptions.length ? refs.descriptions.join(" ") : undefined,
      "data-disabled": flag(disabled),
    })));
}

function FieldLegend(props) {
  const set = useContext(FieldSetContext);
  const id = props.id ?? (set ? `${set.base}-legend` : undefined);
  useFieldRef(set, "legends", id);
  const disabled = !!(set && set.disabled);
  return part("legend", "field-legend", props, { disabled }, { id, "data-disabled": flag(disabled) });
}

const FieldGroup = (props) => part("div", "field-group", props, {}, {});

named({ Field, FieldControl, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet });
export { Field, FieldControl, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet };

// @ui-sdk/react/input: Input is the native text field (its type, placeholder, keyboard and autofill as an <input>'s)
// with UI SDK's value callbacks and data-filled; inside a Field it takes the field's id, name, disabled and ARIA.
// InputGroup holds text and buttons around it, with the input's state (data-filled / -disabled / -readonly); a tap on
// the group's own text focuses the input; InputClear (rendered only while there is text it can clear) empties it
// (reason clear-press) and focuses it, as Escape does in a filled input with a Clear part. Not kept: `controller`.
import { createElement, useContext, useLayoutEffect, useState } from "react";
import { InputGroupContext, useTextControl } from "./controls-utils.js";
import { flag, named, part } from "./utils.js";

const Input = (props) => useTextControl("input", "input", props, {});

const INTERACTIVE = "button, a[href], input, textarea, select, label, [tabindex]";

function InputGroup(props) {
  const { debug, ...rest } = props;
  const [control, report] = useState(null);
  const [clears] = useState(() => ({ n: 0 }));
  const state = { filled: !!(control && control.filled), disabled: !!(control && control.disabled), readOnly: !!(control && control.readOnly) };
  const attrs = { "data-filled": flag(state.filled), "data-disabled": flag(state.disabled), "data-readonly": flag(state.readOnly) };
  return createElement(InputGroupContext.Provider, { value: { report, control, state, attrs, clears } }, part("div", "input-group", rest, state, {
    ...attrs,
    onClick: (e) => {
      const t = e && e.target, el = control && control.ref.current;
      if (!el || !t || typeof t.closest !== "function" || t.closest(INTERACTIVE)) return;
      if (el.focus) el.focus();
    },
    onKeyDown: (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || !control || !clears.n || !state.filled || state.disabled || state.readOnly) return;
      e.preventDefault();
      control.clear(e);
    },
  }));
}

function InputClear(props) {
  const group = useContext(InputGroupContext);
  useLayoutEffect(() => {
    if (!group) return undefined;
    group.clears.n++;
    return () => { group.clears.n--; };
  }, [group && group.clears]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!group || !group.state.filled || group.state.disabled || group.state.readOnly) return null;
  return part("button", "input-clear", props, group.state, {
    type: "button", ...group.attrs,
    onClick: (e) => group.control && group.control.clear(e),
  });
}

named({ Input, InputClear, InputGroup });
export { Input, InputClear, InputGroup };

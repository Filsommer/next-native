// @ui-sdk/react/toolbar: role toolbar with aria-orientation; its buttons, links, inputs and toggles (toggle.js) are
// one Tab stop (the last focused, else the first enabled), moved by the arrows along the orientation, Home and End;
// an input keeps the arrows until its caret is at the end they point at. data-orientation / data-disabled on every
// part (a separator's orientation is across the toolbar's); a disabled toolbar or ToolbarGroup disables its items,
// `focusableWhenDisabled` keeps them reachable (aria-disabled). `controller` (createToolbarController()): focus.
import { createElement, useContext } from "react";
import { ToolbarContext, ToolbarGroupContext, useRovingItem, useRovingScope } from "./controls-utils.js";
import { createControlController, flag, named, part, useController } from "./utils.js";

const across = (o) => (o === "vertical" ? "horizontal" : "vertical");

function Toolbar(props) {
  const { orientation: o, loop = true, disabled = false, controller, debug, ...rest } = props;
  const orientation = o === "vertical" ? "vertical" : "horizontal";
  const scope = useRovingScope(orientation, loop);
  useController(controller, { focus: () => {
    const key = scope.stop != null && scope.reg.items.has(scope.stop) ? scope.stop : [...scope.reg.items].find(([, it]) => !it.disabled)?.[0];
    const el = key != null && scope.reg.items.get(key).ref.current;
    if (el && el.focus) el.focus();
  } }, "Toolbar");
  return createElement(ToolbarContext.Provider, { value: { ...scope, disabled: !!disabled } }, part("div", "toolbar", rest,
    { orientation, disabled: !!disabled }, {
      role: "toolbar", "aria-orientation": orientation, "data-orientation": orientation, "data-disabled": flag(disabled),
    }));
}

/** An item of the toolbar: its state, data attributes and roving focus. */
function useItem(own, focusable, keys) {
  const t = useContext(ToolbarContext);
  const groupDisabled = useContext(ToolbarGroupContext);
  const disabled = !!(own || groupDisabled || (t && t.disabled));
  const roving = useRovingItem(t, disabled && !focusable, keys);
  const orientation = t ? t.orientation : "horizontal";
  return { state: { disabled, orientation }, roving, attrs: { "data-disabled": flag(disabled), "data-orientation": orientation } };
}

function ToolbarButton(props) {
  const { disabled, focusableWhenDisabled = false, ...rest } = props;
  const item = useItem(disabled, focusableWhenDisabled);
  const off = item.state.disabled;
  return part("button", "toolbar-button", rest, item.state, {
    type: "button", disabled: off && !focusableWhenDisabled ? true : undefined, "aria-disabled": off && focusableWhenDisabled ? true : undefined,
    ...item.attrs, ...item.roving,
  });
}

function ToolbarLink(props) {
  const item = useItem(false, true);
  return part("a", "toolbar-link", props, item.state, { "aria-disabled": item.state.disabled || undefined, ...item.attrs, ...item.roving });
}

/** An input leaves the arrows to its caret unless it is at the end they point at. */
const caretAtEnd = (e) => {
  const el = e.target;
  if (!el || typeof el.value !== "string" || el.selectionStart == null) return true;
  if (el.selectionStart !== el.selectionEnd) return false;
  const back = e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "Home";
  return back ? el.selectionStart === 0 : el.selectionStart === el.value.length;
};

function ToolbarInput(props) {
  const { disabled, focusableWhenDisabled = false, ...rest } = props;
  const item = useItem(disabled, focusableWhenDisabled, caretAtEnd);
  const off = item.state.disabled;
  const native = off && !focusableWhenDisabled;
  return part("input", "toolbar-input", rest, item.state, {
    disabled: native || undefined, readOnly: (off && !native) || undefined, "aria-disabled": (off && !native) || undefined,
    ...item.attrs, ...item.roving,
  });
}

function ToolbarGroup(props) {
  const t = useContext(ToolbarContext);
  const { disabled = false, ...rest } = props;
  const off = !!(disabled || (t && t.disabled));
  const orientation = t ? t.orientation : "horizontal";
  return createElement(ToolbarGroupContext.Provider, { value: off }, part("div", "toolbar-group", rest, { disabled: off, orientation }, {
    role: "group", "data-disabled": flag(off), "data-orientation": orientation,
  }));
}

function ToolbarSeparator(props) {
  const t = useContext(ToolbarContext);
  const orientation = across(t ? t.orientation : "horizontal");
  return part("div", "toolbar-separator", props, { orientation }, { role: "separator", "aria-orientation": orientation, "data-orientation": orientation });
}

named({ Toolbar, ToolbarButton, ToolbarGroup, ToolbarInput, ToolbarLink, ToolbarSeparator });
export { Toolbar, ToolbarButton, ToolbarGroup, ToolbarInput, ToolbarLink, ToolbarSeparator };
export const createToolbarController = createControlController;

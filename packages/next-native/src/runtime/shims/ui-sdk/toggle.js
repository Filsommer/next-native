// @ui-sdk/react/toggle: a <button aria-pressed> with data-pressed / data-disabled (data-orientation in a group or
// toolbar; data-has-icon with a ToggleIcon), styled by the app's CSS. ToggleGroup (role group) holds the pressed
// values of the toggles inside it (by `value`): one at a time unless `multiple`, a pressed one unpresses unless
// deselectable={false}; its toggles are one Tab stop moved by the arrows (in a Toolbar, the toolbar's). Reasons: press,
// item-press. `controller` (createToggleController(), createToggleGroupController()): as a user would, reason
// imperative.
import { createContext, createElement, useContext, useRef } from "react";
import {
  IconContext, ToolbarContext, ToolbarGroupContext, useIconMark, useItemIcons, useMarks, useRovingItem, useRovingScope,
} from "./controls-utils.js";
import { changeDetails, createControlController, flag, named, part, useControlled, useController, writeDetails } from "./utils.js";

const GroupContext = createContext(null);

function Toggle(props) {
  const group = useContext(GroupContext);
  const toolbar = useContext(ToolbarContext);
  const toolbarGroupDisabled = useContext(ToolbarGroupContext);
  const { pressed: pressedProp, defaultPressed = false, onPressedChange, value, disabled: own, focusableWhenDisabled = false,
    controller, debug, ...rest } = props;
  const [ownPressed, setOwn] = useControlled(pressedProp, defaultPressed, onPressedChange);
  const member = group && value != null;
  const pressed = member ? group.value.includes(value) : !!ownPressed;
  const disabled = !!(own || (group && group.disabled) || (toolbar && (toolbar.disabled || toolbarGroupDisabled)));
  const orientation = group ? group.orientation : toolbar ? toolbar.orientation : undefined;
  const roving = useRovingItem(group ? group.scope : toolbar, disabled && !focusableWhenDisabled);
  const [hasIcon, mark] = useItemIcons(group ? group.markList : null);
  const ref = useRef(null);
  const write = (next, o) => {
    if (disabled || !!next === pressed) return false;
    const d = writeDetails(o);
    if (!member) return setOwn(!!next, d);
    if (onPressedChange) onPressedChange(!!next, d);
    return d.isCanceled ? false : group.press(value, !!next, o && o.event, d.reason) !== false;
  };
  useController(controller, { isPressed: () => pressed, setPressed: write, toggle: (o) => write(!pressed, o),
    focus: () => ref.current && ref.current.focus() }, "Toggle");
  return createElement(IconContext.Provider, { value: mark }, part("button", "toggle", rest, { pressed, disabled }, {
    ref, type: "button", "aria-pressed": pressed,
    disabled: disabled && !focusableWhenDisabled ? true : undefined, "aria-disabled": disabled && focusableWhenDisabled ? true : undefined,
    "data-pressed": flag(pressed), "data-disabled": flag(disabled), "data-orientation": orientation, "data-has-icon": flag(hasIcon),
    ...roving,
    onClick: (e) => {
      if (disabled) return;
      const d = changeDetails("press", e);
      if (!member) return setOwn(!pressed, d);
      if (onPressedChange) onPressedChange(!pressed, d);
      if (!d.isCanceled) group.press(value, !pressed, e);
    },
  }));
}

function ToggleIcon(props) {
  const { mirror = false, ...rest } = props;
  useIconMark();
  return part("span", "toggle-icon", rest, { mirror: !!mirror }, { "aria-hidden": true, "data-mirror": flag(mirror) });
}

function ToggleGroup(props) {
  const { value, defaultValue = [], onValueChange, multiple = false, deselectable = true, disabled: own, orientation: o, loop = true,
    controller, debug, ...rest } = props;
  const toolbar = useContext(ToolbarContext);
  const toolbarGroupDisabled = useContext(ToolbarGroupContext);
  const orientation = o === "vertical" ? "vertical" : o === "horizontal" ? "horizontal" : toolbar ? toolbar.orientation : "horizontal";
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const own_ = useRovingScope(orientation, loop);
  const [hasIcons, markList] = useMarks();
  const list = current || [];
  const disabled = !!(own || (toolbar && (toolbar.disabled || toolbarGroupDisabled)));
  const press = (v, on, e, reason = "item-press") => {
    if (!on && !multiple && !deselectable) return false;
    return setValue(multiple ? (on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v)) : on ? [v] : [], changeDetails(reason, e));
  };
  useController(controller, {
    getValue: () => list,
    setValue: (next, o) => {
      const v = multiple ? next || [] : (next || []).slice(0, 1);
      if (disabled || (v.length === list.length && v.every((x) => list.includes(x)))) return false;
      return setValue(v, writeDetails(o));
    },
    isPressed: (v) => list.includes(v),
    toggle: (v, o) => (disabled ? false : press(v, !list.includes(v), o && o.event, (o && o.reason) || "imperative")),
    focus: () => {},
  }, "ToggleGroup");
  const ctx = { value: list, press, disabled, orientation, scope: toolbar || own_, markList };
  return createElement(GroupContext.Provider, { value: ctx }, part("div", "toggle-group", rest,
    { value: list, multiple: !!multiple, disabled, orientation }, {
      role: "group", "data-orientation": orientation, "data-disabled": flag(disabled), "data-has-icons": flag(hasIcons),
    }));
}

named({ Toggle, ToggleGroup, ToggleIcon });
export { Toggle, ToggleGroup, ToggleIcon };
export const createToggleController = createControlController;
export const createToggleGroupController = createControlController;

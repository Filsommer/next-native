// @ui-sdk/react/segmented-control: a single selection (role radiogroup, items <button role="radio">: data-checked /
// -unchecked…, one Tab stop, arrows move and check; controls-utils.js selectionGroup) with an indicator behind the
// checked item: its box in the control from native layout as --segmented-control-indicator-left / -right / -top /
// -bottom / -width / -height (px), data-visible once measured and data-activation-direction (which way the selection
// moved), as UI SDK's web.css positions it. Named, it submits its value (a hidden input). Not kept: the indicator's
// `followHover` (touch has no hover; it stays on the checked item).
import { boxVars, elementOf, selectionGroup, useIndicatorBox } from "./controls-utils.js";
import { createControlController, flag, named, part } from "./utils.js";

const control = selectionGroup({ root: "segmented-control", item: "segmented-control-item" }, "horizontal");
const SegmentedControl = control.Group;
const SegmentedControlItem = control.Item;

function SegmentedControlIndicator(props) {
  const g = control.useGroup();
  const { followHover, style, ...rest } = props;
  const box = useIndicatorBox(() => g && g.listRef.current, () => g && elementOf(g.reg, g.value),
    () => (g ? [...g.reg.items.values()].map((it) => it.ref.current) : []), g ? g.value : null);
  const state = { value: g ? g.value : null, orientation: g ? g.orientation : "horizontal", direction: g ? g.direction : "none" };
  const vars = boxVars("segmented-control-indicator", box);
  return part("span", "segmented-control-indicator", { ...rest, style: typeof style === "function" ? (s) => ({ ...vars, ...style(s) }) : { ...vars, ...style } }, state, {
    role: "presentation", "data-orientation": state.orientation, "data-activation-direction": state.direction, "data-visible": flag(box),
  });
}

named({ SegmentedControl, SegmentedControlIndicator, SegmentedControlItem });
export { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem };
export const createSegmentedControlController = createControlController;

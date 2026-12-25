// @ui-sdk/react/radio: RadioGroup (role radiogroup) holds one value; each Radio is a <button role="radio"> with
// data-checked / -unchecked / -disabled / -readonly / -required, styled by the app's CSS; one Tab stop, arrows move
// and check (controls-utils.js selectionGroup). RadioIndicator renders while its radio is checked (or keepMounted), with
// data-starting-style / data-ending-style around its animations. Named, the group submits its value (a hidden input).
import { usePanelPresence } from "../base-ui/disclosure.js";
import { selectionGroup } from "./controls-utils.js";
import { createControlController, named, part } from "./utils.js";

const radio = selectionGroup({ root: "radio-group", item: "radio" }, undefined);
const RadioGroup = radio.Group;
const Radio = radio.Item;

function RadioIndicator(props) {
  const item = radio.useItem() || { state: { checked: false }, attrs: {} };
  const { keepMounted, ...rest } = props;
  const presence = usePanelPresence(item.state.checked);
  if (!presence.mounted && !keepMounted) return null;
  return part("span", "radio-indicator", rest, item.state, { ...item.attrs, ...presence.attrs });
}

named({ Radio, RadioGroup, RadioIndicator });
export { Radio, RadioGroup, RadioIndicator };
export const createRadioGroupController = createControlController;

// @base-ui/react/menubar: the row that holds menus (shadcn's Menubar: Menu roots with their triggers). Its menus are the
// Menu shim's (menu.js), each opened by its own trigger; Base UI's composite keyboard focus (roving tabindex, arrow keys
// between triggers, opening the next menu on hover while one is open) needs a DOM and a pointer: a phone taps a trigger.
import { renderPart } from "./utils.js";

export function Menubar(props) {
  const { orientation = "horizontal", loopFocus, modal = true, disabled, ...rest } = props;
  return renderPart("div", rest, { orientation, modal, hasSubmenuOpen: false }, {
    role: "menubar", "aria-orientation": orientation, "data-orientation": orientation, "data-modal": modal ? "" : undefined,
  });
}
Menubar.displayName = "Menubar";

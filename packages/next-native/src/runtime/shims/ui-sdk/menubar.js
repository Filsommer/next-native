// @ui-sdk/react/menubar: a row of menus (role=menubar) whose Menu parts are menu.js's, each presented as a popover
// under its trigger. The bar keeps one menu open at a time: a tap
// on a sibling trigger while one is open closes it (native's outside press) and opens that one. Arrow-key moves
// between triggers need a hardware keyboard's composite focus (not wired natively).
import { createElement, useMemo, useState } from "react";
import { MenubarContext } from "./menu.js";
import { createController } from "./overlay.js";
import { flag, named, part } from "./utils.js";

function Menubar(props) {
  const { orientation = "horizontal", loop, disabled = false, modal = true, controller, debug, ...rest } = props;
  const [open, setOpen] = useState(null);
  const bar = useMemo(() => ({ open, setOpen, disabled }), [open, disabled]);
  const state = { orientation, disabled, open: open != null, modal };
  return createElement(MenubarContext.Provider, { value: bar }, part("div", "menubar", rest, state, {
    role: "menubar",
    "aria-orientation": orientation,
    "data-orientation": orientation,
    "data-disabled": flag(disabled),
    "data-open": flag(open != null),
  }));
}

named({ Menubar });
export { Menubar };
export const createMenubarController = createController;

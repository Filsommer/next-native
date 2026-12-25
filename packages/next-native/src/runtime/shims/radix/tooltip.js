// @radix-ui/react-tooltip: the Base UI Tooltip shim's callout, shown while the trigger is long-pressed (touch has no
// hover; a tap stays the trigger's own). The Content stays mounted so native shows it without asking JS; native reports
// opening and closing (`openChange`), so onOpenChange and data-state follow. Provider's delays have no touch meaning.
import { createElement } from "react";
import { useOverlay } from "../base-ui/overlay.js";
import { RadixRoot, positionedContent, radixArrow, radixPortal, radixTrigger, useRadixRoot } from "./overlay.js";
import { names, scope } from "./utils.js";

function hintParts() {
  function Root(props) {
    return createElement(RadixRoot, { ctx: useRadixRoot(props, "tooltip", { keepMounted: true }, false) }, props.children);
  }
  return {
    Root,
    Trigger: (props) => {
      const ctx = useOverlay("Tooltip.Trigger");
      return radixTrigger({ ...ctx, setOpen: () => true }, props, { popup: null, state: ctx.open ? "delayed-open" : "closed" });
    },
    Portal: (props) => radixPortal(useOverlay("Tooltip.Portal"), props),
    Content: (props) => {
      const ctx = useOverlay("Tooltip.Content");
      const { "aria-label": label, ...rest } = props;
      return positionedContent(ctx, rest, { prefix: "tooltip", role: "tooltip", side: "top",
        own: { "data-state": ctx.open ? "delayed-open" : "closed", "aria-label": label } });
    },
    Arrow: radixArrow,
  };
}

const parts = hintParts();
parts.Provider = ({ children }) => children;
// Radix's real Tooltip throws without it: a web island under it gets the page's copy (context-bridge.js shimProviderIslands)
parts.Provider.$nnWebProvider = true;

export const { Root, Trigger, Portal, Content, Arrow, Provider, Tooltip, TooltipTrigger, TooltipPortal, TooltipContent, TooltipArrow,
  TooltipProvider } = names("Tooltip", parts);
export const createTooltipScope = scope();

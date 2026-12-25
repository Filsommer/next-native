// The React Aria hooks packages built on react-aria-components call directly (HeroUI v3's Tooltip.Trigger:
// `react-aria/useFocusable`; its ComboBox / Autocomplete: `react-aria/private/collections/Hidden`), over the shim's
// parts instead of React Aria's DOM code (compiler/react-aria.ts resolves those importers' entries here; a module that
// calls another React Aria hook keeps the real react-aria-components: a web island).
import { useContext } from "react";
import { PressResponderContext, domProps, mergeProps } from "./utils.js";

const NN_PROPS = new Set(["$nnTrigger", "$nnPart"]);

/**
 * useFocusable(props, ref): `{focusableProps}` for an element that is not a button: the trigger props of the
 * TooltipTrigger / DialogTrigger around it (React Aria's FocusableContext: `aria-describedby`, the overlay's
 * `$nnTrigger`, which native attaches its long-press callout to) and the element's focus handlers.
 */
export function useFocusable(props = {}, ref) {
  const responder = useContext(PressResponderContext);
  const fromResponder = responder ? domProps(responder, { events: false, extra: NN_PROPS }) : null;
  const own = {
    onFocus: props.onFocus, onBlur: props.onBlur, onKeyDown: props.onKeyDown, onKeyUp: props.onKeyUp,
    tabIndex: props.excludeFromTabOrder && !props.isDisabled ? -1 : undefined,
  };
  return { focusableProps: mergeProps(fromResponder, own) };
}

/** useIsHidden(): whether a part renders inside React Aria's hidden collection copy; the shim renders items once. */
export const useIsHidden = () => false;
/** createHideableComponent(fn): the component itself (no hidden collection copy to hide it in). */
export const createHideableComponent = (fn) => fn;

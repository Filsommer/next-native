// @base-ui/react/use-render and merge-props: Base UI's composition helpers for the app's own components.
import { mergeProps as merge, mergeRefs, renderPart, stateAttributes } from "./utils.js";

export function useRender(params) {
  const { render, props = {}, state = {}, ref, defaultTagName = "div", stateAttributesMapping, enabled = true } = params;
  if (enabled === false) return null;
  const refs = Array.isArray(ref) ? ref.filter(Boolean) : ref ? [ref] : [];
  const own = stateAttributes(state, stateAttributesMapping);
  if (refs.length) own.ref = refs.length === 1 ? refs[0] : mergeRefs(...refs);
  return renderPart(defaultTagName, { ...props, render }, state, own);
}

export const mergeProps = merge;
export const mergePropsN = (list) => merge(...list);

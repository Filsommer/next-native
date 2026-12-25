// `@base-ui/react` (the package root) in the islands bundle: the native-backed shims. Components without a shim
// (Combobox, Autocomplete…) need a DOM: import them from their subpath (`@base-ui/react/combobox`), which stays
// the real Base UI, and the DOM scan decides whether their islands fall back to the web (SPEC §12).
export * from "./dialog.js";
export * from "./alert-dialog.js";
export * from "./drawer.js";
export * from "./popover.js";
export * from "./tooltip.js";
export * from "./menu.js";
export * from "./context-menu.js";
export * from "./select.js";
export * from "./disclosure.js";
export * from "./controls.js";
export * from "./separator.js";
export * from "./slider.js";
export * from "./scroll-area.js";
export * from "./toast.js";
export * from "./avatar.js";
export * from "./preview-card.js";
export * from "./menubar.js";
export * from "./navigation-menu.js";
export * from "./use-render.js";

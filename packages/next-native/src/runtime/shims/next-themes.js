// `next-themes` in the islands bundle, as on the web: the resolved theme (the stored choice, else the default; "system"
// follows the phone's appearance, `prefers-color-scheme`) goes on <html>, as the class (`attribute="class"`: shadcn's
// `.dark { --vars }` and `dark:` variants) or as an attribute (`data-theme`). Natively <html> is no element islands
// own: the theme goes to the native documents (`__nnWeb.setRootTheme`, NNDocument.setRootTheme), every screen restyles.
// `setTheme` stores the choice in localStorage under `storageKey`, as next-themes does. With `enableColorScheme` (the
// default) <html> also gets `style="color-scheme: …"`, as next-themes sets it: native's used root scheme follows it (the
// canvas, default text, form controls: NNDocument.setRootTheme "style"), and web islands' pages take it.
import { createContext, createElement, useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";

const query = () => (typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(prefers-color-scheme: dark)") : null);
const subscribe = (l) => {
  const q = query();
  if (!q) return () => {};
  q.addEventListener("change", l);
  return () => q.removeEventListener("change", l);
};
const systemTheme = () => (query() && query().matches ? "dark" : "light");
const stored = (key) => {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

// what is on <html> now, per attribute (set while rendering, as next-themes' blocking script sets it before paint).
// Natively through document-lite's <html> (`__nnDocument`, runtime/web/document.js: it sends them to the native
// documents, NNDocument.setRootTheme, and code reading `documentElement.className` / `style.colorScheme` sees them, as
// in Chrome); in a web islands page (a provider inside a web island: no `__nnWeb`) the page's own <html>.
const applied = new Map();
function applyRoot(attribute, value) {
  const native = globalThis.__nnWeb?.setRootTheme, page = pageRoot(typeof native === "function" ? globalThis.__nnDocument : globalThis.document);
  for (const a of Array.isArray(attribute) ? attribute : [attribute]) {
    if (applied.get(a) === value || !native && !page) continue;
    const before = applied.get(a);
    applied.set(a, value);
    if (page) page(String(a), String(value ?? ""), before);
    else native(a === "color-scheme" ? "style" : String(a), a === "color-scheme" && value ? `color-scheme: ${value};` : String(value ?? ""));
  }
}
const pageRoot = (doc) => {
  const html = doc?.documentElement;
  if (!html) return null;
  return (a, v, before) => {
    if (a === "color-scheme") return void (html.style.colorScheme = v); // as next-themes: `d.style.colorScheme = x`
    if (a !== "class") return void (v ? html.setAttribute(a, v) : html.removeAttribute(a));
    if (before) html.classList.remove(String(before));
    if (v) html.classList.add(v);
  };
};

const SCHEMES = ["light", "dark"];
// One id in both bundles (the runtime's modules get none from compiler/context-ids.ts): the web islands page has this
// shim for `next-themes` too, so a web island's useTheme() (a theme menu in Headless UI or Radix: starter-blog's
// ThemeSwitch) gets the native ThemeProvider's value, and its setTheme calls it (context-bridge.js); next-themes' own
// context in the page had no provider there: the menu set nothing.
const ThemeContext = (globalThis.__nnCtx || ((c) => c))(createContext(null), "next-native/next-themes:0");

export function ThemeProvider({
  children,
  forcedTheme,
  enableSystem = true,
  enableColorScheme = true,
  storageKey = "theme",
  themes = ["light", "dark"],
  defaultTheme = enableSystem ? "system" : "light",
  attribute = "data-theme",
  value,
}) {
  const [theme, setThemeState] = useState(() => stored(storageKey) ?? defaultTheme);
  const system = useSyncExternalStore(subscribe, systemTheme, () => "light");
  const setTheme = useCallback(
    (next) =>
      setThemeState((prev) => {
        const t = typeof next === "function" ? next(prev) : next;
        try {
          globalThis.localStorage?.setItem(storageKey, t);
        } catch {}
        return t;
      }),
    [storageKey],
  );
  const resolved = forcedTheme ?? (theme === "system" && enableSystem ? system : theme);
  applyRoot(attribute, (value && value[resolved]) ?? resolved);
  // next-themes: the resolved theme if it is light or dark, else the default theme if that is, else none
  const scheme = SCHEMES.includes(resolved) ? resolved : SCHEMES.includes(defaultTheme) ? defaultTheme : null;
  if (enableColorScheme) applyRoot("color-scheme", scheme ?? "");
  // (as next-themes' memoized value: consumers re-render when it changes, not with each render of the provider)
  const ctx = useMemo(() => ({
    theme: forcedTheme ?? theme,
    setTheme,
    forcedTheme,
    resolvedTheme: theme === "system" ? system : theme,
    systemTheme: enableSystem ? system : undefined,
    themes: enableSystem ? [...themes, "system"] : themes,
  }), [forcedTheme, theme, setTheme, system, enableSystem, String(themes)]);
  return createElement(ThemeContext.Provider, { value: ctx }, children);
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  const system = useSyncExternalStore(subscribe, systemTheme, () => "light");
  return ctx ?? { theme: "system", setTheme() {}, resolvedTheme: system, systemTheme: system, themes: ["light", "dark", "system"] };
}

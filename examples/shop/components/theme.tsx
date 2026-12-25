import type { Theme } from "@/lib/store";

// The web's theme override (Account → Theme). Dark mode follows the system unless <html> has `.dark` or `.light`
// (app/globals.css). The native app follows the system appearance: it never runs these.

const KEY = "theme";

/** In <head>: applies the saved theme before the first paint. */
export function ThemeScript() {
  const code = `try{var t=localStorage.getItem("${KEY}");if(t==="dark"||t==="light")document.documentElement.classList.add(t)}catch(e){}`;
  return <script dangerouslySetInnerHTML={{ __html: code }} />;
}

export function applyTheme(theme: Theme) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.remove("light", "dark");
  if (theme !== "system") document.documentElement.classList.add(theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {}
}

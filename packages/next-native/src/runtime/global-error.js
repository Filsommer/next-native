// Next's default global error (Next 16.4's client/components/builtin/global-error.js): what an island's error shows
// in place of the page when no error.tsx takes it and the app has no global-error.js (or that throws too). Its markup,
// with the values of Next's builtin/error-styles.js (the theme's CSS variables resolved for the color scheme: a native
// document does not apply Next's inline <style>). Built at render: islands.js carries only this function (no styles
// module evaluated at launch). Reload reloads the page, Back goes back (or to /).
import { createElement as h } from "react";

const g = globalThis;
// error-styles.js's errorThemeCss: light, then `prefers-color-scheme: dark`
const THEMES = [
  ["#fff", "#171717", "#666666", "#fff", "#171717", "none", "#171717", "transparent", "1px solid rgba(0,0,0,0.08)"],
  ["#0a0a0a", "#ededed", "#a0a0a0", "#0a0a0a", "#ededed", "none", "#ededed", "transparent", "1px solid rgba(255,255,255,0.14)"],
];
// error-styles.js's WarningIcon path
const WARNING = "M16.9328 0C18.0839 0.000116771 19.1334 0.658832 19.634 1.69531L31.4299 26.1309C32.0708 27.4588 31.1036 28.9999 29.6291 29H2.00215C0.527541 29 -0.439628 27.4588 0.201371 26.1309L11.9973 1.69531C12.4979 0.658823 13.5474 7.75066e-05 14.6984 0H16.9328ZM3.59493 26H28.0363L16.9328 3H14.6984L3.59493 26ZM15.8156 19C16.9202 19.0001 17.8156 19.8955 17.8156 21C17.8156 22.1045 16.9202 22.9999 15.8156 23C14.7111 23 13.8156 22.1046 13.8156 21C13.8156 19.8954 14.7111 19 15.8156 19ZM17.3156 16.5H14.3156V8.5H17.3156V16.5Z";

export default function DefaultGlobalError({ error }) {
  const dark = !!(g.matchMedia && g.matchMedia("(prefers-color-scheme: dark)").matches);
  const [bg, text, digestColor, btnText, btnBg, btnBorder, btn2Text, btn2Bg, btn2Border] = THEMES[dark ? 1 : 0];
  const button = { display: "inline-flex", alignItems: "center", justifyContent: "center", height: "32px", padding: "0 12px",
    fontSize: "14px", fontWeight: 500, lineHeight: "20px", borderRadius: "6px", cursor: "pointer" };
  const digest = error && error.digest;
  const message = digest ? "A server error occurred. Reload to try again." : "Reload to try again, or go back.";
  const reload = (e) => { e.preventDefault(); g.location.reload(); };
  const back = () => { if (g.history.length > 1) g.history.back(); else g.location.href = "/"; };
  return h("html", { id: "__next_error__" },
    h("head", null),
    h("body", { style: { margin: 0, color: text, background: bg } },
      h("div", { style: { fontFamily: 'system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif,"Apple Color Emoji","Segoe UI Emoji"', height: "100vh", display: "flex", alignItems: "center", justifyContent: "center" } },
        h("div", { style: { marginTop: "-32px", maxWidth: "325px", padding: "32px 28px", textAlign: "left" } },
          h("svg", { width: "32", height: "32", viewBox: "-0.2 -1.5 32 32", fill: "none", style: { marginBottom: "24px" } }, h("path", { d: WARNING, fill: text })),
          h("h1", { style: { fontSize: "24px", fontWeight: 500, letterSpacing: "-0.02em", lineHeight: "32px", margin: "0 0 12px 0", color: text } }, "This page couldn’t load"),
          h("p", { style: { fontSize: "14px", fontWeight: 400, lineHeight: "21px", margin: "0 0 20px 0", color: text } }, message),
          h("div", { style: { display: "flex", gap: "8px", alignItems: "center" } },
            h("form", { style: { margin: 0 }, onSubmit: reload }, h("button", { type: "submit", style: { ...button, color: btnText, background: btnBg, border: btnBorder } }, "Reload")),
            !digest && h("button", { type: "button", style: { ...button, color: btn2Text, background: btn2Bg, border: btn2Border }, onClick: back }, "Back")))),
      digest && h("p", { style: { position: "fixed", bottom: "32px", left: "0", right: "0", textAlign: "center", fontFamily: 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace', fontSize: "12px", lineHeight: "18px", fontWeight: 400, margin: "0", color: digestColor } }, "ERROR ", digest)));
}

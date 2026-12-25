"use client";
import { cloneElement, createContext, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

const Theme = createContext<"light" | "dark">("light");

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  return (
    <Theme.Provider value={theme}>
      <button onClick={() => setTheme(theme === "light" ? "dark" : "light")}>toggle theme</button>
      <div className="theme-slot">{children}</div>
    </Theme.Provider>
  );
}

export function ThemedLabel({ text }: { text: string }) {
  const theme = useContext(Theme);
  return <span className={theme === "dark" ? "text-white bg-black" : "text-black bg-white"}>{text} [{theme}]</span>;
}

/** Base UI's `render={<Link />}` pattern: the element it is given, cloned with more props. */
export function Relabel({ render }: { render: ReactElement<{ text: string }> }) {
  return cloneElement(render, { text: "relabeled" });
}

/** Measures itself after mounting, as a truncation check or a layout effect does. */
export function Measure() {
  const ref = useRef<HTMLParagraphElement>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    setText(`${r.top}:${r.bottom}:${r.width}:${el.scrollWidth > el.clientWidth ? "truncated" : "fits"}:${el.clientLeft},${el.clientTop}`);
  }, []);
  return <p ref={ref}>{text}</p>;
}

/** An element found by id (`document.querySelector("#…")?.requestSubmit()`). */
export function IdForm() {
  return <form id="nn-id-form"><input name="x" defaultValue="1" /></form>;
}

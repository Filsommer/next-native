"use client";

import { useEffect, useState } from "react";
import { callNative, callNativeSync, hasNative } from "@next-native/core/platform";

const show = (v: unknown) => JSON.stringify(v);
const failure = (e: unknown) => `rejected ${(e as { code?: string }).code}: ${(e as Error).message}`;

export default function Checks() {
  const native = hasNative("testpkg");
  const [rows, setRows] = useState<[string, string][]>([]);
  const [events, setEvents] = useState<string[]>([]);
  // each line also to the console (os_log / logcat: read them)
  const add = (label: string, value: string) => { console.log(`nph ${label} → ${value}`); setRows((r) => [...r, [label, value]]); };
  const call = (label: string, method: string, ...args: unknown[]) =>
    callNative("TestPkg", method, ...args).then((v) => add(label, show(v)), (e) => add(label, failure(e)));

  useEffect(() => {
    // the module's events: CustomEvents on window (NNModuleEvents.emit)
    const types = ["nn-test-pkg:ping", "nn-test-pkg:lifecycle"];
    const on = (e: Event) => {
      const line = `${e.type} ${show((e as CustomEvent).detail)} (${e instanceof CustomEvent ? "CustomEvent" : "Event"})`;
      console.log(`nph event ${line}`);
      setEvents((l) => [...l, line]);
    };
    types.forEach((t) => window.addEventListener(t, on));
    // the route NNAppLinks.open opened (its first segment too); also to the native log (a release build's console
    // does not reach logcat: reads this)
    add("path", location.pathname + location.search);
    if (native) void callNative("TestPkg", "log", `path → ${location.pathname}${location.search}`).catch(() => {});
    if (native) {
      (async () => {
        try { add("greeting (sync)", show(callNativeSync("TestPkg", "greeting"))); } catch (e) { add("greeting (sync)", failure(e)); }
        await call("info(2, 3.5)", "info", 2, 3.5);
        await call("hooks", "hooks");
        await call("parts", "parts");
        await call("ping", "ping", { n: 1, s: "héllo" });
        // scripted runs: ?register (iOS: the remote-notification callbacks), ?permission (the system prompt), ?open
        const q = new URLSearchParams(location.search);
        if (q.has("register")) await call("register", "register");
        if (q.has("permission")) await call("permission", "permission");
        if (q.has("url")) await call("openSelf", "openSelf", "/hello");
        // NNAppLinks.open while running: another origin is refused, a route path opens (the home page, last)
        if (q.has("open")) { await call("open https", "open", "https://example.com/x"); await call("open /", "open", "/"); }
      })();
    }
    return () => types.forEach((t) => window.removeEventListener(t, on));
  }, [native]);

  if (!native) return <p data-testid="web-fallback" className="text-sm">hasNative(&quot;testpkg&quot;) is false: not in this app.</p>;
  const button = "self-start rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium";
  return (
    <section className="flex flex-col gap-2">
      <ol data-testid="results" className="flex flex-col gap-1 font-mono text-xs">
        {rows.map(([label, value], i) => <li key={i}><span className="font-semibold">{label}</span> → {value}</li>)}
      </ol>
      <h2 className="text-sm font-semibold text-zinc-500">Events</h2>
      <ol data-testid="events" className="flex flex-col gap-1 font-mono text-xs">
        {events.map((e, i) => <li key={i}>{e}</li>)}
      </ol>
      <button data-testid="hooks" className={button} onClick={() => call("hooks", "hooks")}>Hooks so far</button>
      <button data-testid="permission" className={button} onClick={() => call("permission", "permission")}>Ask notifications permission</button>
      <button data-testid="register" className={button} onClick={() => call("register", "register")}>Register for remote notifications (iOS)</button>
    </section>
  );
}

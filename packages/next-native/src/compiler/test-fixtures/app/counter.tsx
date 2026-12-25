"use client";
import { Component, useEffect, useState, type ReactNode } from "react";

export default function Counter({ initial = 0, label = "Count" }: { initial?: number; label?: string }) {
  const [count, setCount] = useState(initial);
  return (
    <div className="flex flex-col items-center gap-2">
      <button className={count % 2 === 0 ? "bg-black text-white" : "bg-zinc-200 text-black"} onClick={() => setCount((c) => c + 1)}>
        {label}: {count}
      </button>
      {count >= 3 ? <span className="text-sm">that is a lot of taps</span> : null}
    </div>
  );
}

export function Stamp({ at, missing }: { at: Date; missing?: string }) {
  return <time>{at instanceof Date ? at.toISOString() : "not a date"} {missing === undefined ? "undefined" : missing}</time>;
}

/** The backdrop pattern: a tap inside the panel is not one on the backdrop; the panel's preventDefault shows. */
export function Backdrop() {
  const [log, setLog] = useState("");
  const onBackdrop = (e: { target: unknown; currentTarget: unknown; defaultPrevented: boolean }) =>
    setLog((l) => l + (e.target === e.currentTarget ? "backdrop" : "inside") + (e.defaultPrevented ? " prevented" : "") + ";");
  return (
    <div onClick={onBackdrop}>
      <p onClick={(e) => e.preventDefault()}>panel</p>
      <span>{log}</span>
    </div>
  );
}

/** The app's own error boundary (dev shells: banner only, as Chrome shows the fallback and the issues badge). */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p>recovered</p> : this.props.children; }
}
export function Bomb({ what = "boom" }: { what?: string }): ReactNode { throw new Error(what); }
export function Caught() {
  const [boom, setBoom] = useState(false);
  return <Guard>{boom ? <Bomb what="caught boom" /> : <button onClick={() => setBoom(true)}>Throw</button>}</Guard>;
}
/** A Server Action's redirect native already followed, rethrown in render after the action as useActionState does
 *  (actions.js redirectError; twice: React retries a failed render once): the island re-mounts with fresh state. */
let redirects = 0;
export function ActionRedirect(): ReactNode {
  const [sent, setSent] = useState(false);
  if (sent && redirects > 0) {
    redirects--;
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/next;303;", handled: true });
  }
  return sent ? <b>sent</b> : <button onClick={() => { redirects = 2; setSent(true); }}>Send</button>;
}
/** Throws in an effect: it reaches the error boundary (and the error.tsx above it) as a render error does. */
export function EffectBomb() {
  useEffect(() => { throw new Error("effect boom"); }, []);
  return <i>effect</i>;
}

/** web-share-files: a form listening to submit alone, a checkbox to change alone (no tap listener on either path): each
 *  runs the share probe's next case (test/jsc/share-probe.js `__shareRun`), as the Chrome probe page's twins do. */
export function ShareForm() {
  const run = () => (globalThis as { __shareRun?: () => void }).__shareRun?.();
  return (
    <form id="share-form" onSubmit={(e) => { e.preventDefault(); run(); }}>
      <input id="share-box" type="checkbox" onChange={run} />
      <button type="submit">Share submit</button>
    </form>
  );
}

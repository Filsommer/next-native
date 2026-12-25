"use client";

import { Component, startTransition, useActionState, useCallback, useEffect, useOptimistic, useRef, useState, type ReactNode } from "react";
import { unstable_isUnrecognizedActionError } from "next/navigation";
import { useFormStatus } from "react-dom";
import { like, save } from "./actions";

function Submit() {
  const { pending, data } = useFormStatus();
  return <button type="submit">{pending ? `saving ${data?.get("title")}` : "save"}</button>;
}

/** useActionState with a server action, useFormStatus in a child, an uncontrolled field reset after the action. */
export default function Editor() {
  const [state, action, pending] = useActionState(save, {} as { saved?: string });
  return (
    <form action={action}>
      <input name="title" defaultValue="draft" />
      <Submit />
      <p>{pending ? "pending" : `saved:${state.saved ?? "-"}`}</p>
    </form>
  );
}

/** A controlled field that upper-cases what is typed. */
export function Shout() {
  const [value, setValue] = useState("");
  return <input value={value} onChange={(e) => setValue(e.target.value.toUpperCase())} />;
}

/** A direct call with an optimistic count; a server action passed as a prop with bound arguments. */
export function Likes({ stamp }: { stamp: (note: string) => Promise<string> }) {
  const [count, setCount] = useState(0);
  const [shown, bump] = useOptimistic(count, (n) => n + 1);
  const [stamped, setStamped] = useState("");
  return (
    <div>
      <button onClick={() => startTransition(async () => { bump(null); setCount(await like("abc", 2)); })}>likes {shown}</button>
      <button onClick={async () => setStamped(await stamp("hi"))}>stamp {stamped}</button>
    </div>
  );
}

/** onSubmit with preventDefault and FormData read from the form element. */
export function Search() {
  const [query, setQuery] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); setQuery(String(new FormData(e.currentTarget).get("q"))); }}>
      <input name="q" defaultValue="native" />
      <p>query:{query}</p>
    </form>
  );
}

/** shadcn's input group addon (Rallly's comment box): the DOM tree from an event target (closest, parentElement,
 *  querySelector, matches, getAttribute) within what the island rendered. */
export function Addon() {
  const [log, setLog] = useState("");
  return (
    <form className="box">
      <input name="note" />
      <div data-slot="addon" onClick={(e) => {
        const t = e.target as HTMLElement, group = e.currentTarget.parentElement;
        setLog([!!t.closest("button"), t.closest("[data-slot=addon]") === e.currentTarget, (group?.querySelector("input") as HTMLInputElement | null)?.name,
          group?.matches("form.box"), t.closest("form > div button")?.getAttribute("aria-label"), t.closest("p"), t.closest("span") === t, group?.querySelectorAll("div, button").length].join(","));
      }}>
        <button type="button" aria-label="Send"><span>send</span></button>
      </div>
      <p>{log}</p>
    </form>
  );
}

// base-ui-docs' table cell (observeScrollableInner): a callback ref reads its children and sets an attribute
export function RefCell() {
  const [log, setLog] = useState("");
  const observe = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const inner = el.children[0] as HTMLElement;
    el.setAttribute("data-scrollable", "");
    el.setAttribute("class", "cell wide");
    setLog([el.childElementCount, inner.getAttribute("class"), el.lastElementChild?.tagName, el.firstElementChild === inner, el.getAttribute("data-scrollable"),
      el.matches("[data-scrollable]"), el.getAttribute("class")].join(","));
  }, []);
  return (
    <div>
      <section ref={observe} className="cell"><div className="inner"><b>x</b></div>{"text"}<>{[<i key="a">a</i>]}</></section>
      <button type="button" onClick={(e) => { const s = e.currentTarget.parentElement!.children[0]; s.removeAttribute("data-scrollable"); setLog(String(s.hasAttribute("data-scrollable"))); }}>off</button>
      <p>{log}</p>
    </div>
  );
}

/** Date and file inputs from JS: valueAsNumber/valueAsDate (and the setter), input.files and a native file's bytes, FormData. */
export function Dates() {
  const [out, setOut] = useState("");
  const d = useRef<HTMLInputElement>(null), w = useRef<HTMLInputElement>(null), f = useRef<HTMLInputElement>(null);
  return (
    <form>
      <input ref={d} type="date" defaultValue="2024-05-01" />
      <input ref={w} type="week" defaultValue="2024-W05" />
      <input ref={f} type="file" name="up" />
      <button type="button" onClick={async () => {
        const a: unknown[] = [d.current!.valueAsNumber, d.current!.valueAsDate!.toISOString(), w.current!.valueAsNumber];
        d.current!.valueAsNumber = Date.UTC(2025, 0, 2);
        const file = f.current!.files![0];
        const entry = new FormData(f.current!.form!).get("up") as File;
        a.push(d.current!.value, f.current!.files!.length, file.name, file.size, file.type, await file.text(), f.current!.files === f.current!.files, entry.name, await entry.text());
        setOut(a.join("|"));
      }}>dates</button>
      <p>{out}</p>
    </form>
  );
}

// html-elements-4 (a): number fields' stepUp/stepDown, validity flags, valueAsNumber (Chrome 157's results: jsc/forms.js)
export function Numbers() {
  const [out, setOut] = useState("");
  const a = useRef<HTMLInputElement>(null), b = useRef<HTMLInputElement>(null), t = useRef<HTMLInputElement>(null);
  return (
    <form>
      <input ref={a} type="number" min="1" max="10" step="0.5" defaultValue="2" />
      <input ref={b} type="number" />
      <input ref={t} type="text" />
      <button type="button" onClick={() => {
        const r: unknown[] = [], el = a.current!, n = b.current!;
        const name = (f: () => void) => { try { f(); return "no throw"; } catch (e) { return (e as Error).name; } };
        const run = (v: string, f: () => void) => { el.value = v; f(); r.push(el.value); };
        run("2.3", () => el.stepUp()); run("2.3", () => el.stepDown()); run("9.5", () => el.stepUp(3)); run("1", () => el.stepDown());
        run("", () => el.stepUp()); run("", () => el.stepDown()); run("20", () => el.stepDown()); run("20", () => el.stepUp()); run("0", () => el.stepUp());
        n.value = "0.1"; n.stepUp(2); r.push(n.value); n.value = ""; n.stepDown(); r.push(n.value);
        n.setAttribute("step", "0.1"); n.value = "0.3"; n.stepUp(); r.push(n.value); n.value = "0.7"; n.stepDown(3); r.push(n.value);
        n.setAttribute("step", "any"); r.push(name(() => n.stepUp()));
        const flags = (x: HTMLInputElement) => ["rangeUnderflow", "rangeOverflow", "stepMismatch", "badInput"].filter((k) => (x.validity as unknown as Record<string, boolean>)[k]).join("+") || "valid";
        for (const v of ["0", "11", "2.3", "10", "0.5", "abc"]) { el.value = v; r.push(flags(el)); }
        r.push(JSON.stringify(el.value), Number.isNaN(el.valueAsNumber));
        n.valueAsNumber = 1.5; r.push(n.value, n.valueAsNumber); n.valueAsNumber = NaN; r.push(JSON.stringify(n.value));
        r.push(name(() => { n.valueAsNumber = Infinity; }), name(() => { t.current!.valueAsNumber = 1; }), name(() => t.current!.stepUp()));
        let fired = 0;
        el.addEventListener("invalid", () => fired++);
        el.value = "11";
        r.push(el.checkValidity(), fired, el.willValidate, el.validity.valid);
        setOut(r.join("|"));
      }}>numbers</button>
      <p>{out}</p>
    </form>
  );
}

// html-elements-4 (c): a video's text tracks from JS (native's state faked by the harness: jsc/forms.js)
/** fullscreenchange at a video bubbles to the document (html-elements-4 fix): an element listener, a document capture
 *  and bubble listener, and a second video only the document listens to. */
export function Fullscreen() {
  const [out, setOut] = useState("");
  const a = useRef<HTMLVideoElement>(null);
  const seen = useRef<string[]>([]);
  return (
    <div>
      <video ref={a} id="fs-a" src="/clip.mp4" />
      <video id="fs-b" src="/clip.mp4" />
      <button type="button" onClick={() => {
        if (!seen.current.length) {
          seen.current.push("listening");
          a.current!.addEventListener("fullscreenchange", (e) => seen.current.push("el:" + (e.target as HTMLElement).id + ":" + e.eventPhase));
          document.addEventListener("fullscreenchange", (e) => seen.current.push("docC:" + (e.target as HTMLElement).id + ":" + e.eventPhase), true);
          document.addEventListener("fullscreenchange", (e) => seen.current.push("doc:" + (e.target as HTMLElement).id + ":" + e.eventPhase + ":" + e.bubbles));
        }
        setOut(seen.current.join(","));
      }}>fullscreen</button>
      <p>{out}</p>
    </div>
  );
}

// a fullscreen started without requestFullscreen(): the controls' button (native's fullscreenchange alone) or
// webkitEnterFullscreen(); document.fullscreenElement is the video meanwhile and exitFullscreen() closes it (Chrome 157)
export function FullscreenNative() {
  const [out, setOut] = useState("");
  const b = useRef<HTMLVideoElement>(null);
  const seen = useRef<string[]>([]);
  const log = (s: string) => seen.current.push(s);
  return (
    <div>
      <video id="fsn-a" controls src="/clip.mp4" />
      <video ref={b} id="fsn-b" src="/clip.mp4" />
      <button type="button" onClick={() => {
        log("listening");
        document.addEventListener("fullscreenchange", () => log("change:" + (document.fullscreenElement?.id ?? "null")));
      }}>listen</button>
      <button type="button" onClick={() => { (b.current as HTMLVideoElement & { webkitEnterFullscreen(): void }).webkitEnterFullscreen(); log("webkit"); }}>webkit</button>
      <button type="button" onClick={() => document.exitFullscreen().then(() => log("exit:ok"), () => log("exit:rejected"))}>exit</button>
      <button type="button" onClick={() => setOut(seen.current.join(","))}>show</button>
      <p>{out}</p>
    </div>
  );
}

export function Tracks() {
  const [out, setOut] = useState("");
  const v = useRef<HTMLVideoElement>(null), en = useRef<HTMLTrackElement>(null);
  const seen = useRef<string[]>([]);
  return (
    <div>
      <video ref={v} src="/clip.mp4">
        <track ref={en} kind="subtitles" src="/en.vtt" srcLang="en" label="English" default />
        <track kind="subtitles" src="/fr.vtt" srcLang="fr" label="Français" />
      </video>
      <button type="button" onClick={() => {
        const list = v.current!.textTracks, t0 = list[0];
        if (!seen.current.length) {
          t0.addEventListener("cuechange", () => seen.current.push("en:" + Array.from(t0.activeCues ?? []).map((c) => (c as VTTCue).text).join("+")));
          list[1].oncuechange = () => seen.current.push("fr");
          en.current!.addEventListener("cuechange", () => seen.current.push("el"));
          seen.current.push("listening");
        }
        const cue = t0.cues?.[1] as VTTCue | undefined;
        const r = [list.length, t0.kind, t0.label, t0.language, t0.mode, list[1].mode, String(list[1].cues), t0.cues?.length, cue?.id, cue?.startTime, cue?.endTime,
          cue?.align, cue?.line, cue instanceof VTTCue, cue?.track === t0, list.getTrackById("x") === null, en.current!.track === t0, en.current!.readyState,
          t0.activeCues?.length, Array.from(list).length];
        list[1].mode = "showing";
        r.push(list[1].mode, list[1].mode === "showing" && Array.isArray(list[1].cues));
        (list[1] as unknown as { mode: string }).mode = "bogus";
        r.push(list[1].mode, seen.current.join(","));
        setOut(r.join("|"));
      }}>tracks</button>
      <p>{out}</p>
    </div>
  );
}

/** setCustomValidity / customError / invalid events / stepping date and time inputs from JS (form-validity-focus). */
export function Validity() {
  const [out, setOut] = useState("");
  const t = useRef<HTMLInputElement>(null), b = useRef<HTMLButtonElement>(null), fs = useRef<HTMLFieldSetElement>(null);
  const d = useRef<HTMLInputElement>(null), tm = useRef<HTMLInputElement>(null), w = useRef<HTMLInputElement>(null), mo = useRef<HTMLInputElement>(null);
  const seq = useRef<string[]>([]);
  return (
    <form>
      <fieldset ref={fs}>
        <input ref={t} name="t" defaultValue="ada" onInvalid={(e) => seq.current.push("react:" + e.type + ":" + e.cancelable)} />
        <input ref={d} type="date" defaultValue="2024-02-28" />
        <input ref={tm} type="time" defaultValue="10:00" step="1" />
        <input ref={w} type="week" defaultValue="2024-W52" />
        <input ref={mo} type="month" defaultValue="2024-01" min="2023-12" step="2" />
        <button ref={b}>go</button>
      </fieldset>
      <button type="button" onClick={() => {
        const r: unknown[] = [], el = t.current!;
        const name = (f: () => void) => { try { f(); return "no throw"; } catch (e) { return (e as Error).name; } };
        el.addEventListener("invalid", (e) => seq.current.push("listener:" + e.bubbles));
        r.push(el.validity.customError, el.validity.valid);
        el.setCustomValidity("Nope");
        r.push(el.validity.customError, el.validity.valid, el.validationMessage, el.willValidate);
        r.push(el.checkValidity());
        el.addEventListener("invalid", (e) => e.preventDefault(), { once: true });
        r.push(el.reportValidity());
        el.setCustomValidity(null as unknown as string); r.push(el.validationMessage);
        r.push(name(() => (el.setCustomValidity as unknown as () => void)()));
        el.setCustomValidity(""); r.push(el.validity.valid, el.checkValidity());
        b.current!.setCustomValidity("B"); r.push(b.current!.willValidate, b.current!.validity.customError, b.current!.validationMessage);
        fs.current!.setCustomValidity("F"); r.push(fs.current!.willValidate, fs.current!.validity.customError, fs.current!.validity.valid, fs.current!.checkValidity(), JSON.stringify(fs.current!.validationMessage));
        d.current!.stepUp(2); tm.current!.stepUp(60); w.current!.stepUp(2); mo.current!.stepUp();
        r.push(d.current!.value, tm.current!.value, w.current!.value, mo.current!.value);
        r.push(name(() => t.current!.stepUp()), seq.current.join(","));
        setOut(r.join("|"));
      }}>validity</button>
      <p>{out}</p>
    </form>
  );
}

// exact-rules: ValidityState's flags are the ones native's constraint check names (formOp "validationMessage": its
// message and flag), never parsed from the message (a German message: valueMissing, not typeMismatch); a native binary
// before exact-rules sends no flag (its English message is read)
export function ValidityFlags() {
  const [out, setOut] = useState("");
  const t = useRef<HTMLInputElement>(null);
  return (
    <form>
      <input ref={t} name="f" required />
      <button type="button" onClick={() => {
        const r: unknown[] = [], el = t.current!, native = (globalThis as unknown as { __test: { setValidation(id: number, json: string): void } }).__test;
        const id = (el as unknown as { nnId: number }).nnId;
        native.setValidation(id, JSON.stringify({ message: "Bitte füllen Sie dieses Feld aus.", flag: "valueMissing" }));
        r.push(el.validity.valueMissing, el.validity.typeMismatch, el.validity.valid, el.validationMessage);
        native.setValidation(id, JSON.stringify({ message: "Please match the requested format.", flag: "tooLong" }));
        r.push(el.validity.tooLong, el.validity.patternMismatch);
        native.setValidation(id, JSON.stringify({ message: "Please fill out this field." })); // (no flag: an older binary)
        r.push(el.validity.valueMissing, el.validity.typeMismatch);
        native.setValidation(id, JSON.stringify({ message: "", flag: "" }));
        r.push(el.validity.valid);
        setOut(r.join("|"));
      }}>flags</button>
      <p>{out}</p>
    </form>
  );
}

// invalid along the element path (form-validity-focus fix): Chrome 157 + React 19.3.1 run the form's capture handler
// and capture listener, then React's onInvalid along the path (its listener on the field), then the field's listener;
// no bubble phase. Focus / input / blur handlers: cancelable false, bubbles true
export function InvalidPath() {
  const [out, setOut] = useState("");
  const seq = useRef<string[]>([]), f = useRef<HTMLFormElement>(null), i = useRef<HTMLInputElement>(null);
  const ev = (k: string) => (e: { cancelable: boolean; bubbles: boolean }) => seq.current.push(k + ":" + e.cancelable + ":" + e.bubbles);
  return (
    <div>
      <form ref={f} onInvalidCapture={() => seq.current.push("form-react-capture")} onInvalid={() => seq.current.push("form-react")}>
        <input ref={i} required onInvalid={() => seq.current.push("input-react")} onFocus={ev("focus")} onInput={ev("input")} onBlur={ev("blur")} />
      </form>
      <form onInvalidCapture={(e) => { seq.current.push("only-ancestor"); e.preventDefault(); }}>
        <input required />
      </form>
      <button type="button" onClick={() => {
        const form = f.current!, input = i.current!;
        form.addEventListener("invalid", () => seq.current.push("form-dom-capture"), true);
        form.addEventListener("invalid", () => seq.current.push("form-dom-bubble"));
        input.addEventListener("invalid", (e) => seq.current.push("input-dom:" + e.eventPhase));
        input.setCustomValidity("x");
        input.checkValidity();
        setOut(seq.current.join(","));
        seq.current = [];
      }}>invalid path</button>
      <button type="button" onClick={() => { setOut(seq.current.join(",")); seq.current = []; }}>read</button>
      <p>{out}</p>
    </div>
  );
}

/** A Server Action whose request fails, caught: what app code reads (action-network-errors). */
export function Failing() {
  const [out, setOut] = useState("idle");
  return (
    <button onClick={async () => {
      try { await like("x", 1); setOut("resolved"); } catch (e) { setOut(`${(e as Error).name}|${(e as Error).message}`); }
    }}>fail {out}</button>
  );
}

/** An app's own error boundary (Next's actions-unrecognized e2e app): a nested island's error reaches it first, as on
 *  the web (action-network-errors-finish). */
export class Catcher extends Component<{ children?: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    if (unstable_isUnrecognizedActionError(error)) return { error };
    throw error;
  }
  render() { return this.state.error ? <p>{`caught ${this.state.error.name}`}</p> : this.props.children; }
}

/** useActionState whose action the server does not know (a 409 of another deployment). */
export function Unknown() {
  const [state, run] = useActionState(async () => String(await like("x", 1)), "idle");
  return <button onClick={() => startTransition(() => run())}>{`unknown ${state}`}</button>;
}

/** An app's own boundary that takes everything (react-error-boundary, Sentry's ErrorBoundary around a layout's children). */
export class AppCatcher extends Component<{ children?: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? <p>{`app caught ${this.state.error.name}`}</p> : this.props.children; }
}

/** Throws while rendering once tapped: a plain RangeError, or notFound()'s digest (`kind="404"`). */
export function RenderThrower({ kind }: { kind?: string }) {
  const [boom, setBoom] = useState(false);
  if (boom) throw kind ? Object.assign(new Error("nf"), { digest: "NEXT_HTTP_ERROR_FALLBACK;" + kind }) : new RangeError("render boom");
  return <button onClick={() => setBoom(true)}>throw</button>;
}

/** el.click() (juno-gap-file-input-click): native runs a tap's click on the element (React's onClick and the bubbling,
 *  then its activation unless prevented); a click inside another one's handler leaves the outer event alone; HTML's
 *  click-in-progress flag (a div clicking itself in its onClick: once); a disabled control does nothing. */
export function Clicks() {
  const file = useRef<HTMLInputElement>(null), box = useRef<HTMLInputElement>(null), div = useRef<HTMLDivElement>(null), off = useRef<HTMLButtonElement>(null);
  const log = useRef<string[]>([]);
  (globalThis as { __clicks?: string[] }).__clicks = log.current;
  const push = (s: string) => log.current.push(s);
  return (
    <div id="outer" onClick={(e) => push("outer:" + (e.target as HTMLElement).id)}>
      <input id="f" ref={file} type="file" hidden onClick={(e) => push("file:" + e.type + ":" + e.bubbles + ":" + e.cancelable)} />
      <input id="c" ref={box} type="checkbox" onClick={(e) => { push("box"); e.preventDefault(); }} />
      <div id="d" ref={div} onClick={() => { push("div"); div.current!.click(); }}>d</div>
      <fieldset disabled><button id="x" ref={off} onClick={() => push("off")}>x</button></fieldset>
      <button id="go" onClick={() => {
        push("go");
        file.current!.click(); box.current!.click(); div.current!.click(); off.current!.click();
        push("end");
      }}>clicks</button>
    </div>
  );
}

/** el.click() in a mount effect (React's commit has finished: the click's update commits). */
export function ClickOnMount() {
  const ref = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState("idle");
  useEffect(() => { ref.current!.click(); }, []);
  return <button ref={ref} onClick={() => setState("clicked")}>{state}</button>;
}

/** State set before, inside and after a nested el.click() in a tap's handler: every update commits (the probe's log). */
export function ClickState() {
  const ref = useRef<HTMLInputElement>(null);
  const [lines, setLines] = useState<string[]>([]);
  const log = (s: string) => setLines((l) => [...l, s]);
  return (
    <div onClick={() => log("wrap")}>
      <input ref={ref} type="checkbox" onClick={() => log("box")} />
      <button onClick={() => { log("run"); ref.current!.click(); log("after " + ref.current!.checked); }}>state</button>
      <p>{lines.join(",")}</p>
    </div>
  );
}

/** A native submit's SubmitEvent.submitter: the button that submitted (native's payload id). */
export function SubmitWho() {
  const [who, setWho] = useState("-");
  return (
    <form onSubmit={(e) => { e.preventDefault(); setWho(String(((e.nativeEvent as SubmitEvent).submitter as HTMLElement | null)?.id)); }}>
      <button id="who">send</button>
      <p>{who}</p>
    </form>
  );
}

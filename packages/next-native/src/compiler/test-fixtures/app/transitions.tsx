"use client";
// React 19.3 features that reach the host config: <ViewTransition> around a transition update, <Fragment ref>,
// and <Activity> hiding its subtree.
import { Activity, Fragment, ViewTransition, startTransition, useLayoutEffect, useRef, useState, type FragmentInstance } from "react";

export default function Transitions() {
  const [open, setOpen] = useState(true);
  const [hasRef, setHasRef] = useState(false);
  const fragment = useRef<FragmentInstance | null>(null);
  useLayoutEffect(() => setHasRef(fragment.current !== null), []);
  return (
    <div>
      <button onClick={() => startTransition(() => setOpen((o) => !o))}>toggle</button>
      <ViewTransition>
        <Fragment ref={fragment}>{open ? <p>open</p> : <p>closed</p>}</Fragment>
      </ViewTransition>
      <Activity mode={open ? "visible" : "hidden"}>
        <span>details</span>
      </Activity>
      <span>{hasRef ? "fragment ref" : "no fragment ref"}</span>
    </div>
  );
}

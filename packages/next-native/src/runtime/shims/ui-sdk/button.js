// @ui-sdk/react/button: a native <button> whose onClick(event, { source }) is its action: a returned Promise keeps it
// pending (data-pending, aria-busy, aria-disabled; further presses are ignored) until it settles, and a throw or a
// rejection is `state.error` until the next press. `focusableWhenDisabled` keeps a disabled button focusable
// (aria-disabled). Not kept: `pendingAnnouncement` (screen readers hear aria-busy only).
import { useRef, useState } from "react";
import { flag, named, part } from "./utils.js";

/** A press that runs `action(event, details)`: pending while its Promise runs, its failure as `error`. */
function usePendingAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(undefined);
  const running = useRef(false);
  const run = (action, e, done) => {
    setError(undefined);
    let r;
    try { r = action ? action(e, { source: e && e.detail === 0 ? "keyboard" : "pointer" }) : undefined; } catch (err) { setError(err); return; }
    if (!r || typeof r.then !== "function") { if (done) done(); return; }
    running.current = true;
    setPending(true);
    r.then(() => { running.current = false; setPending(false); if (done) done(); },
      (err) => { running.current = false; setPending(false); setError(err); });
  };
  return { pending, error, running, run };
}

function Button(props) {
  const { disabled = false, focusableWhenDisabled = false, type = "button", pendingAnnouncement, debug, onClick, ...rest } = props;
  const action = usePendingAction();
  const { pending, error } = action;
  const off = !!disabled;
  return part("button", "button", rest, { disabled: off, pending, error }, {
    type,
    disabled: off && !focusableWhenDisabled ? true : undefined,
    "aria-disabled": (off && focusableWhenDisabled) || (pending && !off) ? true : undefined,
    "aria-busy": pending || undefined,
    "data-disabled": flag(off),
    "data-pending": flag(pending),
    onClick: (e) => {
      if (off || action.running.current) { if (e && e.preventDefault) e.preventDefault(); return; }
      action.run(onClick, e);
    },
  });
}

named({ Button });
export { Button };

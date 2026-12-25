// What the lab's server does, read per request from $LAB_CONTROL (JSON; scripts/lab.sh writes it), so a run switches
// between cases without restarting `next start`:
//   delay      ms before `/` renders (a slow server); stall: the same, meant past the app's deadline
//   loginDelay ms before `/login` renders
//   loggedIn   false: `/` redirects to /login (redirect: "inband" = redirect() in the page, "http" = the proxy's 307)
import fs from "node:fs";

export type Control = { delay?: number; loginDelay?: number; loggedIn?: boolean; redirect?: "inband" | "http" };

export function control(): Control {
  try {
    return JSON.parse(fs.readFileSync(process.env.LAB_CONTROL ?? "/nonexistent", "utf8")) as Control;
  } catch {
    return { loggedIn: true };
  }
}

export const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// FORCE_COLOR: a pipe that shows colors (Turborepo's task output)
const color = ((process.stdout.isTTY && process.env.TERM !== 'dumb') || (!!process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0')) && !process.env.NO_COLOR;
const wrap = (open: number, close: number) => (s: string) => (color ? `\x1b[${open}m${s}\x1b[${close}m` : s);

export const style = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  cyan: wrap(36, 39),
};

// Keep a single temporary line below the log. Never move up into previous output or hide the cursor.
let showingStatus = false;
function clearStatus() {
  if (showingStatus) process.stdout.write('\r\x1b[2K');
  showingStatus = false;
}

export const log = {
  status: (text: string) => {
    if (!text) return clearStatus();
    // Park the terminal's block cursor in a blank cell so it never covers the spinner.
    process.stdout.write(`\r\x1b[2K ${text}\r`);
    showingStatus = true;
  },
  info: (msg: string) => { clearStatus(); console.log(msg); },
  step: (msg: string) => { clearStatus(); console.log(`${style.cyan('›')} ${msg}`); },
  warn: (msg: string) => { clearStatus(); console.warn(`${style.yellow('warn')} ${msg}`); },
  error: (msg: string) => { clearStatus(); console.error(`${style.red('error')} ${msg}`); },
  /** Prefixed passthrough of a child process line (next dev, device logs). */
  child: (prefix: string, line: string) => { clearStatus(); console.log(`${style.dim(prefix)} ${line}`); },
};

/** An error whose message is meant for the user as-is (no stack trace). */
export class UserError extends Error {}

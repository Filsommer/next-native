import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { projectFile } from './contain.ts';

/**
 * "Open in editor" (SPEC §13): a source location from the inspector (in-app panel, DevTools, CLI, MCP) opens in the
 * developer's editor. The editor is, first found wins:
 *   1. next-native.config.json `inspector.editor`, then NN_EDITOR, REACT_EDITOR (what Next's and React's overlays
 *      read), VISUAL and EDITOR: a known editor command (`cursor`, `code`, `zed`, `webstorm`… with arguments, or a path to
 *      one), a template with `{file}`, `{line}` and `{column}` (`"my-editor --goto {file}:{line}"`), or a URL template
 *      (`"vscode://file/{file}:{line}:{column}"`, opened with `open`). Terminal editors (vim, nano…) are skipped: the
 *      companion has no terminal to run them in.
 *   2. a running GUI editor (Cursor, VS Code, Windsurf, Zed, a JetBrains IDE, Sublime Text), with its CLI;
 *   3. `cursor` or `code` on the PATH;
 *   4. the VS Code URL scheme (`vscode://file/…`), which macOS hands to whatever registered it.
 */
export interface EditorCommand { command: string; args: string[]; via: string }

/** CLI → how it takes a location. */
const KNOWN: Record<string, (file: string, line: number, column: number) => string[]> = {
  code: (f, l, c) => ['-g', `${f}:${l}:${c}`],
  'code-insiders': (f, l, c) => ['-g', `${f}:${l}:${c}`],
  cursor: (f, l, c) => ['-g', `${f}:${l}:${c}`],
  windsurf: (f, l, c) => ['-g', `${f}:${l}:${c}`],
  codium: (f, l, c) => ['-g', `${f}:${l}:${c}`],
  zed: (f, l, c) => [`${f}:${l}:${c}`],
  subl: (f, l, c) => [`${f}:${l}:${c}`],
  atom: (f, l, c) => [`${f}:${l}:${c}`],
  mate: (f, l) => ['-l', String(l), f],
  emacsclient: (f, l, c) => ['-n', `+${l}:${c}`, f],
  idea: (f, l, c) => ['--line', String(l), '--column', String(c), f],
  webstorm: (f, l, c) => ['--line', String(l), '--column', String(c), f],
  phpstorm: (f, l, c) => ['--line', String(l), '--column', String(c), f],
  pycharm: (f, l, c) => ['--line', String(l), '--column', String(c), f],
  goland: (f, l, c) => ['--line', String(l), '--column', String(c), f],
  rider: (f, l, c) => ['--line', String(l), '--column', String(c), f],
};
const TERMINAL = new Set(['vi', 'vim', 'nvim', 'nano', 'pico', 'emacs', 'ed', 'micro', 'hx', 'helix', 'kak']);

/** Running macOS apps (by executable path) → their CLI. */
const RUNNING: [RegExp, string][] = [
  [/\/Cursor\.app\//, '/Applications/Cursor.app/Contents/Resources/app/bin/cursor'],
  [/\/Visual Studio Code\.app\//, '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'],
  [/\/Visual Studio Code - Insiders\.app\//, '/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders'],
  [/\/Windsurf\.app\//, '/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf'],
  [/\/Zed\.app\//, '/Applications/Zed.app/Contents/MacOS/cli'],
  [/\/WebStorm\.app\//, '/Applications/WebStorm.app/Contents/MacOS/webstorm'],
  [/\/IntelliJ IDEA[^/]*\.app\//, 'idea'],
  [/\/Sublime Text\.app\//, '/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl'],
];

// URLs open with macOS's `open`, or Explorer on Windows (it hands them to their protocol handler)
const OPEN = process.platform === 'win32' ? 'explorer.exe' : 'open';

/** Splits a command line (quotes respected) into words. */
export function words(command: string): string[] {
  return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** How a configured editor string opens `file:line:column`, or null when it cannot (a terminal editor). */
export function editorCommand(setting: string, file: string, line: number, column: number, via: string): EditorCommand | null {
  const fill = (s: string) => s.replaceAll('{file}', file).replaceAll('{line}', String(line)).replaceAll('{column}', String(column));
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(setting.trim())) return { command: OPEN, args: [fill(setting.trim())], via };
  const [command, ...args] = words(setting);
  if (!command) return null;
  if (/\{(file|line|column)\}/.test(setting)) return { command, args: args.map(fill), via };
  const name = path.basename(command).toLowerCase();
  if (TERMINAL.has(name)) return null;
  const known = KNOWN[name];
  // an unknown GUI editor gets `file:line:column`, which most accept
  return { command, args: [...args.filter((a) => a !== '--wait' && a !== '-w'), ...(known ? known(file, line, column) : [`${file}:${line}:${column}`])], via };
}

/** The editor command for a location (see the module comment). `running` lists the executables of running processes. */
export function resolveEditor(o: { file: string; line: number; column: number; configured?: string; env: Record<string, string | undefined>;
  running?: string[]; onPath?: (cmd: string) => boolean }): EditorCommand {
  const settings: [string | undefined, string][] = [[o.configured, 'next-native.config.json inspector.editor'], [o.env.NN_EDITOR, 'NN_EDITOR'],
    [o.env.REACT_EDITOR, 'REACT_EDITOR'], [o.env.VISUAL, 'VISUAL'], [o.env.EDITOR, 'EDITOR']];
  for (const [setting, via] of settings) {
    if (!setting?.trim() || setting.trim() === 'none') continue;
    const cmd = editorCommand(setting, o.file, o.line, o.column, via);
    if (cmd) return cmd;
  }
  // a CLI by path (app bundles have spaces in theirs): its location syntax, or `file:line:column`
  const direct = (command: string, via: string): EditorCommand => {
    const args = KNOWN[path.basename(command).toLowerCase()] ?? ((f: string, l: number, c: number) => [`${f}:${l}:${c}`]);
    return { command, args: args(o.file, o.line, o.column), via };
  };
  for (const proc of o.running ?? []) {
    const hit = RUNNING.find(([re]) => re.test(proc));
    if (hit) return direct(hit[1], `running ${hit[0].source.replace(/\\/g, '').replace(/^\/|\.app\/$/g, '')}`);
  }
  for (const cli of ['cursor', 'code']) if (o.onPath?.(cli)) return direct(cli, `${cli} on the PATH`);
  // vscode://file/C:/… on Windows
  const url = o.file.replace(/\\/g, '/').replace(/^(?!\/)/, '/');
  return { command: OPEN, args: [`vscode://file${encodeURI(url)}:${o.line}:${o.column}`], via: 'the vscode:// URL scheme' };
}

/** Opens `file` (relative to the project, or absolute) at line:column; resolves with what it ran. */
export async function openInEditor(projectDir: string, loc: { file: string; line?: number; column?: number }, configured?: string): Promise<EditorCommand> {
  // only the app's own files (and its workspace packages'): the request may come from a phone on the LAN
  const file = projectFile(projectDir, loc.file);
  if (!file) throw new Error(`${loc.file}: no such file in the project (a file outside the project, or behind a symlink out of it, is not opened)`);
  if (!fs.statSync(file).isFile()) throw new Error(`${loc.file} is not a file`);
  const running = await processes();
  // (whole numbers only: they go into a command's arguments or an editor URL)
  const whole = (n: unknown) => (Number.isSafeInteger(n) && (n as number) > 0 ? n as number : 1);
  const cmd = resolveEditor({ file, line: whole(loc.line), column: whole(loc.column), configured, env: process.env, running, onPath });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cmd.command, cmd.args, { detached: true, stdio: 'ignore', cwd: projectDir });
    child.once('error', reject);
    child.once('spawn', () => resolve());
    child.unref();
  });
  return cmd;
}

function processes(): Promise<string[]> {
  return new Promise((resolve) => {
    const ps = spawn('ps', ['-axo', 'comm='], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.on('close', () => resolve(out.split('\n').filter(Boolean)));
    ps.on('error', () => resolve([]));
  });
}

function onPath(cmd: string): boolean {
  // Windows: an .exe only (editors' code.cmd / cursor.cmd do not spawn without a shell: the URL scheme opens them)
  const file = process.platform === 'win32' ? `${cmd}.exe` : cmd;
  return (process.env.PATH ?? '').split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, file)));
}

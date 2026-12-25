import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { AgentClient, asId, readSession, formatHighlight, formatInspection, formatTree, type HighlightInfo, type Inspection, type TreeNode } from '../dev/agent-client.ts';
import { headlessSet } from '../ios/state.ts';
import { iosPaths, loadProject, type Project } from '../project.ts';
import { matchesTarget, type LogEntry } from '../dev/logs.ts';
import { log, style, UserError } from '../util/log.ts';

/** inspect | tap | type | dialog | scroll | screenshot | navigate | reload | logs: thin wrappers over the companion (SPEC §4.10). */
export async function agentCommand(name: string, argv: string[]): Promise<void> {
  const { values, positionals } = parseAgentArgs(argv);
  const extra = positionals.slice(maxPositionals(name, values));
  if (extra.length) {
    throw new UserError(`${name}: unexpected argument ${JSON.stringify(extra[0])} (quote an argument with spaces${name === 'tap' && values.text ? `: --text ${JSON.stringify([values.text, ...extra].join(' '))}` : ''}; next-native --help)`);
  }
  const usage = (text: string): never => {
    throw new UserError(`usage: next-native ${text}`);
  };
  const scale = values.scale === undefined ? undefined : Number(values.scale);
  if (scale !== undefined && !(scale > 0)) usage('screenshot --scale <pixels per point, e.g. 1>');
  if (values.since !== undefined && !/^\d+$/.test(values.since)) usage('logs --since <seq> (a log entry\'s number)');
  const p = loadProject();
  // logs: --device filters the session's one log (ios | android | web | a device name), it picks no companion
  if (name === 'logs') return logsCommand(p, values);
  const client = AgentClient.for(p, values);
  const print = (result: unknown) => log.info(values.json ? JSON.stringify(result, null, 2) : typeof result === 'object' ? JSON.stringify(result) : String(result));

  switch (name) {
    case 'inspect': {
      // one element (SPEC §13): `inspect <id>`, `--at x,y`, `--pick` (tap it in the app), `--ui` (in-app inspector)
      if (values.ui) return print(await client.call('inspector', { pick: true }));
      // the dev button's Highlight (SPEC §4.5): every element outlined by how it is rendered; the counts and labels
      if (values.highlight !== undefined) {
        if (!['on', 'off'].includes(values.highlight)) usage('inspect --highlight on|off');
        const at = point(values.at, usage, 'inspect --highlight on|off [--at x,y]'); // a tap there: the card explaining the element
        const h = (await client.call('outline', { on: values.highlight === 'on', ...(at ? { tap: at } : {}) })) as HighlightInfo;
        return log.info(values.json ? JSON.stringify(h, null, 2) : formatHighlight(h));
      }
      const at = point(values.at, usage, 'inspect --at x,y');
      const params = values.pick ? { pick: true } : at ? { x: at[0], y: at[1] } : positionals[0] ? { id: asId(positionals[0]) } : null;
      if (params) {
        if (values.pick) log.info('Tap an element in the app (inspect mode is on)…');
        const record = (await client.call('inspect', params, values.pick ? 120_000 : undefined)) as Inspection;
        if (values.open && record.source.element) await client.openSource(record.source.element);
        return log.info(values.json ? JSON.stringify(record, null, 2) : formatInspection(record));
      }
      const tree = (await client.call('tree', { visibleOnly: !!values.visible })) as
        { route?: string; nodes: TreeNode[]; js?: { running: boolean; chunks?: string[] | null }; dialog?: { kind: string; message: string } };
      if (values.json) return log.info(JSON.stringify(tree, null, 2));
      const js = tree.js && `js ${tree.js.running ? 'running' : 'not started'}${tree.js.chunks ? `, ${tree.js.chunks.length} chunks loaded` : ''}`;
      const dialog = tree.dialog && `dialog ${tree.dialog.kind}(${JSON.stringify(tree.dialog.message)}) is open: next-native dialog accept|dismiss`;
      return log.info([js, dialog, formatTree(tree.nodes, tree.route)].filter(Boolean).join('\n'));
    }
    case 'tap': {
      // also into web islands (the page's element by text / testid, a point over its page): a touch there, as a finger's
      const at = point(values.at, usage, 'tap --at x,y');
      if (!values.text && !values.testid && !at && !positionals[0]) usage('tap <id> | --text <text> | --testid <data-testid> | --at x,y');
      return print(await client.call('tap', values.text ? { text: values.text } : values.testid ? { testid: values.testid }
        : at ? { x: at[0], y: at[1] } : { id: asId(positionals[0]) }));
    }
    case 'dialog': {
      // answers the app's alert()/confirm()/prompt(): accept (OK / Close; prompt: --text) or dismiss (Cancel)
      const action = positionals[0] ?? 'accept';
      if (action !== 'accept' && action !== 'dismiss') usage('dialog [accept|dismiss] [--text <text>]');
      return print(await client.call('dialog', { accept: action === 'accept', ...(values.text !== undefined ? { text: values.text } : {}) }));
    }
    case 'type':
      if (positionals.length < 2) usage('type <id> <text>');
      return print(await client.call('type', { id: asId(positionals[0]), text: positionals.slice(1).join(' ') }));
    case 'scroll':
      if (!positionals[0] || !Number.isFinite(Number(positionals[0]))) usage('scroll <dy> (points; negative = up)');
      return print(await client.call('scroll', { dy: Number(positionals[0]) }));
    case 'navigate':
      if (!positionals[0]) usage('navigate <path>');
      return print(await client.call('navigate', { path: positionals[0] }));
    case 'reload':
      return print(await client.call('reload', {}));
    case 'screenshot': {
      const out = path.resolve(values.out ?? path.join(iosPaths(p).artifacts, `screenshot-${Date.now()}.png`));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const sim = values.sim ? { udid: values.sim, set: values.headless ? headlessSet : undefined } : undefined;
      const { png, via } = await client.screenshot({ scale, sim, statusBar: values['status-bar'] });
      fs.writeFileSync(out, png);
      return log.info(`${out}${values.verbose ? ` (via ${via})` : ''}`);
    }
  }
}


/**
 * parseArgs over the agent commands' options. A negative number is a value, not an option (`scroll -300`, `tap --at
 * -4,20`, `type @3 -1`): parseArgs took `-300` for the flags -3 -0 -0, and `--at -4,20` for a missing value.
 */
export function parseAgentArgs(argv: string[]) {
  const held: string[] = [];
  const args = argv.map((a) => (/^-\.?\d/.test(a) ? `\0${held.push(a) - 1}` : a));
  const back = (s: string) => s.replace(/^\0(\d+)$/, (_, i: string) => held[Number(i)]);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      companion: { type: 'string' },
      device: { type: 'string' },
      sim: { type: 'string' },
      headless: { type: 'boolean' },
      json: { type: 'boolean' },
      visible: { type: 'boolean' },
      text: { type: 'string' },
      testid: { type: 'string' },
      out: { type: 'string' },
      scale: { type: 'string' },
      since: { type: 'string' },
      follow: { type: 'boolean', short: 'f' },
      verbose: { type: 'boolean' },
      pick: { type: 'boolean' },
      at: { type: 'string' },
      ui: { type: 'boolean' },
      open: { type: 'boolean' },
      highlight: { type: 'string' },
      'status-bar': { type: 'boolean' },
    },
  });
  for (const [k, v] of Object.entries(values)) if (typeof v === 'string') (values as Record<string, unknown>)[k] = back(v);
  return { values, positionals: positionals.map(back) };
}

/** How many positionals a command takes: a stray word is a typo or unquoted text, never silently dropped. */
function maxPositionals(name: string, v: { text?: string; testid?: string; at?: string; ui?: boolean; pick?: boolean; highlight?: string }): number {
  if (name === 'type') return Infinity; // `type @3 hello world`: the words joined, as echo does
  if (name === 'tap') return v.text !== undefined || v.testid !== undefined || v.at !== undefined ? 0 : 1;
  if (name === 'inspect') return v.at !== undefined || v.pick || v.ui || v.highlight !== undefined ? 0 : 1;
  return ['dialog', 'scroll', 'navigate'].includes(name) ? 1 : 0;
}

/** `x,y` in points (negative too: an element above the viewport's top), else the usage error. */
function point(at: string | undefined, usage: (text: string) => never, text: string): number[] | undefined {
  if (at === undefined) return undefined;
  const xy = at.split(',').map((n) => (n.trim() === '' ? NaN : Number(n)));
  if (xy.length !== 2 || !xy.every(Number.isFinite)) usage(text);
  return xy;
}


const formatEntry = (e: LogEntry) => `${style.dim(e.time.slice(11, 23))} ${style.dim(`[${e.source === 'next' ? 'next' : e.device ?? '?'}${e.level === 'info' ? '' : ` ${e.level}`}]`)} ${e.msg}`;

/**
 * `logs [--since <seq>] [--json] [--follow] [--device ios|android|web|<name>]`: the running session's log (the apps'
 * console and native logs, next dev's output), one target's with --device; --follow streams it (in a second terminal:
 * the dev terminal keeps every target's), and waits for the next session when this one stops.
 */
async function logsCommand(p: Project, values: { since?: string; json?: boolean; follow?: boolean; device?: string; companion?: string }): Promise<void> {
  let since = values.since ? Number(values.since) : undefined;
  const filter = (entries: LogEntry[]) => entries.filter((e) => matchesTarget(e, values.device));
  const client = () => new AgentClient(values.companion ?? readSession(p)?.companion ?? 'http://localhost:3101', null);
  if (!values.follow) {
    const entries = filter(await client().logs(since));
    return log.info(values.json ? JSON.stringify(entries, null, 2) : entries.map((e) => `${e.seq} ${e.source === 'next' ? 'next' : e.device} ${e.level} ${e.msg}`).join('\n'));
  }
  let key = '';
  let waiting = false;
  for (;;) {
    const session = readSession(p);
    const c = client();
    // another session (or the same companion port after a restart): its sequence starts over
    const now = `${c.base} ${session?.startedAt ?? ''}`;
    if (key && now !== key) since = 0;
    key = now;
    const entries = await c.logs(since, since === undefined ? 50 : 500).catch(() => null);
    if (!entries) {
      if (!waiting) log.info(style.dim(`no next-native dev session at ${c.base}: waiting for one (npx next-native dev …)`));
      waiting = true;
      await delay(1000);
      continue;
    }
    if (waiting) log.info(style.dim(`following ${c.base}`));
    waiting = false;
    for (const e of filter(entries)) console.log(values.json ? JSON.stringify(e) : formatEntry(e));
    since = entries.at(-1)?.seq ?? since ?? 0;
    if (entries.length < 500) await delay(250);
  }
}

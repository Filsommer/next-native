import fs from 'node:fs';
import { Simctl } from '../ios/simctl.ts';
import { iosPaths, type Project } from '../project.ts';
import { scalePng } from '../util/png.ts';
import { UserError } from '../util/log.ts';
import { withTempFile } from '../util/temp.ts';
import { plainText, plainValues, type LogEntry } from './logs.ts';
import type { SessionTarget } from './session.ts';

/** `.next-native/dev.json`, written by `next-native dev` once the session is up. */
export interface Session {
  pid: number;
  startedAt: string;
  next: string;
  companion: string;
  platform: 'sim' | 'device' | 'android';
  target: string;
  set?: string;
  bundleId: string;
  env?: Record<string, string>;
  /** Every target of the session (`dev ios android`); the fields above are the first one's. */
  targets?: SessionTarget[];
}

export interface TreeNode {
  id: string | number;
  tag: string;
  text?: string;
  className?: string;
  frame?: [number, number, number, number];
  events?: string[];
  island?: string;
  /** SPEC §10: `material` decision with its reason, and the `--native-*` values the node declares */
  native?: Record<string, string>;
  children?: (string | number)[];
}

/** The running dev session of this project, or null (none, or its process is gone). */
export function readSession(p: Project): Session | null {
  try {
    const s = JSON.parse(fs.readFileSync(iosPaths(p).devSession, 'utf8')) as Session;
    process.kill(s.pid, 0); // throws when the dev process no longer exists
    // another terminal's dev of the same app (session.ts writeSession): only targets whose process still runs
    if (s.targets) s.targets = s.targets.filter((t) => { try { return !t.pid || (process.kill(t.pid, 0), true); } catch { return false; } });
    return s;
  } catch {
    return null;
  }
}

/**
 * Talks to a dev session's companion server (SPEC §4.10): agent calls relayed to a connected
 * shell, session logs, and screenshots with a simctl fallback.
 */
export class AgentClient {
  readonly base: string;
  readonly session: Session | null;
  private readonly device?: string;

  constructor(base: string, session: Session | null, device?: string) {
    this.base = base;
    this.session = session;
    this.device = device;
  }

  /**
   * `--companion` wins, then `.next-native/dev.json`, then the default port. In a session with several targets,
   * `--device ios|android|<simulator, phone or serial>` picks the target (its companion); another value is a device id
   * of the companion (`devices`).
   */
  static for(p: Project, o: { companion?: string; device?: string } = {}): AgentClient {
    const session = readSession(p);
    // `--companion` of one target scopes the session too: its screenshots fall back to that target's device capture
    const target = o.companion ? companionTarget(session, o.companion) : o.device ? pickTarget(session, o.device) : undefined;
    if (target && session) {
      const scoped = { ...session, ...target };
      return new AgentClient(o.companion ?? target.companion, scoped, o.companion ? o.device : undefined);
    }
    return new AgentClient(o.companion ?? session?.companion ?? 'http://localhost:3101', session, o.device);
  }

  private url(pathname: string, params: Record<string, string | number | undefined> = {}): URL {
    const url = new URL(pathname, this.base);
    for (const [k, v] of Object.entries({ device: this.device, ...params })) if (v !== undefined) url.searchParams.set(k, String(v));
    return url;
  }

  private async fetch(url: URL, init?: RequestInit): Promise<Response> {
    return fetch(url, init).catch(() => {
      throw new UserError(`no companion at ${this.base} (is \`next-native dev ios\` running? pass --companion <url>)`);
    });
  }

  private async getJson<T>(pathname: string, params?: Record<string, string | number | undefined>): Promise<T> {
    const res = await this.fetch(this.url(pathname, params));
    if (!res.ok) throw new UserError(`GET ${pathname}: HTTP ${res.status}`);
    return plainValues((await res.json()) as T);
  }

  /** POST /__nn/agent/<method> → the device's result; relay failures become readable errors. */
  async call(method: string, params: object = {}, timeoutMs?: number): Promise<unknown> {
    const res = await this.fetch(this.url(`/__nn/agent/${method}`, { timeout: timeoutMs }), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const body = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as { ok: boolean; result?: unknown; error?: string };
    // the device's data is printed to the terminal: no escape sequences in it (logs.ts plainText)
    if (!res.ok || !body.ok) throw new UserError(`${method}: ${plainText(String(body.error ?? res.statusText))}`);
    return plainValues(body.result);
  }

  /** Opens a source location in the developer's editor (companion `POST /__nn/inspector/open`). */
  async openSource(loc: { file: string; line?: number; column?: number }): Promise<{ command: string[]; via: string }> {
    const res = await this.fetch(this.url('/__nn/inspector/open'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(loc) });
    const body = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as { command: string[]; via: string; error?: string };
    if (!res.ok) throw new UserError(`open: ${body.error ?? res.statusText}`);
    return body;
  }

  devices(): Promise<unknown[]> {
    return this.getJson('/__nn/agent/devices');
  }

  status(): Promise<Record<string, unknown>> {
    return this.getJson('/__nn/status');
  }

  async logs(since?: number, limit?: number): Promise<LogEntry[]> {
    return (await this.getJson<{ entries: LogEntry[] }>('/__nn/logs', { since, limit })).entries;
  }

  /**
   * PNG of the app: rendered in-app (every window the app shows: the page, toasts, dialogs; works on phones), else
   * `simctl io screenshot` of the session's simulator. While the system keyboard is up (drawn by another process, so not
   * in the app's image) the platform's capture of a simulator or an Android device, at the app image's size. An explicit
   * `sim` is always captured by simctl. `scale` = pixels per point. `statusBar`: the platform's capture of the session's
   * simulator or Android device (the status bar is drawn by the system, outside the app's windows), at the app image's
   * size when `scale` is given; an iPhone has none.
   */
  async screenshot(o: { scale?: number; sim?: { udid: string; set?: string }; statusBar?: boolean } = {}): Promise<{ png: Buffer; via: 'app' | 'simctl' | 'adb' }> {
    let sim = o.sim;
    if (o.statusBar && !sim) {
      const platform = await this.platformCapture().catch(() => null);
      if (!platform) {
        const why = this.session?.platform === 'device' ? 'an iPhone draws it outside the app, and no capture of the phone has it'
          : this.session ? `the ${this.session.platform === 'sim' ? 'simulator' : 'device'}'s capture failed` : `no dev session at ${this.base}`;
        throw new UserError(`screenshot --status-bar: ${why} (--sim <udid> [--headless] captures a simulator)`);
      }
      if (!o.scale) return platform;
      const res = await fetch(this.url('/__nn/agent/screenshot.png', { scale: o.scale })).catch(() => null);
      return res?.ok ? { png: scalePng(platform.png, Buffer.from(await res.arrayBuffer()).readUInt32BE(16)), via: platform.via } : platform;
    }
    if (!sim) {
      const res = await fetch(this.url('/__nn/agent/screenshot.png', { scale: o.scale })).catch(() => null);
      if (res?.ok) {
        const png = Buffer.from(await res.arrayBuffer());
        const platform = res.headers.get('x-nn-keyboard') === '1' ? await this.platformCapture().catch(() => null) : null;
        return platform ? { png: scalePng(platform.png, png.readUInt32BE(16)), via: platform.via } : { png, via: 'app' };
      }
      if (this.session?.platform === 'android') { // `dev android`: the device's own capture (device pixels)
        const capture = await this.platformCapture().catch(() => null);
        if (capture) return capture;
      }
      if (this.session?.platform !== 'sim') {
        const reason = res ? ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}` : `no companion at ${this.base}`;
        throw new UserError(`screenshot: ${reason} (pass --sim <udid> [--headless] for a simctl capture)`);
      }
      sim = { udid: this.session.target, set: this.session.set };
    }
    const png = await simctlShot(sim);
    // simctl captures device pixels (3x on current iPhones).
    return { png: o.scale && o.scale < 3 ? scalePng(png, (png.readUInt32BE(16) / 3) * o.scale) : png, via: 'simctl' };
  }

  /** The platform's capture of the session's device (what the screen shows: the system keyboard, the status bar), device
   *  pixels: `simctl io screenshot` of a simulator, `adb screencap` of an Android device; null for a phone. */
  private async platformCapture(): Promise<{ png: Buffer; via: 'simctl' | 'adb' } | null> {
    const s = this.session;
    if (s?.platform === 'sim') return { png: await simctlShot({ udid: s.target, set: s.set }), via: 'simctl' };
    if (s?.platform !== 'android') return null;
    const { adbPath } = await import('../android/adb.ts');
    const { execFile } = await import('node:child_process');
    const png = await new Promise<Buffer | null>((resolve) => execFile(adbPath(), ['-s', s.target, 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', maxBuffer: 64 << 20 }, (err, stdout) => resolve(err ? null : stdout)));
    return png?.length ? { png, via: 'adb' } : null;
  }
}

async function simctlShot(sim: { udid: string; set?: string }): Promise<Buffer> {
  return withTempFile('shot.png', async (file) => {
    await new Simctl(sim.set).screenshot(sim.udid, file);
    return fs.readFileSync(file);
  });
}

/** Indented outline: `@12 button "Open camera" [16,640 370×48] (press) ⟨client component app/x.tsx⟩`. */
export function formatTree(nodes: TreeNode[], route?: string): string {
  const byId = new Map(nodes.map((n) => [String(n.id), n]));
  const childIds = new Set(nodes.flatMap((n) => (n.children ?? []).map(String)));
  const lines = route ? [`route ${route}`] : [];
  const walk = (n: TreeNode, depth: number) => {
    const [x, y, w, h] = n.frame?.map(Math.round) ?? [];
    const f = n.frame ? ` [${x},${y} ${w}×${h}]` : '';
    const text = n.text ? ` ${JSON.stringify(n.text.length > 60 ? `${n.text.slice(0, 57)}…` : n.text)}` : '';
    const events = n.events?.length ? ` (${n.events.join(',')})` : '';
    const island = n.island ? ` ⟨client component ${n.island}⟩` : '';
    const native = n.native ? ` {${Object.entries(n.native).map(([k, v]) => `${k}: ${v}`).join('; ')}}` : '';
    lines.push(`${'  '.repeat(depth)}@${n.id} ${n.tag}${text}${f}${events}${island}${native}`);
    for (const c of n.children ?? []) {
      const child = byId.get(String(c));
      if (child) walk(child, depth + 1);
    }
  };
  for (const n of nodes) if (!childIds.has(String(n.id))) walk(n, 0);
  return lines.join('\n');
}

/** `@n3` / `n3` → `n3`. */
export const asId = (s: string) => s.replace(/^@/, '');

/** A device inspection record (the `inspect` agent call, SPEC §13). */
export interface Inspection {
  id?: string;
  nodeId: number;
  route: string;
  element: { tag: string; attributes?: string[]; text?: string; unknownClasses?: string[]; renderedBy?: string };
  source: { element?: Loc; owners: { name: string; env: string; file?: string; defined?: Loc; rendered?: Loc; library?: boolean }[]; from?: string; notes?: string[] };
  styles: Rule[];
  inherited: { from: string; nodeId: number; styles: Rule[] }[];
  computed: string[][];
  box?: { border?: number[]; content: number[]; margins: number[]; borders: number[]; paddings: number[] };
  native?: Record<string, unknown>;
  notes?: string[];
}
interface Loc { file: string; line: number; column: number }
interface Rule { selector: string; origin: string; matched: boolean; at?: string[]; location?: string; why?: string; declarations: { name: string; value: string; overridden?: boolean }[] }

/** The record as text for terminals and agents: source and owners first, then rules as Chrome lists them. */
export function formatInspection(r: Inspection): string {
  const loc = (l?: Loc) => (l ? `${l.file}:${l.line}:${l.column}` : '');
  const attrs = r.element.attributes ?? [];
  const tag = [r.element.tag, ...attrs.flatMap((a, i) => (i % 2 ? [] : [attrs[i + 1] ? `${a}="${attrs[i + 1]}"` : a]))].join(' ');
  const lines = [`<${tag}>  ${r.id ?? ''} (nodeId ${r.nodeId}, route ${r.route}, ${r.element.renderedBy ?? ''})`];
  if (r.element.text) lines.push(`text: ${JSON.stringify(r.element.text)}`);
  if (r.element.unknownClasses?.length) lines.push(`not in the style table: ${r.element.unknownClasses.join(' ')}`);
  lines.push('', 'source:');
  if (r.source.element) lines.push(`  JSX ${loc(r.source.element)}${r.source.from ? ` (debug info of ${r.source.from})` : ''}`);
  for (const o of r.source.owners) {
    const where = [o.defined ? `defined ${loc(o.defined)}` : o.file ? `in ${o.file}` : '', o.rendered ? `rendered at ${loc(o.rendered)}` : '']
      .filter(Boolean).join(', ');
    lines.push(`  ${o.name} (${o.env === 'Client' ? 'client' : 'server'}${o.library ? ', library' : ''}) ${where}`.trimEnd());
  }
  for (const n of r.source.notes ?? []) lines.push(`  (${n})`);
  if (r.box) {
    const [x, y, w, h] = r.box.content;
    lines.push('', `box: content ${w}×${h} at (${x}, ${y}); margin ${r.box.margins.join(' ')}; border ${r.box.borders.join(' ')}; padding ${r.box.paddings.join(' ')}`);
  }
  const rules = (list: Rule[], indent: string) => {
    for (const rule of list) {
      const at = (rule.at ?? []).filter((a) => !a.startsWith('@layer')).join(' ');
      const where = rule.location ? ` ${decodeURIComponent(rule.location.split('/').at(-1) ?? '')}` : rule.origin === 'user-agent' ? ' (user agent)' : '';
      lines.push(`${indent}${at ? at + ' ' : ''}${rule.selector}${where}${rule.matched ? '' : `  — inactive: ${rule.why}`}`);
      for (const d of rule.declarations) lines.push(`${indent}    ${d.overridden ? '[overridden] ' : ''}${d.name}: ${d.value};`);
    }
  };
  lines.push('', 'styles (highest precedence first):');
  rules(r.styles, '  ');
  for (const i of r.inherited) {
    lines.push(`  inherited from ${i.from}:`);
    rules(i.styles, '    ');
  }
  if (r.native && Object.keys(r.native).length) {
    lines.push('', 'native:');
    for (const [k, v] of Object.entries(r.native)) lines.push(`  ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  }
  lines.push('', 'computed (not initial):');
  lines.push('  ' + r.computed.filter((c) => c[2] !== 'initial').map(([k, v]) => `${k}: ${v}`).join('; '));
  for (const n of r.notes ?? []) lines.push(`(${n})`);
  return lines.join('\n');
}

export interface HighlightInfo { on: boolean; counts: Record<string, number>; card: string; labels: { kind: string; label: string; frame: number[] }[] }

/** The dev button's Highlight (SPEC §4.5) as text: `highlight on: server 120 · client 30 · web 1`, then each label with its frame. */
export function formatHighlight(h: HighlightInfo): string {
  if (!h.on) return 'highlight off';
  const counts = Object.entries(h.counts).map(([k, n]) => `${k} ${n}`).join(' · ') || 'nothing on screen';
  return [`highlight on: ${counts}`, ...h.labels.map((l) => `  ${l.kind.padEnd(6)} ${l.label}  [${l.frame.join(', ')}]`),
    ...(h.card ? ['', h.card] : [])].join('\n');
}

/** The session's target whose companion is `companion` (host and port; localhost and 127.0.0.1 alike), if any. */
export function companionTarget(session: Pick<Session, 'targets'> | null, companion: string): SessionTarget | undefined {
  const key = (u: string) => {
    try {
      const x = new URL(u);
      return `${['127.0.0.1', '[::1]'].includes(x.hostname) ? 'localhost' : x.hostname}:${x.port}`;
    } catch {
      return u;
    }
  };
  return session?.targets?.find((t) => key(t.companion) === key(companion));
}

/** The session's target named by `which`: `ios` / `android` (the only one of that platform), a target id, or a
 *  case-insensitive part of its label. */
export function pickTarget(session: Pick<Session, 'targets'> | null, which: string): SessionTarget | undefined {
  const targets = session?.targets ?? [];
  const w = which.toLowerCase();
  const of = (t: SessionTarget) => (t.platform === 'android' ? 'android' : 'ios');
  const hits = w === 'ios' || w === 'android' ? targets.filter((t) => of(t) === w)
    : targets.filter((t) => t.target.toLowerCase() === w || t.label.toLowerCase().includes(w) || t.name?.toLowerCase().includes(w));
  return hits.length === 1 ? hits[0] : undefined;
}

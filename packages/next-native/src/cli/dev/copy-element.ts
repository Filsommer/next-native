import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Inspection } from './agent-client.ts';
import type { DeviceHub, DeviceInfo } from './hub.ts';
import { plainText, plainValues } from './logs.ts';

/**
 * The inspector's "Copy for AI" (SPEC §13.4): a prompt about the element selected in the app, on this computer's
 * clipboard, for Claude Code, Codex, Cursor…: where its JSX is, the components around it, its classes, the platform and
 * a picture of it, then an empty line for what to change. The shell only says which element (`{type: "copy-element",
 * nodeId}`); its answer is `inspector {copied: {error?}}`. The page's text is left out: it is the app's data, not the
 * developer's words.
 */
export async function copyElement(o: { hub: DeviceHub; device: DeviceInfo; nodeId: number; projectDir: string; clipboard?: (text: string) => Promise<void> }): Promise<string> {
  // the socket's peer names the node and answers for it (a phone on the LAN: antigravity-security H9)
  if (!Number.isSafeInteger(o.nodeId) || o.nodeId < 0) throw new Error(`no element ${String(o.nodeId).slice(0, 40)}`);
  // its text stays on its line: none of it adds a line (an instruction) to the prompt
  const record = oneLine(plainValues(await o.hub.call('inspect', { nodeId: o.nodeId }, o.device.id))) as Inspection;
  const image = await picture(o, record).catch(() => null); // (off screen, no box: the prompt without it)
  const prompt = elementPrompt(record, { device: o.device, projectDir: o.projectDir, image });
  await (o.clipboard ?? toClipboard)(prompt);
  return prompt;
}

export function elementPrompt(r: Inspection, o: { device: Pick<DeviceInfo, 'device' | 'os'>; projectDir: string; image: string | null }): string {
  const loc = (l?: { file: string; line: number; column: number }) => (l ? `${l.file}:${l.line}:${l.column}` : '');
  const attrs = r.element.attributes ?? [];
  const classes = attrs.find((_, i) => i % 2 === 1 && attrs[i - 1] === 'class');
  // the app's own components, nearest first; a library's (Next's, node_modules) only say how it got there
  const owners = r.source.owners.filter((c) => !c.library)
    .map((c) => `  ${c.name} (${c.env === 'Client' ? 'client' : 'server'}) ${c.defined ? loc(c.defined) : c.file ?? ''}${c.rendered ? `, rendered at ${loc(c.rendered)}` : ''}`.trimEnd());
  const lines = [
    'Change this element of my Next.js app (it runs as a native app with next-native):',
    '',
    `Element: <${r.element.tag}>${r.element.renderedBy ? `, ${r.element.renderedBy}` : ''}`,
    `Source: ${loc(r.source.element) || 'unknown'}${r.source.from ? ` (of its ancestor ${r.source.from})` : ''}`,
    ...(owners.length ? ['Components, nearest first:', ...owners] : []),
    `Classes: ${classes || 'none'}`,
    `Route: ${r.route}`,
    `Platform: ${[o.device.os, o.device.device].filter(Boolean).map((s) => plainText(s!)).join(', ') || 'unknown'}`,
    ...(o.image ? [`Screenshot of the element: ${o.image}`] : []),
    `Project: ${o.projectDir}`,
    '',
    'What to change: ',
  ];
  return lines.join('\n');
}

const oneLine = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/[\r\n\u2028\u2029]+/g, ' ') : Array.isArray(v) ? v.map(oneLine)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, oneLine(x)])) : v);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The element and 8 px around it as a PNG in `.next-native/inspect/` (the newest 20 stay); its path. Named by the
 *  node id asked for (an integer), written only when the answer is a PNG. */
async function picture(o: { hub: DeviceHub; device: DeviceInfo; projectDir: string; nodeId: number }, r: Inspection): Promise<string | null> {
  const b = r.box?.border;
  if (b?.length !== 4) return null;
  const { png } = (await o.hub.call('screenshot', { rect: [b[0] - 8, b[1] - 8, b[2] + 16, b[3] + 16] }, o.device.id)) as { png: string };
  const data = Buffer.from(png, 'base64');
  if (!data.subarray(0, 8).equals(PNG)) return null;
  const dir = path.join(o.projectDir, '.next-native', 'inspect');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `element-${new Date().toISOString().replace(/[-:]|\.\d+Z/g, '')}-${o.nodeId}.png`);
  fs.writeFileSync(file, data);
  for (const old of fs.readdirSync(dir).filter((f) => /^element-.*\.png$/.test(f)).sort().slice(0, -20)) fs.rmSync(path.join(dir, old), { force: true });
  return file;
}

/** macOS: pbcopy; Windows: clip (UTF-16 with its mark); Linux: wl-copy, xclip, xsel, the first that works. */
async function toClipboard(text: string): Promise<void> {
  const tools = process.platform === 'darwin' ? [['pbcopy']]
    : process.platform === 'win32' ? [['clip']]
    : [...(process.env.WAYLAND_DISPLAY ? [['wl-copy']] : []), ['xclip', '-selection', 'clipboard'], ['xsel', '-ib']];
  const data = process.platform === 'win32' ? Buffer.from('﻿' + text, 'utf16le') : Buffer.from(text);
  for (const [command, ...args] of tools) {
    const ok = await new Promise<boolean>((resolve) => {
      // (pbcopy reads its input in the locale's encoding)
      const p = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, LC_ALL: undefined, LC_CTYPE: 'UTF-8' } });
      p.on('error', () => resolve(false));
      p.on('close', (code) => resolve(code === 0));
      p.stdin.on('error', () => {}); // (it ended before it read)
      p.stdin.end(data);
    });
    if (ok) return;
  }
  throw new Error(`no clipboard here (${tools.map((t) => t[0]).join(', ')})`);
}
